/**
 * videoQ server.
 *
 * Zero dependencies. Serves the dashboard from /public and a JSON API under
 * /api. The API is CORS-open on localhost so the bundled Chrome extension can
 * read the same numbers the dashboard shows.
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { Store, OLLAMA_DEFAULTS } from './store.js';
import * as yt from './yt.js';
import {
  analyzeTitle,
  bestDayByPerformance,
  breakoutScore,
  channelAudit,
  growthFromSnapshots,
  keywordsFromText,
  median,
  outlierMultiple,
  packagingScore,
  playbook,
  postingPattern,
  risingSignal,
  round,
  scoreKeyword,
  videoMetrics,
  formatCount,
} from './metrics.js';
import * as ai from './ai.js';
import { analyzeStudio, parseStudioCsv } from './studio.js';
import { normalisePlan, reviewPlan } from './experiments.js';
import { descriptionLines, mineComments, packagingLines, shortsLift, velocityReport } from './insights.js';
import * as radar from './radar.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const PUBLIC_DIR = path.join(ROOT, 'public');
// The smoke test points this at its own folder so a check run can never race the
// running app for the same store file.
const DATA_DIR = process.env.VIDEOQ_DATA_DIR ? path.resolve(process.env.VIDEOQ_DATA_DIR) : path.join(ROOT, 'data');

const store = new Store(path.join(DATA_DIR, 'store.json'));

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

/* ------------------------------------------------------------------ */
/* helpers                                                             */
/* ------------------------------------------------------------------ */

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Allow-Methods': 'GET,POST,PUT,DELETE,OPTIONS',
  });
  res.end(body);
}

function sendText(res, status, body, contentType = 'text/plain; charset=utf-8') {
  res.writeHead(status, { 'Content-Type': contentType, 'Access-Control-Allow-Origin': '*' });
  res.end(body);
}

async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 1_000_000) throw Object.assign(new Error('Request body too large'), { status: 413 });
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  const raw = Buffer.concat(chunks).toString('utf8');
  try {
    return JSON.parse(raw);
  } catch {
    throw Object.assign(new Error('Body must be valid JSON'), { status: 400 });
  }
}

function opts(url) {
  return {
    region: url.searchParams.get('region') || store.settings.region,
    language: url.searchParams.get('language') || store.settings.language,
  };
}

/** Subscriber map for the channels behind a result set (max `limit`). */
async function subsForResults(results, limit = 8, region, language) {
  const ids = [...new Set(results.slice(0, limit).map((r) => r.channel?.id).filter(Boolean))];
  const map = new Map();
  await Promise.all(
    ids.map(async (id) => {
      try {
        const channel = await yt.getChannel(id, { about: false, region, language });
        if (channel.subscribers != null) map.set(id, channel.subscribers);
      } catch {
        /* a missing channel should not fail the whole report */
      }
    }),
  );
  return map;
}

async function scoreOneKeyword(keyword, { region, language, limit = 12 } = {}) {
  const [suggestions, results] = await Promise.all([
    yt.autocomplete(keyword, { region, language }),
    yt.searchVideos(keyword, { limit, region, language }),
  ]);
  const channelSubs = await subsForResults(results, 8, region, language);
  return scoreKeyword({ keyword, suggestions, results, channelSubs });
}

/** Normalises channel videos: attach subscriber-aware metrics and sort newest. */
function decorateVideos(videos) {
  const baseline = videos.map((v) => v.views).filter((n) => n > 0);
  const channelMedian = median(baseline);
  return videos.map((video) => ({
    ...video,
    viewsText: formatCount(video.views),
    outlier: channelMedian && video.views ? round(video.views / channelMedian, 2) : null,
    ageDays: video.publishedAt ? round((Date.now() - Date.parse(video.publishedAt)) / 86_400_000, 1) : null,
  }));
}

function publicSettings() {
  const status = ai.llmStatus(store.settings);
  const { apiKey, ...safe } = store.settings.llm;
  return {
    ...store.settings,
    llm: {
      ...safe,
      baseUrl: status.baseUrl,
      model: status.model,
      enabled: status.enabled,
      hasApiKey: Boolean(apiKey),
    },
    llmConfigured: status.configured,
    llmDefaults: { baseUrl: OLLAMA_DEFAULTS.baseUrl, model: OLLAMA_DEFAULTS.model },
  };
}

function keywordList(input) {
  return (Array.isArray(input) ? input : [])
    .map((item) => (typeof item === 'string' ? item : item?.keyword || item?.term || item?.text || ''))
    .map((keyword) => String(keyword).trim())
    .filter(Boolean);
}

/** Everything the "my channel" home view needs, in one round trip. */
async function myChannelOverview(channelId = null) {
  const entry = channelId ? store.channel(channelId) : store.myChannel;
  if (!entry?.id) {
    throw Object.assign(
      new Error(channelId ? 'That channel is not in your roster' : 'Connect your channel first'),
      { status: channelId ? 404 : 400 },
    );
  }
  const o = { region: store.settings.region, language: store.settings.language };
  const [channel, videos, shorts] = await Promise.all([
    yt.getChannel(entry.id, o),
    yt.getChannelVideos(entry.id, { ...o, limit: 24 }),
    // The Shorts tab is a better Shorts signal than "duration under 61s":
    // YouTube only lists something there when it actually is one.
    yt.getChannelVideos(entry.id, { ...o, limit: 12, tab: 'shorts' }).catch(() => []),
  ]);

  const shortIds = new Set(shorts.map((v) => v.id));
  const decorated = decorateVideos(videos).map((video) => {
    const hours = video.publishedAt ? Math.max(0.5, (Date.now() - Date.parse(video.publishedAt)) / 3_600_000) : null;
    return {
      ...video,
      isShort: shortIds.has(video.id) || Boolean(video.isShort),
      vph: hours ? round((video.views || 0) / hours, 1) : null,
      vphLifetime: hours ? hours > 24 * 180 : false,
      engagementRate: video.views ? round(((video.likes || 0) / video.views) * 100, 2) : null,
      titleScore: analyzeTitle(video.title, '').score,
    };
  });

  const audit = channelAudit(channel, decorated);
  const bestTime = bestDayByPerformance(decorated);
  const pattern = postingPattern(decorated);
  const saved = store.addMyChannel({
    id: channel.id,
    title: channel.title,
    handle: channel.handle,
    avatar: channel.avatar,
    subscribers: channel.subscribers,
    videos: channel.videosCount,
  });

  const byViews = [...decorated].sort((a, b) => (b.views || 0) - (a.views || 0));
  const topTitles = byViews.slice(0, 6).map((v) => v.title).join(' ');
  const declared = keywordList(channel.keywords).slice(0, 6);
  const derived = keywordList(keywordsFromText(topTitles, 10))
    .filter((keyword) => !declared.some((d) => d.toLowerCase() === keyword.toLowerCase()))
    .slice(0, 6);

  return {
    channel: { ...channel, subscribersText: channel.subscribersText || formatCount(channel.subscribers) },
    myChannel: saved,
    audit,
    pattern,
    growth: growthFromSnapshots(saved.snapshots || []),
    bestTime,
    latest: decorated[0] || null,
    videos: decorated,
    topVideo: byViews[0] || null,
    stats: {
      medianViews: median(decorated.map((v) => v.views)),
      medianVph: median(decorated.map((v) => v.vph)),
      shorts: decorated.filter((v) => v.isShort).length,
      uploadsPerWeek: audit.videosPerWeek,
      totalViews: channel.totalViews ?? null,
      joinedText: channel.joinedText || '',
      country: channel.country || '',
    },
    // Subscriber counts on a public channel page are rounded by YouTube
    // ("1.23M"); per-video view counts are not. Say so on the page rather than
    // letting the two read as equally precise.
    accuracy: {
      subscribersRounded: !/^\d[\d,]* subscribers?$/.test(channel.subscribersText || ''),
      subscribersText: channel.subscribersText || '',
      note: 'Subscriber totals come from the public channel page and YouTube rounds them. Video view counts are exact.',
    },
    keywordIdeas: [...declared, ...derived].slice(0, 10).map((keyword) => ({ keyword })),
  };
}

/* ------------------------------------------------------------------ */
/* route handlers                                                      */
/* ------------------------------------------------------------------ */

const routes = [];
const route = (method, pattern, handler) => {
  const keys = [];
  const re = new RegExp(
    `^${pattern.replace(/:([A-Za-z0-9_]+)/g, (_, key) => {
      keys.push(key);
      return '([^/]+)';
    })}$`,
  );
  routes.push({ method, re, keys, handler });
};

route('GET', '/api/health', async () => {
  const llm = ai.llmStatus(store.settings);
  return {
    ok: true,
    app: 'videoQ',
    version: '1.3.0',
    uptime: round(process.uptime(), 1),
    dataSource: 'youtube-innertube',
    keyRequired: false,
    llm: { configured: llm.configured, enabled: llm.enabled, model: llm.model, baseUrl: llm.baseUrl },
    myChannel: store.myChannel?.id || null,
  };
});

route('GET', '/api/settings', async () => publicSettings());

route('PUT', '/api/settings', async ({ body }) => {
  const patch = {};
  if (typeof body.region === 'string') patch.region = body.region.toUpperCase().slice(0, 2) || 'US';
  if (typeof body.language === 'string') patch.language = body.language.slice(0, 5) || 'en';
  if (body.llm && typeof body.llm === 'object') {
    const source = body.llm;
    const llm = {};
    if (typeof source.baseUrl === 'string') llm.baseUrl = source.baseUrl.trim() || OLLAMA_DEFAULTS.baseUrl;
    if (typeof source.model === 'string') llm.model = source.model.trim();
    if (typeof source.enabled === 'boolean') llm.enabled = source.enabled;
    if (source.clearApiKey === true) llm.apiKey = '';
    else if (typeof source.apiKey === 'string' && source.apiKey.trim()) llm.apiKey = source.apiKey.trim();
    const temperature = Number(source.temperature);
    if (Number.isFinite(temperature) && temperature >= 0) llm.temperature = Math.min(temperature, 2);
    for (const key of ['maxTokens', 'timeoutMs']) {
      const value = Number(source[key]);
      if (Number.isFinite(value) && value > 0) llm[key] = Math.round(value);
    }
    patch.llm = llm;
  }
  store.updateSettings(patch);
  return publicSettings();
});

route('GET', '/api/llm/models', async ({ url }) => {
  const override = url.searchParams.get('baseUrl');
  const settings = override
    ? { ...store.settings, llm: { ...store.settings.llm, baseUrl: override } }
    : store.settings;
  return ai.listModels(settings);
});

route('POST', '/api/llm/test', async ({ body }) => {
  const override = body?.llm && typeof body.llm === 'object' ? body.llm : null;
  const settings = override
    ? {
        ...store.settings,
        llm: {
          ...store.settings.llm,
          ...override,
          apiKey: override.apiKey ? String(override.apiKey).trim() : store.settings.llm.apiKey,
        },
      }
    : store.settings;
  return ai.testLLM(settings);
});

route('DELETE', '/api/cache', async () => {
  yt.clearCache();
  return { ok: true };
});

route('GET', '/api/autocomplete', async ({ url }) => {
  const q = url.searchParams.get('q') || '';
  const suggestions = await yt.autocomplete(q, opts(url));
  return { q, suggestions };
});

route('GET', '/api/search', async ({ url }) => {
  const q = url.searchParams.get('q') || '';
  const videos = await yt.searchVideos(q, {
    sort: url.searchParams.get('sort') || 'relevance',
    upload: url.searchParams.get('upload') || 'all',
    limit: Number(url.searchParams.get('limit')) || 20,
    ...opts(url),
  });
  return { q, results: decorateVideos(videos) };
});

route('GET', '/api/search/channels', async ({ url }) => {
  const q = url.searchParams.get('q') || '';
  return { q, results: await yt.searchChannels(q, { ...opts(url), limit: 12 }) };
});

route('GET', '/api/video', async ({ url }) => {
  const input = url.searchParams.get('id') || url.searchParams.get('url') || '';
  // ?fresh=1 skips the cached read for the video itself: creators check this
  // panel seconds after editing a title or description.
  const refresh = url.searchParams.get('fresh') === '1' || url.searchParams.get('refresh') === '1';
  const o = opts(url);
  const video = await yt.getVideo(input, { ...o, refresh });
  let siblings = [];
  if (video.channel.id) {
    try {
      siblings = await yt.getChannelVideos(video.channel.id, { ...o, limit: 15 });
    } catch {
      /* baseline is best effort */
    }
  }
  const metrics = videoMetrics(video, siblings);

  // Channel-level views/hour baseline + the best-performing weekday, both
  // derived from the same already-fetched recent uploads.
  const siblingVph = siblings
    .filter((v) => v.views && v.publishedAt)
    .map((v) => v.views / Math.max(0.2, (Date.now() - Date.parse(v.publishedAt)) / 3_600_000));
  metrics.channelVph = round(median(siblingVph), 1);
  if (metrics.vph && metrics.channelVph) metrics.vphVsChannel = round(metrics.vph / metrics.channelVph, 2);
  const bestTime = bestDayByPerformance(siblings);

  let channel = null;
  try {
    channel = await yt.getChannel(video.channel.id, { ...o, about: false });
  } catch {
    /* channel stats are optional */
  }
  return { video, metrics, channel, bestTime };
});

route('GET', '/api/video/lite', async ({ url }) =>
  yt.getVideoLite(url.searchParams.get('id') || url.searchParams.get('url') || '', {
    ...opts(url),
    refresh: url.searchParams.get('fresh') === '1' || url.searchParams.get('refresh') === '1',
  }),
);

route('POST', '/api/score', async ({ body }) =>
  packagingScore({
    title: body.title || '',
    description: body.description || '',
    tags: body.tags || [],
    keyword: body.keyword || '',
  }),
);

route('GET', '/api/best-time', async ({ url }) => {
  const input = url.searchParams.get('id') || url.searchParams.get('input') || '';
  if (!input) throw Object.assign(new Error('A channel id is required'), { status: 400 });
  const channelId = await yt.resolveChannelId(input, opts(url));
  const videos = await yt.getChannelVideos(channelId, { ...opts(url), limit: 30 });
  const report = bestDayByPerformance(videos);
  return {
    channelId,
    ...report,
    videosAnalyzed: videos.length,
    postingDays: postingPattern(videos).days,
  };
});

route('GET', '/api/channel', async ({ url }) => {
  const input = url.searchParams.get('input') || url.searchParams.get('id') || '';
  const o = opts(url);
  const id = await yt.resolveChannelId(input, o);
  const [channel, videos] = await Promise.all([yt.getChannel(id, o), yt.getChannelVideos(id, { ...o, limit: 30 })]);
  const decorated = decorateVideos(videos);
  const audit = channelAudit(channel, decorated);
  const pattern = postingPattern(decorated);
  const tracked = store.listChannels().find((c) => c.id === channel.id);
  const growth = tracked ? growthFromSnapshots(tracked.snapshots) : null;

  return {
    channel: {
      ...channel,
      subscribersText: channel.subscribersText || formatCount(channel.subscribers),
      viewsPerVideo:
        channel.videosCount && channel.totalViews ? Math.round(channel.totalViews / channel.videosCount) : null,
    },
    videos: decorated,
    audit,
    pattern,
    growth,
    tracked: Boolean(tracked),
    stats: {
      medianViews: median(decorated.map((v) => v.views)),
      medianOutlier: median(decorated.map((v) => v.outlier)),
      shorts: decorated.filter((v) => v.isShort).length,
      longestVideo: Math.max(0, ...decorated.map((v) => v.durationSeconds || 0)),
    },
  };
});

route('GET', '/api/channel/videos', async ({ url }) => {
  const id = url.searchParams.get('id') || '';
  if (!id) throw Object.assign(new Error('Channel id is required'), { status: 400 });
  const videos = await yt.getChannelVideos(id, { ...opts(url), limit: Number(url.searchParams.get('limit')) || 30 });
  return { id, videos: decorateVideos(videos) };
});

route('GET', '/api/keyword', async ({ url }) => {
  const keyword = (url.searchParams.get('q') || '').trim();
  if (!keyword) throw Object.assign(new Error('A keyword is required'), { status: 400 });
  const o = opts(url);
  const report = await scoreOneKeyword(keyword, o);
  store.rememberKeyword(keyword, report.opportunity);
  return report;
});

route('POST', '/api/keywords', async ({ body, url }) => {
  const list = Array.isArray(body.keywords) ? body.keywords : String(body.keywords || '').split('\n');
  const keywords = [...new Set(list.map((k) => String(k).trim()).filter(Boolean))].slice(0, 6);
  if (!keywords.length) throw Object.assign(new Error('Provide at least one keyword'), { status: 400 });
  const out = [];
  for (const keyword of keywords) {
    try {
      out.push(await scoreOneKeyword(keyword, opts(url)));
    } catch (err) {
      out.push({ keyword, error: err.message });
    }
  }
  return { results: out.sort((a, b) => (b.opportunity ?? 0) - (a.opportunity ?? 0)) };
});

route('GET', '/api/trending', async ({ url }) => {
  const topic = url.searchParams.get('topic') || '';
  const upload = url.searchParams.get('upload') || 'week';
  const results = await yt.trending({ topic, upload, ...opts(url), limit: 24 });
  return { topic, upload, results: decorateVideos(results) };
});

route('POST', '/api/ai/titles', async ({ body }) => ai.generateTitles(store.settings, body));
route('POST', '/api/ai/description', async ({ body }) => ai.generateDescription(store.settings, body));
route('POST', '/api/ai/tags', async ({ body }) => ai.generateTags(store.settings, body));
route('POST', '/api/ai/ideas', async ({ body }) => ai.generateIdeas(store.settings, body));
route('POST', '/api/ai/thumbnails', async ({ body }) => ai.generateThumbnailText(store.settings, body));
route('POST', '/api/ai/chat', async ({ body }) => ai.chat(store.settings, body));

route('GET', '/api/track/channels', async () => ({
  channels: store.listChannels().map((c) => ({ ...c, growth: growthFromSnapshots(c.snapshots) })),
}));

route('POST', '/api/track/channels', async ({ body }) => {
  const o = { region: store.settings.region, language: store.settings.language };
  const id = await yt.resolveChannelId(body.input || body.id, o);
  const channel = await yt.getChannel(id, o);
  const entry = store.trackChannel({
    id: channel.id,
    title: channel.title,
    avatar: channel.avatar,
    subscribers: channel.subscribers,
    videos: channel.videosCount,
  });
  return { channel: entry, info: channel };
});

route('DELETE', '/api/track/channels/:id', async ({ params }) => ({ removed: store.untrackChannel(params.id) }));

route('GET', '/api/track/videos', async () => ({ videos: store.listVideos() }));

route('POST', '/api/track/videos', async ({ body }) => {
  const o = { region: store.settings.region, language: store.settings.language };
  const video = await yt.getVideo(body.input || body.id, o);
  const entry = store.trackVideo({
    id: video.id,
    title: video.title,
    thumbnail: video.thumbnail,
    channelTitle: video.channel.name,
    views: video.views,
    likes: video.likes,
    publishedAt: video.publishedAt,
  });
  return { video: entry, metrics: videoMetrics(video) };
});

route('DELETE', '/api/track/videos/:id', async ({ params }) => ({ removed: store.untrackVideo(params.id) }));

route('GET', '/api/competitors', async ({ url }) => {
  const o = opts(url);
  const tracked = store.listChannels();
  if (!tracked.length) return { competitors: [] };

  const competitors = await Promise.all(
    tracked.map(async (entry) => {
      try {
        const [channel, videos] = await Promise.all([
          yt.getChannel(entry.id, { ...o, about: false }),
          yt.getChannelVideos(entry.id, { ...o, limit: 20 }),
        ]);
        store.trackChannel({
          id: channel.id,
          title: channel.title,
          avatar: channel.avatar,
          subscribers: channel.subscribers,
          videos: channel.videosCount,
        });
        const decorated = decorateVideos(videos);
        const audit = channelAudit(channel, decorated);
        const likeRates = decorated
          .filter((v) => v.views && v.views > 0)
          .map((v) => ((v.likes || 0) / v.views) * 100);
        return {
          id: channel.id,
          title: channel.title,
          avatar: channel.avatar,
          handle: channel.handle,
          subscribers: channel.subscribers,
          subscribersText: formatCount(channel.subscribers),
          videosCount: channel.videosCount,
          totalViews: channel.totalViews,
          medianViews: median(decorated.map((v) => v.views)),
          medianViewsText: formatCount(median(decorated.map((v) => v.views))),
          likeRate: round(median(likeRates), 2),
          videosPerWeek: audit.videosPerWeek,
          auditScore: audit.score,
          bestRecent: decorated.sort((a, b) => (b.views || 0) - (a.views || 0)).slice(0, 3),
          growth: growthFromSnapshots(store.listChannels().find((c) => c.id === channel.id)?.snapshots || []),
          error: null,
        };
      } catch (err) {
        return { id: entry.id, title: entry.title, avatar: entry.avatar, error: err.message };
      }
    }),
  );

  return { competitors: competitors.sort((a, b) => (b.subscribers || 0) - (a.subscribers || 0)) };
});

route('GET', '/api/history', async () => ({ keywords: store.keywordHistory() }));

/* -------- diagnostics -------- */

route('GET', '/api/diag', async () => ({
  ok: true,
  app: 'videoQ',
  version: '1.3.0',
  uptime: round(process.uptime(), 1),
  node: process.version,
  cache: yt.cacheStats(),
  store: {
    myChannels: store.myChannels.length,
    primary: store.myChannel?.id || null,
    trackedChannels: store.listChannels().length,
    trackedVideos: store.listVideos().length,
    keywordHistory: store.keywordHistory().length,
  },
  dataDir: path.relative(ROOT, DATA_DIR),
}));

/* -------- discovery -------- */

/**
 * vidIQ's Research tab is the one surface it leaves open without a connected
 * channel, built on three signals: rising topics, outlier videos, breakout
 * channels. All three are derivable from public numbers, so videoQ derives
 * them instead of copying a proprietary search-volume index it cannot see.
 */
async function buildDiscovery({ seed = '', upload = 'month', region, language } = {}) {
  const o = { region, language };
  const topic = seed || 'youtube';
  const candidates = await yt.searchVideos(topic, { sort: 'views', upload, limit: 24, ...o });

  // One baseline fetch per distinct channel (max 6) feeds both the outlier
  // multiples and the breakout ranking. 20 uploads is enough for a median.
  const channelIds = [...new Set(candidates.map((v) => v.channel?.id).filter(Boolean))].slice(0, 6);
  const baselines = new Map();
  await Promise.all(
    channelIds.map(async (id) => {
      try {
        const [channel, videos] = await Promise.all([
          yt.getChannel(id, { ...o, about: false }),
          yt.getChannelVideos(id, { ...o, limit: 20 }),
        ]);
        baselines.set(id, { channel, videos, medianViews: median(videos.map((v) => v.views)) });
      } catch {
        /* one unreachable channel must not sink the whole page */
      }
    }),
  );

  const outliers = candidates
    .map((video) => {
      const base = baselines.get(video.channel?.id);
      const multiple = outlierMultiple(video.views, base?.medianViews);
      return {
        ...video,
        viewsText: formatCount(video.views),
        channelSubs: base?.channel?.subscribers ?? null,
        baselineViews: base?.medianViews ?? null,
        multiple,
      };
    })
    // An "outlier" has to actually out-perform the channel. Without the 1.5×
    // floor this list fills up with uploads that merely matched their own
    // median (0.9×), which is the opposite of an outlier.
    .filter((v) => v.multiple != null && v.multiple >= 1.5)
    .sort((a, b) => b.multiple - a.multiple)
    .slice(0, 12);

  const breakouts = [];
  for (const [id, base] of baselines) {
    const recent = base.videos.slice(0, 12);
    const dated = recent.filter((v) => v.publishedAt);
    const spanDays =
      dated.length >= 2
        ? (Date.parse(dated[0].publishedAt) - Date.parse(dated[dated.length - 1].publishedAt)) / 86_400_000
        : null;
    const perWeek = spanDays && spanDays > 0 ? ((dated.length - 1) / spanDays) * 7 : null;
    const freshShare = recent.length
      ? recent.filter((v) => Date.now() - Date.parse(v.publishedAt || 0) <= 30 * 86_400_000).length / recent.length
      : 0;
    const breakout = breakoutScore({
      subscribers: base.channel?.subscribers,
      medianViews: base.medianViews,
      videosPerWeek: perWeek,
      freshShare,
    });
    if (!breakout) continue;
    breakouts.push({
      id,
      title: base.channel?.title,
      avatar: base.channel?.avatar,
      handle: base.channel?.handle,
      subscribers: base.channel?.subscribers ?? null,
      subscribersText: formatCount(base.channel?.subscribers),
      medianViews: base.medianViews,
      medianViewsText: formatCount(base.medianViews),
      videosPerWeek: perWeek == null ? null : round(perWeek, 2),
      breakout,
      tracked: store.isTracked(id),
    });
  }
  breakouts.sort((a, b) => b.breakout.score - a.breakout.score);

  const suggestions = await yt.autocomplete(topic, o);
  const rising = [];
  for (const keyword of suggestions.slice(0, 5)) {
    try {
      // A month-wide window is what makes the comparison possible: a week-only
      // search returns nothing but fresh uploads, so there is no older baseline
      // to compare against and the momentum would always be null.
      const results = await yt.searchVideos(keyword, { limit: 10, upload: 'month', ...o });
      rising.push({ keyword, ...risingSignal(results, { window: 7 }) });
    } catch {
      /* skip a suggestion that will not resolve */
    }
  }
  rising.sort((a, b) => (b.momentum ?? 0) - (a.momentum ?? 0));

  return {
    topic,
    upload,
    outliers,
    breakouts,
    rising,
    source: 'youtube-innertube',
    note: 'Rising measures how fast fresh uploads are earning views. It is not a search-volume index.',
  };
}

route('GET', '/api/discover', async ({ url }) =>
  buildDiscovery({
    seed: (url.searchParams.get('q') || '').trim(),
    upload: url.searchParams.get('upload') || 'month',
    ...opts(url),
  }),
);

/* -------- playbook: what already works on this channel -------- */

/**
 * Reads your own channel's public uploads and ranks the packaging choices that
 * sit above its median. No new data source — it is the same fetch the My Channel
 * view makes, just analysed across the whole recent catalogue instead of the
 * latest upload.
 */
route('GET', '/api/playbook', async ({ url }) => {
  const requested = url.searchParams.get('channelId') || '';
  const entry = requested ? store.channel(requested) : store.myChannel;
  if (!entry?.id) {
    throw Object.assign(
      new Error('Add one of your channels first — Playbook learns from its public uploads.'),
      { status: 400 },
    );
  }
  const o = opts(url);
  const [channel, videos, shorts] = await Promise.all([
    yt.getChannel(entry.id, o),
    yt.getChannelVideos(entry.id, { ...o, limit: 50 }),
    yt.getChannelVideos(entry.id, { ...o, limit: 20, tab: 'shorts' }).catch(() => []),
  ]);
  const shortIds = new Set(shorts.map((v) => v.id));
  const decorated = decorateVideos(videos).map((v) => ({
    ...v,
    isShort: shortIds.has(v.id) || Boolean(v.isShort),
  }));
  return {
    channel: {
      id: channel.id,
      title: channel.title,
      handle: channel.handle,
      avatar: channel.avatar,
      subscribersText: channel.subscribersText || formatCount(channel.subscribers),
    },
    ...playbook(decorated),
  };
});

/* ------------------------------------------------------------------ */
/* studio export (private numbers, imported from the user's own file)  */
/* ------------------------------------------------------------------ */

route('GET', '/api/studio', async () => {
  const saved = store.studioImport;
  if (!saved?.rows?.length) return { imported: false };
  return {
    imported: true,
    importedAt: saved.importedAt,
    source: saved.source,
    columns: saved.columns,
    ...analyzeStudio(saved.rows),
  };
});

route('POST', '/api/studio/import', async ({ body }) => {
  const csv = typeof body.csv === 'string' ? body.csv : '';
  if (!csv.trim()) {
    throw Object.assign(new Error('Upload the CSV Studio gave you, or paste its contents.'), { status: 400 });
  }
  const parsed = parseStudioCsv(csv);
  const saved = store.setStudioImport({
    source: String(body.source || 'studio-export.csv').slice(0, 120),
    rows: parsed.rows,
    columns: parsed.columns,
  });
  return {
    imported: true,
    importedAt: saved.importedAt,
    source: saved.source,
    columns: saved.columns,
    skippedRows: parsed.skipped,
    ...analyzeStudio(saved.rows),
  };
});

route('DELETE', '/api/studio', async () => ({ cleared: store.clearStudioImport() }));

/* ------------------------------------------------------------------ */
/* a/b tests (planned here, run by YouTube, recorded here)             */
/* ------------------------------------------------------------------ */

const EXPERIMENT_STATUS = new Set(['planned', 'running', 'done']);
const EXPERIMENT_RESULT = new Set(['winner', 'same', 'inconclusive']);

route('GET', '/api/experiments', async () => ({ experiments: store.listExperiments() }));

route('POST', '/api/experiments', async ({ body }) => {
  const plan = normalisePlan(body);
  return { experiment: store.addExperiment(plan), review: reviewPlan(plan) };
});

route('PATCH', '/api/experiments/:id', async ({ params, body }) => {
  const patch = {};
  if (body.status != null) {
    if (!EXPERIMENT_STATUS.has(body.status)) {
      throw Object.assign(new Error('status must be planned, running or done'), { status: 400 });
    }
    patch.status = body.status;
  }
  if ('result' in body) {
    if (body.result != null && !EXPERIMENT_RESULT.has(body.result)) {
      throw Object.assign(new Error('result must be winner, same, inconclusive or null'), { status: 400 });
    }
    patch.result = body.result ?? null;
  }
  if ('winner' in body) {
    const allowed = new Set((store.experiment(params.id)?.variants || []).map((variant) => variant.label));
    if (body.winner != null && !allowed.has(body.winner)) {
      throw Object.assign(new Error(`winner must be one of: ${[...allowed].join(', ') || 'none'}`), { status: 400 });
    }
    patch.winner = body.winner ?? null;
  }
  if (typeof body.notes === 'string') patch.notes = body.notes;

  const experiment = store.updateExperiment(params.id, patch);
  if (!experiment) throw Object.assign(new Error('No test with that id'), { status: 404 });
  return { experiment };
});

route('DELETE', '/api/experiments/:id', async ({ params }) => ({ removed: store.removeExperiment(params.id) }));

/* ------------------------------------------------------------------ */
/* insights: comments, transcripts, velocity, shorts                   */
/* ------------------------------------------------------------------ */

/** The channel an insight is about: an explicit one, else the primary channel. */
function channelFor(url) {
  const requested = url.searchParams.get('channelId') || '';
  const entry = requested ? store.channel(requested) : store.myChannel;
  if (!entry?.id) {
    throw Object.assign(
      new Error('Add one of your channels first — these insights read your own uploads.'),
      { status: 400 },
    );
  }
  return entry;
}

route('GET', '/api/insights/comments', async ({ url }) => {
  const entry = channelFor(url);
  const o = opts(url);
  const perVideo = Math.min(Math.max(Number(url.searchParams.get('perVideo')) || 20, 5), 50);
  const videoCount = Math.min(Math.max(Number(url.searchParams.get('videos')) || 5, 1), 10);
  const videos = (await yt.getChannelVideos(entry.id, { ...o, limit: videoCount })).filter(
    (video) => video.comments !== 0,
  );

  // The transport limiter caps real concurrency, so firing these together is
  // polite; doing them one by one would take six round trips of wall time.
  const batches = await Promise.all(
    videos.slice(0, videoCount).map(async (video) => {
      try {
        return { video, comments: await yt.getComments(video.id, { ...o, limit: perVideo }) };
      } catch {
        return { video, comments: [] };
      }
    }),
  );

  const collected = [];
  const used = [];
  for (const batch of batches) {
    if (!batch.comments.length) continue;
    used.push({
      id: batch.video.id,
      title: batch.video.title,
      viewsText: formatCount(batch.video.views),
      comments: batch.comments.length,
    });
    for (const comment of batch.comments) collected.push({ ...comment, videoId: batch.video.id });
  }

  return {
    channel: { id: entry.id, title: entry.title || entry.id },
    videos: used,
    ...mineComments(collected),
  };
});

route('GET', '/api/insights/script', async ({ url }) => {
  const id = url.searchParams.get('id') || '';
  if (!id) throw Object.assign(new Error('Pass a video id or URL as ?id='), { status: 400 });
  const o = opts(url);

  // Captions first, description second. Since 2024 YouTube serves signed
  // caption tracks only alongside a proof-of-origin token, so an empty track is
  // the normal outcome — the description is the fallback that always works, and
  // chapter titles are usually the strongest lines in it.
  const transcript = await yt.getTranscript(id, o);
  const lite = await yt.getVideoLite(id, o).catch(() => null);
  const full = await yt.getVideo(id, o).catch(() => null);
  const fromCaptions = transcript.lines.length > 0;
  const lines = fromCaptions ? transcript.lines : descriptionLines(full?.description || '');

  return {
    video: lite
      ? { id: lite.id, title: lite.title, viewsText: formatCount(lite.views), ageHours: lite.ageHours, thumbnail: lite.thumbnail }
      : { id },
    source: fromCaptions ? 'captions' : 'description',
    language: transcript.language,
    auto: transcript.auto,
    lineCount: lines.length,
    packaging: packagingLines(lines),
    note: fromCaptions
      ? transcript.note
      : 'Caption tracks are gated now, so videoQ read your description and chapter titles instead — the words you already wrote. Add chapters to a description and this gets much sharper.',
  };
});

route('GET', '/api/insights/velocity', async ({ url }) => {
  const entry = channelFor(url);
  const o = opts(url);
  const videos = await yt.getChannelVideos(entry.id, { ...o, limit: 20 });
  // Every visit is a data point. Ten is enough: the newest uploads are the ones
  // velocity is for, and older ones only supply the baseline.
  for (const video of videos.slice(0, 10)) {
    if (Number.isInteger(video.views)) store.recordVelocity(video.id, video.views);
  }
  return {
    channel: { id: entry.id, title: entry.title || entry.id },
    ...velocityReport(store.velocitySeries(), decorateVideos(videos)),
  };
});

route('GET', '/api/insights/shorts', async ({ url }) => {
  const entry = channelFor(url);
  const o = opts(url);
  const [longs, shorts] = await Promise.all([
    yt.getChannelVideos(entry.id, { ...o, limit: 30 }),
    yt.getChannelVideos(entry.id, { ...o, limit: 12, tab: 'shorts' }).catch(() => []),
  ]);
  // Shorts rows carry no publish date, and the pair has to be checked against
  // the long uploads. One cheap player read per Short fills that gap.
  const dated = await Promise.all(
    shorts.map(async (short) => {
      const lite = await yt.getVideoLite(short.id, o).catch(() => null);
      return { ...short, publishedAt: lite?.publishedAt || null, views: lite?.views ?? short.views };
    }),
  );
  return {
    channel: { id: entry.id, title: entry.title || entry.id },
    ...shortsLift({ shorts: dated, longs }, { windowDays: 3 }),
  };
});

/* -------- growth radar (platform tactics vs this channel) -------- */

const radarReport = async () => radar.report(await myChannelOverview(null), { hasStudio: Boolean(store.studioImport) });

route('GET', '/api/radar', async () => radarReport());

route('POST', '/api/radar/plan', async () => radar.plan(store.settings, await radarReport()));

route('POST', '/api/radar/read', async ({ body }) => radar.readPage(store.settings, body?.url));

/* -------- my channels (a roster, not a single channel) -------- */

route('GET', '/api/my-channels', async () => ({
  channels: store.myChannels.map((c) => {
    const snapshots = c.snapshots || [];
    const last = snapshots[snapshots.length - 1];
    return {
      ...c,
      // Rosters written before the counts moved onto the entry only carry them
      // in snapshots — read the newest one instead of returning undefined.
      subscribers: c.subscribers ?? last?.subscribers ?? null,
      videos: c.videos ?? last?.videos ?? null,
      growth: growthFromSnapshots(snapshots),
    };
  }),
  primaryId: store.myChannel?.id || null,
}));

route('POST', '/api/my-channels', async ({ body }) => {
  const input = String(body.input || body.id || '').trim();
  if (!input) throw Object.assign(new Error('Paste a channel URL, @handle or channel id'), { status: 400 });
  const o = { region: store.settings.region, language: store.settings.language };
  const id = await yt.resolveChannelId(input, o);
  const channel = await yt.getChannel(id, o);
  const entry = store.addMyChannel({
    id: channel.id,
    title: channel.title,
    handle: channel.handle,
    avatar: channel.avatar,
    subscribers: channel.subscribers,
    videos: channel.videosCount,
  });
  if (body.primary === true || store.myChannels.length === 1) store.setPrimaryChannel(entry.id);
  return {
    channel: { ...channel, subscribersText: channel.subscribersText || formatCount(channel.subscribers) },
    myChannel: entry,
    primaryId: store.myChannel?.id || null,
  };
});

route('DELETE', '/api/my-channels/:id', async ({ params }) => ({
  removed: store.removeMyChannel(params.id),
  primaryId: store.myChannel?.id || null,
}));

route('POST', '/api/my-channels/:id/primary', async ({ params }) => {
  const entry = store.setPrimaryChannel(params.id);
  if (!entry) throw Object.assign(new Error('That channel is not in your roster'), { status: 404 });
  return { primaryId: entry.id, myChannel: entry };
});

// Saved drag order for the roster. Kept separate from /primary on purpose:
// starring a channel should not reshuffle the list you arranged.
route('POST', '/api/my-channels/reorder', async ({ body }) => {
  const ids = Array.isArray(body.ids) ? body.ids.filter((id) => typeof id === 'string' && id) : [];
  if (!ids.length) throw Object.assign(new Error('Send the channel ids in the order you want'), { status: 400 });
  const channels = store.reorderMyChannels(ids);
  return {
    channels: channels.map((c) => c.id),
    order: channels.map((c) => ({ id: c.id, title: c.title || c.id })),
    primaryId: store.myChannel?.id || null,
  };
});

/* -------- my channel -------- */

route('GET', '/api/my-channel', async () => ({
  connected: Boolean(store.myChannel?.id),
  channel: store.myChannel,
  growth: store.myChannel ? growthFromSnapshots(store.myChannel.snapshots || []) : null,
}));

route('POST', '/api/my-channel', async ({ body }) => {
  const input = String(body.input || body.id || '').trim();
  if (!input) throw Object.assign(new Error('Paste your channel URL, @handle or channel id'), { status: 400 });
  const o = { region: store.settings.region, language: store.settings.language };
  const id = await yt.resolveChannelId(input, o);
  const channel = await yt.getChannel(id, o);
  const entry = store.setMyChannel({
    id: channel.id,
    title: channel.title,
    handle: channel.handle,
    avatar: channel.avatar,
    subscribers: channel.subscribers,
    videos: channel.videosCount,
  });
  return {
    channel: { ...channel, subscribersText: channel.subscribersText || formatCount(channel.subscribers) },
    myChannel: entry,
    growth: growthFromSnapshots(entry.snapshots || []),
  };
});

route('DELETE', '/api/my-channel', async () => ({ removed: store.clearMyChannel() }));

route('GET', '/api/my-channel/overview', async ({ url }) =>
  myChannelOverview(url.searchParams.get('channelId')),
);

/* ------------------------------------------------------------------ */
/* static + dispatch                                                   */
/* ------------------------------------------------------------------ */

async function serveStatic(req, res, pathname) {
  const relative = pathname === '/' ? 'index.html' : decodeURIComponent(pathname).replace(/^\/+/, '');
  const filePath = path.join(PUBLIC_DIR, relative);
  if (!filePath.startsWith(PUBLIC_DIR)) return sendText(res, 403, 'Forbidden');

  try {
    const stat = await fs.promises.stat(filePath);
    if (!stat.isFile()) throw new Error('not a file');
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Content-Length': stat.size,
      'Cache-Control': 'no-cache',
    });
    fs.createReadStream(filePath).pipe(res);
  } catch {
    // SPA fallback
    const indexPath = path.join(PUBLIC_DIR, 'index.html');
    try {
      const html = await fs.promises.readFile(indexPath);
      res.writeHead(200, { 'Content-Type': MIME['.html'], 'Cache-Control': 'no-cache' });
      res.end(html);
    } catch {
      sendText(res, 404, 'Not found');
    }
  }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const pathname = url.pathname;

  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': 'Content-Type',
      'Access-Control-Allow-Methods': 'GET,POST,PUT,DELETE,OPTIONS',
      'Access-Control-Max-Age': '600',
    });
    return res.end();
  }

  if (!pathname.startsWith('/api/')) {
    if (req.method !== 'GET' && req.method !== 'HEAD') return sendText(res, 405, 'Method not allowed');
    return serveStatic(req, res, pathname);
  }

  const started = Date.now();
  for (const r of routes) {
    if (r.method !== req.method && !(r.method === 'GET' && req.method === 'HEAD')) continue;
    const match = r.re.exec(pathname);
    if (!match) continue;
    const params = {};
    r.keys.forEach((key, i) => { params[key] = decodeURIComponent(match[i + 1]); });
    try {
      const body = ['POST', 'PUT', 'PATCH'].includes(req.method) ? await readBody(req) : {};
      const result = await r.handler({ url, params, body, req });
      sendJson(res, 200, result);
      if (process.env.VIDEOQ_LOG !== 'off') {
        console.log(`${req.method} ${pathname}${url.search.replace(/api[Kk]ey=[^&]+/g, 'apiKey=***')} → 200 ${Date.now() - started}ms`);
      }
    } catch (err) {
      const status = err.status || 500;
      if (status >= 500 || process.env.VIDEOQ_DEBUG) console.error(`${req.method} ${pathname} → ${status}`, err);
      sendJson(res, status, { error: err.message || 'Something went wrong', endpoint: pathname });
    }
    return undefined;
  }

  return sendJson(res, 404, { error: `No API route for ${req.method} ${pathname}` });
});

const PORT = Number(process.env.PORT) || 4321;

function banner(port) {
  console.log('');
  console.log('  videoQ is running');
  console.log(`  Dashboard  http://localhost:${port}`);
  console.log('  Data       YouTube public web API (no key needed)');
  const llm = ai.llmStatus(store.settings);
  console.log('  LLM        ' + (llm.configured ? `${llm.model} @ ${llm.baseUrl}` : 'off (heuristic engine)'));
  const channels = store.myChannels;
  console.log(
    '  Channels   ' +
      (channels.length
        ? `${channels.length} in roster — primary: ${store.myChannel?.title || store.myChannel?.id}`
        : 'none yet — set one in the dashboard'),
  );
  console.log('  Extension  load the /extension folder unpacked in Chrome');
  console.log('');
}

/**
 * Binds the first free port. Each attempt uses its own pair of one-shot
 * listeners (removed on settle) so retries cannot stack up, and the banner
 * reports the port the socket actually got instead of the one we asked for.
 */
function listen(port, attempt = 0) {
  const onError = (err) => {
    server.removeListener('listening', onListening);
    if (err.code === 'EADDRINUSE' && attempt < 10) {
      console.warn(`Port ${port} is busy, trying ${port + 1}…`);
      listen(port + 1, attempt + 1);
    } else {
      console.error('Could not start videoQ:', err.message);
      process.exit(1);
    }
  };
  const onListening = () => {
    server.removeListener('error', onError);
    banner(server.address()?.port ?? port);
  };
  server.once('error', onError);
  server.once('listening', onListening);
  server.listen(port);
}

listen(PORT);

// A single failed YouTube call should never take the dashboard down with it.
process.on('unhandledRejection', (reason) => {
  console.error('videoQ unhandled rejection:', reason instanceof Error ? reason.message : reason);
});
process.on('uncaughtException', (err) => {
  console.error('videoQ uncaught exception:', err?.message || err);
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    try { store.flush(); } catch (err) { console.error('Could not flush store:', err.message); }
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 1500).unref?.();
  });
}

export { server, store, scoreOneKeyword };
