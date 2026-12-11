/**
 * YouTube data layer for videoQ.
 *
 * Uses YouTube's public web ("Innertube") endpoints — the same requests the
 * youtube.com website makes — so no API key is required. An optional
 * YouTube Data API v3 key can be supplied in Settings and is used by the
 * server for nothing today except a quota-friendly health check; the
 * Innertube path is what powers every feature.
 *
 * Responses are cached in memory (per-process) and outbound requests are
 * limited so we stay a polite client.
 */

import fs from 'node:fs';

const CLIENT_VERSION = '2.20241201.00.00';
const ORIGIN = 'https://www.youtube.com';
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const BASE_CONTEXT = {
  client: {
    clientName: 'WEB',
    clientVersion: CLIENT_VERSION,
    userAgent: UA,
    hl: 'en',
    gl: 'US',
    originalUrl: 'https://www.youtube.com/',
    platform: 'DESKTOP',
  },
};

/* ------------------------------------------------------------------ */
/* cache + limiter                                                     */
/* ------------------------------------------------------------------ */

const cache = new Map(); // key -> { value, expires, ttl }
const CACHE_LIMIT = 1200;

/**
 * The cache is mirrored to disk, so restarting the server does not mean
 * re-fetching every channel and video from YouTube. Only long-lived entries
 * are persisted — a 5-minute search result is stale by the time it is useful
 * again, and persisting it would just make the file bigger.
 */
const CACHE_FILE = new URL('../data/cache.json', import.meta.url);
const PERSIST_MIN_TTL = 300;
const PERSIST_LIMIT = 400;
let cacheSaveTimer = null;
const stats = { hits: 0, misses: 0, network: 0, errors: 0, deduped: 0 };
const inflight = new Map(); // key -> Promise

function cacheGet(key) {
  const hit = cache.get(key);
  if (!hit) {
    stats.misses++;
    return undefined;
  }
  if (hit.expires < Date.now()) {
    cache.delete(key);
    stats.misses++;
    return undefined;
  }
  stats.hits++;
  // refresh LRU position
  cache.delete(key);
  cache.set(key, hit);
  return hit.value;
}

function cacheSet(key, value, ttlSeconds) {
  cache.set(key, { value, expires: Date.now() + ttlSeconds * 1000, ttl: ttlSeconds });
  while (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value);
  if (ttlSeconds >= PERSIST_MIN_TTL) scheduleCacheSave();
}

/**
 * Drops cached reads so the next call goes back to YouTube. Used when a
 * caller explicitly asks for fresh metadata (a title or description that was
 * just edited is still the old one in a 10-minute cache).
 */
function cacheDrop(...keys) {
  for (const key of keys) cache.delete(key);
}

function scheduleCacheSave() {
  if (cacheSaveTimer) return;
  cacheSaveTimer = setTimeout(() => {
    cacheSaveTimer = null;
    saveCache();
  }, 5000);
  cacheSaveTimer.unref?.();
}

function saveCache() {
  try {
    const now = Date.now();
    const entries = [];
    for (const [key, entry] of cache) {
      if (!entry || entry.expires <= now || (entry.ttl || 0) < PERSIST_MIN_TTL) continue;
      entries.push([key, entry.value, entry.expires]);
    }
    const tmp = new URL('../data/cache.json.tmp', import.meta.url);
    fs.mkdirSync(new URL('../data/', import.meta.url), { recursive: true });
    fs.writeFileSync(tmp, JSON.stringify({ savedAt: new Date().toISOString(), entries: entries.slice(-PERSIST_LIMIT) }), 'utf8');
    fs.renameSync(tmp, CACHE_FILE);
  } catch {
    /* a cache that cannot be written to disk is still a working memory cache */
  }
}

function loadCache() {
  let restored = 0;
  try {
    const raw = JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8'));
    const now = Date.now();
    for (const [key, value, expires] of raw.entries || []) {
      if (!key || !expires || expires <= now) continue;
      cache.set(key, { value, expires, ttl: Math.round((expires - now) / 1000) });
      restored++;
    }
  } catch {
    /* no cache file yet, or an unreadable one — start empty */
  }
  return restored;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const backoff = (attempt, base = 350) => Math.round(base * 2 ** attempt * (0.7 + Math.random() * 0.6));

/**
 * Collapses concurrent identical requests into one network call. Two widgets
 * asking for the same channel at the same time used to mean two round trips
 * to YouTube; now the second waits on the first.
 */
function dedupe(key, producer) {
  if (inflight.has(key)) {
    stats.deduped++;
    return inflight.get(key);
  }
  const promise = (async () => {
    try {
      return await producer();
    } finally {
      inflight.delete(key);
    }
  })();
  inflight.set(key, promise);
  return promise;
}

class Limiter {
  constructor(max) {
    this.max = max;
    this.active = 0;
    this.queue = [];
  }
  async run(fn) {
    if (this.active >= this.max) {
      await new Promise((resolve) => this.queue.push(resolve));
    }
    this.active++;
    try {
      return await fn();
    } finally {
      this.active--;
      const next = this.queue.shift();
      if (next) next();
    }
  }
}

const limiter = new Limiter(5);
loadCache();

/* ------------------------------------------------------------------ */
/* transport                                                           */
/* ------------------------------------------------------------------ */

export class YouTubeError extends Error {
  constructor(message, status) {
    super(message);
    this.name = 'YouTubeError';
    this.status = status || 502;
  }
}

function buildContext(region, language) {
  return {
    ...BASE_CONTEXT,
    client: {
      ...BASE_CONTEXT.client,
      hl: language || 'en',
      gl: region || 'US',
    },
  };
}

async function innertube(endpoint, body, { region, language } = {}) {
  const url = `${ORIGIN}/youtubei/v1/${endpoint}?prettyPrint=false`;
  const payload = { context: buildContext(region, language), ...body };

  let lastError;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      stats.network++;
      const res = await limiter.run(() =>
        fetch(url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'User-Agent': UA,
            'Accept-Language': `${language || 'en'}-${region || 'US'},en;q=0.9`,
            'X-Youtube-Client-Name': '1',
            'X-Youtube-Client-Version': CLIENT_VERSION,
            Origin: ORIGIN,
          },
          body: JSON.stringify(payload),
          signal: AbortSignal.timeout(20000),
        }),
      );

      if (res.status === 429 || res.status >= 500) {
        stats.errors++;
        const retryAfter = Number(res.headers.get('retry-after'));
        const wait = Number.isFinite(retryAfter) && retryAfter > 0
          ? Math.min(retryAfter * 1000, 8000)
          : backoff(attempt);
        lastError = new YouTubeError(
          `YouTube returned ${res.status}${res.status === 429 ? ' (rate limited)' : ''}`,
          503,
        );
        await sleep(wait);
        continue;
      }
      if (!res.ok) {
        const text = await res.text().catch(() => '');
        throw new YouTubeError(`YouTube rejected the request (${res.status})${text ? `: ${text.slice(0, 160)}` : ''}`, 502);
      }
      return await res.json();
    } catch (err) {
      lastError = err;
      if (err.name === 'TimeoutError' || err.name === 'AbortError') {
        stats.errors++;
        lastError = new YouTubeError('YouTube did not respond in time', 504);
        await sleep(backoff(attempt, 300));
        continue;
      }
      if (!(err instanceof YouTubeError)) {
        lastError = new YouTubeError(`Network error talking to YouTube: ${err.message}`, 502);
      }
      if (attempt === 2) break;
    }
  }
  throw lastError instanceof YouTubeError ? lastError : new YouTubeError('Could not reach YouTube', 502);
}

/* ------------------------------------------------------------------ */
/* generic helpers                                                     */
/* ------------------------------------------------------------------ */

/** Depth-first walk over a parsed JSON tree. */
export function walk(node, visit, depth = 0) {
  if (!node || depth > 24) return;
  if (Array.isArray(node)) {
    for (const item of node) walk(item, visit, depth + 1);
    return;
  }
  if (typeof node !== 'object') return;
  visit(node);
  for (const value of Object.values(node)) {
    if (value && typeof value === 'object') walk(value, visit, depth + 1);
  }
}

/** Every string found under a node, in order. */
function stringsIn(node, limit = 400) {
  const out = [];
  walk(node, (obj) => {
    for (const value of Object.values(obj)) {
      if (typeof value === 'string' && value.trim() && out.length < limit) out.push(value);
    }
  });
  return out;
}

function firstMatch(node, re) {
  for (const s of stringsIn(node)) {
    const m = s.match(re);
    if (m) return m;
  }
  return null;
}

function text(node) {
  if (!node) return '';
  if (typeof node === 'string') return node;
  if (Array.isArray(node)) return node.map(text).find(Boolean) || '';
  if (node.simpleText) return node.simpleText;
  if (node.content) return node.content;
  if (node.runs) return node.runs.map((r) => r.text || '').join('');
  if (node.text?.content) return node.text.content;
  if (node.dynamicTextViewModel?.text?.content) return node.dynamicTextViewModel.text.content;
  return '';
}

/** "1.2M", "19K", "1,234" -> number */
export function parseCount(value) {
  if (value == null) return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  const raw = String(value).replace(/\u00a0/g, ' ').replace(/,/g, '').trim();
  const m = raw.match(/(-?\d+(?:\.\d+)?)\s*([KMB])?/i);
  if (!m) return null;
  const n = parseFloat(m[1]);
  const suffix = (m[2] || '').toUpperCase();
  const mult = suffix === 'B' ? 1e9 : suffix === 'M' ? 1e6 : suffix === 'K' ? 1e3 : 1;
  return Math.round(n * mult);
}

/** "52 minutes ago", "3 days ago", "Streamed 2 weeks ago" -> Date */
export function parseRelativeDate(input) {
  if (!input) return null;
  const s = String(input).toLowerCase();
  const m = s.match(/(\d+)\s*(second|minute|hour|day|week|month|year)s?\s*ago/);
  if (!m) return null;
  const n = Number(m[1]);
  const unit = m[2];
  const ms = {
    second: 1000,
    minute: 60_000,
    hour: 3_600_000,
    day: 86_400_000,
    week: 604_800_000,
    month: 2_592_000_000,
    year: 31_536_000_000,
  }[unit];
  return new Date(Date.now() - n * ms);
}

/** "Oct 24, 2009" -> Date */
export function parseAbsoluteDate(input) {
  if (!input) return null;
  const cleaned = String(input).replace(/^(premiered|streamed live on|streamed on|published on)\s*/i, '').trim();
  const ts = Date.parse(cleaned);
  if (Number.isNaN(ts)) return null;
  const d = new Date(ts);
  // Guard against YouTube occasionally omitting the year on recent uploads.
  if (d.getTime() > Date.now() + 86_400_000) return null;
  return d;
}

function bestThumb(thumbs) {
  if (!Array.isArray(thumbs) || !thumbs.length) return '';
  const sorted = [...thumbs].sort((a, b) => (a.width || 0) - (b.width || 0));
  return sorted[sorted.length - 1]?.url || '';
}

/* ------------------------------------------------------------------ */
/* search                                                              */
/* ------------------------------------------------------------------ */

function varint(n) {
  const bytes = [];
  let v = n;
  while (v > 127) {
    bytes.push((v & 127) | 128);
    v >>>= 7;
  }
  bytes.push(v);
  return Buffer.from(bytes);
}
const pbString = (field, buf) => Buffer.concat([varint((field << 3) | 2), varint(buf.length), buf]);
const pbVarint = (field, n) => Buffer.concat([varint(field << 3), varint(n)]);

export const SORTS = { relevance: 0, rating: 1, date: 2, views: 3 };
export const UPLOAD_DATES = { all: 0, hour: 1, today: 2, week: 3, month: 4, year: 5 };
const TYPE_VIDEO = 1;

/**
 * Builds the protobuf `params` value YouTube uses for search filters.
 * sortBy lives in field 1; field 2 carries upload date + content type.
 */
export function searchParams({ sort = 'relevance', upload = 'all', type = 'video', hd = false, live = false } = {}) {
  const filters = [];
  if (UPLOAD_DATES[upload]) filters.push(pbVarint(1, UPLOAD_DATES[upload]));
  filters.push(pbVarint(2, type === 'channel' ? 2 : TYPE_VIDEO));
  if (hd) filters.push(pbVarint(4, 1));
  if (live) filters.push(pbVarint(4, 5));
  const parts = [];
  if (SORTS[sort]) parts.push(pbVarint(1, SORTS[sort]));
  parts.push(pbString(2, Buffer.concat(filters)));
  return Buffer.concat(parts).toString('base64');
}

function parseVideoRenderer(node) {
  const thumb = bestThumb(node.thumbnail?.thumbnails);
  const durationText = text(node.lengthText);
  return {
    id: node.videoId,
    title: text(node.title),
    thumbnail: thumb,
    channel: {
      id: node.ownerText?.runs?.[0]?.navigationEndpoint?.browseEndpoint?.browseId || node.longBylineText?.runs?.[0]?.navigationEndpoint?.browseEndpoint?.browseId || '',
      name: text(node.ownerText) || text(node.longBylineText),
      verified: Boolean(node.ownerBadges?.length),
    },
    views: parseCount(text(node.viewCountText) || text(node.shortViewCountText)),
    viewsText: text(node.viewCountText) || text(node.shortViewCountText),
    publishedText: text(node.publishedTimeText),
    publishedAt: parseRelativeDate(text(node.publishedTimeText)),
    durationText,
    durationSeconds: parseDuration(durationText),
    live: Boolean(node.badges?.some((b) => /LIVE/i.test(JSON.stringify(b)))),
    description: text(node.detailedMetadataSnippets?.[0]?.snippetText),
  };
}

function parseLockupRenderer(node, fallbackChannel = null) {
  const strings = stringsIn(node, 200);
  const viewsText = strings.find((s) => /\bviews?\b|\bwatching\b/i.test(s) && /\d/.test(s)) || '';
  const publishedText = strings.find((s) => /(ago|premiered|streamed|scheduled|waiting)/i.test(s)) || '';
  const durationText = strings.find((s) => /^\d+(:\d+){1,2}$/.test(s)) || '';
  const title =
    node.metadata?.lockupMetadataViewModel?.title?.content ||
    node.metadata?.lockupMetadataViewModel?.title?.dynamicTextViewModel?.text?.content ||
    strings.find((s) => s.length > 1 && s !== viewsText && s !== publishedText && s !== durationText) ||
    '';
  const thumb =
    bestThumb(node.contentImage?.thumbnailViewModel?.image?.sources) ||
    bestThumb(node.contentImage?.collectionThumbnailViewModel?.primaryThumbnail?.thumbnailViewModel?.image?.sources);
  return {
    id: node.contentId,
    title,
    thumbnail: thumb,
    channel: fallbackChannel || { id: '', name: '' },
    views: parseCount(viewsText),
    viewsText,
    publishedText,
    publishedAt: parseRelativeDate(publishedText),
    durationText,
    durationSeconds: parseDuration(durationText),
    live: /watching/i.test(viewsText),
    description: '',
  };
}

/**
 * Shorts tab rows are a different renderer (`shortsLockupViewModel`): the video
 * id hides in the watch endpoint, and the title and view count in overlay
 * metadata. Nothing here has a publish date, so the caller must not invent one.
 */
function parseShortsLockup(node, fallbackChannel = null) {
  const reel = node.onTap?.innertubeCommand?.reelWatchEndpoint;
  const id = reel?.videoId || String(node.entityId || '').replace(/^shorts-shelf-item-/, '') || '';
  const overlay = node.overlayMetadata || {};
  const viewsText = overlay.secondaryText?.content || node.viewCountText?.content || '';
  const accessibility = String(node.accessibilityText || '');
  const title = overlay.primaryText?.content || accessibility.split(',')[0].trim() || '';
  return {
    id,
    title,
    thumbnail: bestThumb(reel?.thumbnail?.thumbnails) || (id ? `https://i.ytimg.com/vi/${id}/frame0.jpg` : ''),
    channel: fallbackChannel || { id: '', name: '' },
    views: parseCount(viewsText) ?? parseCount(accessibility),
    viewsText,
    publishedText: '',
    publishedAt: null,
    durationText: '',
    durationSeconds: null,
    isShort: true,
    live: false,
    description: '',
  };
}

function parseDuration(value) {
  if (!value) return null;
  const parts = String(value).split(':').map((p) => Number(p));
  if (parts.some((p) => Number.isNaN(p))) return null;
  return parts.reduce((acc, p) => acc * 60 + p, 0);
}

export async function searchVideos(query, { sort = 'relevance', upload = 'all', limit = 20, region, language } = {}) {
  const q = String(query || '').trim();
  if (!q) throw new YouTubeError('A search query is required', 400);
  const params = searchParams({ sort, upload });
  const key = `search:${q}:${params}:${region || ''}:${language || ''}`;
  const cached = cacheGet(key);
  if (cached) return cached.slice(0, limit);

  const data = await dedupe(key, () => innertube('search', { query: q, params }, { region, language }));
  const videos = [];
  const channels = [];
  walk(data, (node) => {
    if (node.videoRenderer && videos.length < 60) {
      const parsed = parseVideoRenderer(node.videoRenderer);
      if (parsed.id && parsed.title) videos.push(parsed);
    } else if (node.channelRenderer && channels.length < 20) {
      channels.push({
        id: node.channelRenderer.channelId,
        title: text(node.channelRenderer.title),
        thumbnail: bestThumb(
          node.channelRenderer.thumbnail?.thumbnails ||
            node.channelRenderer.avatar?.thumbnails ||
            node.channelRenderer.image?.sources,
        ),
        subscribers: parseCount(text(node.channelRenderer.subscriberCountText) || text(node.channelRenderer.videoCountText)),
        subscribersText: text(node.channelRenderer.subscriberCountText),
        videosText: text(node.channelRenderer.videoCountText),
        handle: text(node.channelRenderer.subscriberCountText) && node.channelRenderer.navigationEndpoint?.browseEndpoint?.canonicalBaseUrl || '',
      });
    }
  });
  const result = videos.length ? videos : [];
  Object.defineProperty(result, 'channels', { value: channels, enumerable: false });
  cacheSet(key, result, 300);
  return result.slice(0, limit);
}

export async function searchChannels(query, { region, language, limit = 12 } = {}) {
  const q = String(query || '').trim();
  if (!q) throw new YouTubeError('A search query is required', 400);
  const key = `chsearch:${q}:${region || ''}`;
  const cached = cacheGet(key);
  if (cached) return cached.slice(0, limit);
  const data = await dedupe(
    key,
    () => innertube('search', { query: q, params: searchParams({ type: 'channel' }) }, { region, language }),
  );
  const out = [];
  walk(data, (node) => {
    if (node.channelRenderer && out.length < 30) {
      out.push({
        id: node.channelRenderer.channelId,
        title: text(node.channelRenderer.title),
        thumbnail: bestThumb(
          node.channelRenderer.thumbnail?.thumbnails ||
            node.channelRenderer.avatar?.thumbnails ||
            node.channelRenderer.image?.sources,
        ),
        subscribers: parseCount(text(node.channelRenderer.subscriberCountText)),
        subscribersText: text(node.channelRenderer.subscriberCountText),
        videosText: text(node.channelRenderer.videoCountText),
        handle: node.channelRenderer.navigationEndpoint?.browseEndpoint?.canonicalBaseUrl || '',
        description: text(node.channelRenderer.descriptionSnippet),
      });
    }
  });
  cacheSet(key, out, 900);
  return out.slice(0, limit);
}

/* ------------------------------------------------------------------ */
/* channels                                                            */
/* ------------------------------------------------------------------ */

export async function resolveChannelId(input, { region, language } = {}) {
  const raw = String(input || '').trim();
  if (!raw) throw new YouTubeError('Enter a channel URL, @handle, or channel ID', 400);

  const direct = raw.match(/UC[\w-]{22}/);
  if (direct && (raw.startsWith('UC') || raw.includes('/channel/'))) return direct[0];

  if (/^UC[\w-]{22}$/.test(raw)) return raw;

  let url = raw;
  if (!/^https?:\/\//i.test(url)) {
    if (url.startsWith('@')) url = `https://www.youtube.com/${url}`;
    else if (/youtube\.com|youtu\.be/i.test(url)) url = `https://${url.replace(/^https?:\/\//, '')}`;
    else url = `https://www.youtube.com/@${url.replace(/^@/, '')}`;
  }

  const key = `resolve:${url}`;
  const cached = cacheGet(key);
  if (cached) return cached;

  const data = await dedupe(key, () => innertube('navigation/resolve_url', { url }, { region, language }));
  const id =
    data?.endpoint?.browseEndpoint?.browseId ||
    data?.endpoint?.watchEndpoint?.browseId ||
    data?.endpoint?.reelWatchEndpoint?.browseId;
  if (!id) throw new YouTubeError(`Could not find a channel for "${raw}"`, 404);
  cacheSet(key, id, 3600);
  return id;
}

export async function getChannel(id, { region, language, about = true } = {}) {
  const key = `channel:${id}:${region || ''}`;
  const cached = cacheGet(key);
  if (cached) return cached;

  const data = await dedupe(key, () => innertube('browse', { browseId: id }, { region, language }));
  const meta = data?.metadata?.channelMetadataRenderer || {};
  const header = data?.header?.pageHeaderRenderer?.content?.pageHeaderViewModel;
  const oldHeader = data?.header?.c4TabbedHeaderRenderer;

  const metaRows = header?.metadata?.contentMetadataViewModel?.metadataRows || [];
  const flat = metaRows.flatMap((row) => (row.metadataParts || []).map((part) => part.text?.content || '')).filter(Boolean);
  const subsText = flat.find((s) => /subscriber/i.test(s)) || text(oldHeader?.subscriberCountText) || '';
  const videosText = flat.find((s) => /\bvideos?\b/i.test(s)) || '';
  const handle = flat.find((s) => s.startsWith('@')) || meta.vanityChannelUrl || '';

  const channel = {
    id: meta.externalId || id,
    title: meta.title || header?.title?.dynamicTextViewModel?.text?.content || text(oldHeader?.title) || 'Unknown channel',
    handle: handle.replace('https://www.youtube.com/', ''),
    avatar:
      bestThumb(meta.avatar?.thumbnails) ||
      bestThumb(header?.image?.decoratedAvatarViewModel?.avatar?.avatarViewModel?.image?.sources) ||
      bestThumb(oldHeader?.avatar?.thumbnails) ||
      '',
    banner:
      bestThumb(header?.banner?.imageBannerViewModel?.image?.sources) ||
      bestThumb(oldHeader?.banner?.thumbnails) ||
      '',
    description: meta.description || text(header?.description?.descriptionPreviewViewModel?.description) || '',
    keywords: (meta.keywords || '').split(/\s+/).filter(Boolean),
    subscribers: parseCount(subsText),
    subscribersText: subsText,
    videosCount: parseCount(videosText),
    videosCountText: videosText,
    totalViews: null,
    totalViewsText: '',
    joinedText: '',
    country: '',
    links: [],
    url: `https://www.youtube.com/channel/${meta.externalId || id}`,
  };

  if (about) {
    try {
      const extra = await getChannelAbout(channel.id, { region, language });
      Object.assign(channel, extra);
    } catch {
      /* about data is a nice-to-have */
    }
  }

  cacheSet(key, channel, 1800);
  return channel;
}

export async function getChannelAbout(id, { region, language } = {}) {
  const key = `about:${id}`;
  const cached = cacheGet(key);
  if (cached) return cached;

  // About tab params used by youtube.com/channel/<id>/about
  // The About panel is behind a continuation token, not a params blob. The old
  // params-based request silently returned a *video list* instead, so "total
  // views" used to be scraped from one video's counter — plausible-looking and
  // wrong. Read the panel, and report nothing when it cannot be read.
  const page = await dedupe(`channel:${id}:${region || ''}`, () =>
    innertube('browse', { browseId: id }, { region, language }),
  );

  let token = null;
  walk(page, (node) => {
    const panel = node.engagementPanelSectionListRenderer;
    if (token || !panel) return;
    if (!/about/i.test(panel.panelIdentifier || '')) return;
    token = panel.content?.continuationItemRenderer?.continuationEndpoint?.continuationCommand?.token || null;
  });

  let model = null;
  if (token) {
    try {
      const about = await innertube('browse', { continuation: token }, { region, language });
      walk(about, (node) => {
        if (!model && (node.aboutChannelViewModel || node.channelAboutFullMetadataRenderer)) {
          model = node.aboutChannelViewModel || node.channelAboutFullMetadataRenderer;
        }
      });
    } catch {
      /* the panel is optional: the rest of the channel page still works */
    }
  }

  const viewsText = text(model?.viewCountText);
  const links = [];
  walk(model || {}, (node) => {
    const url =
      node.channelExternalLinkViewModel?.link?.content ||
      node.navigationEndpoint?.urlEndpoint?.url ||
      node.urlEndpoint?.url;
    if (url && /^https?:\/\//.test(url)) links.push(url);
  });

  const result = {
    totalViews: parseCount(viewsText),
    totalViewsText: viewsText,
    joinedText: text(model?.joinedDateText),
    country: text(model?.country),
    subscriberText: text(model?.subscriberCountText),
    videoCountText: text(model?.videoCountText),
    description: text(model?.description),
    links: [...new Set(links)].filter((u) => !/youtube\.com/.test(u)).slice(0, 8),
    aboutAvailable: Boolean(model),
  };
  cacheSet(key, result, 3600);
  return result;
}

const TAB_PARAMS = {
  videos: 'EgZ2aWRlb3PyBgQKAjoA', // "Videos" tab, newest first
  shorts: 'EgZzaG9ydHPyBgUKA5oBAA%3D%3D', // "Shorts" tab
  streams: 'EgZzdHJlYW1z8gYECgJ6AA%3D%3D', // "Live" tab
};

export async function getChannelVideos(id, { region, language, limit = 30, tab = 'videos' } = {}) {
  const safeTab = TAB_PARAMS[tab] ? tab : 'videos';
  const key = `videos:${safeTab}:${id}:${region || ''}`;
  const cached = cacheGet(key);
  if (cached) return cached.slice(0, limit);

  const data = await dedupe(key, () =>
    innertube('browse', { browseId: id, params: TAB_PARAMS[safeTab] }, { region, language }),
  );

  // Lockup rows do not carry their own channel reference. Every video on this
  // tab belongs to the channel we just fetched, so attribute it here instead of
  // leaving the channel blank (which broke outlier grouping downstream).
  const meta = data?.metadata?.channelMetadataRenderer || {};
  const channelRef = { id: meta.externalId || id, name: meta.title || '' };

  const out = [];
  const seen = new Set();
  walk(data, (node) => {
    if (out.length >= 60) return;
    if (node.lockupViewModel && node.lockupViewModel.contentType === 'LOCKUP_CONTENT_TYPE_VIDEO') {
      const v = parseLockupRenderer(node.lockupViewModel, channelRef);
      if (v.id && !seen.has(v.id)) {
        seen.add(v.id);
        out.push(v);
      }
    } else if (node.shortsLockupViewModel) {
      const v = parseShortsLockup(node.shortsLockupViewModel, channelRef);
      if (v.id && !seen.has(v.id)) {
        seen.add(v.id);
        out.push(v);
      }
    } else if (node.gridVideoRenderer) {
      const v = parseVideoRenderer(node.gridVideoRenderer);
      if (v.id && !seen.has(v.id)) {
        seen.add(v.id);
        out.push(v);
      }
    } else if (node.videoRenderer) {
      const v = parseVideoRenderer(node.videoRenderer);
      if (v.id && !seen.has(v.id)) {
        seen.add(v.id);
        out.push(v);
      }
    }
  });
  cacheSet(key, out, 900);
  return out.slice(0, limit);
}

/* ------------------------------------------------------------------ */
/* videos                                                              */
/* ------------------------------------------------------------------ */

export function extractVideoId(input) {
  const raw = String(input || '').trim();
  if (/^[\w-]{11}$/.test(raw)) return raw;
  const patterns = [
    /[?&]v=([\w-]{11})/,
    /youtu\.be\/([\w-]{11})/,
    /\/shorts\/([\w-]{11})/,
    /\/embed\/([\w-]{11})/,
    /\/live\/([\w-]{11})/,
  ];
  for (const re of patterns) {
    const m = raw.match(re);
    if (m) return m[1];
  }
  return null;
}

export async function getVideo(input, { region, language, refresh = false } = {}) {
  const id = extractVideoId(input);
  if (!id) throw new YouTubeError('That does not look like a YouTube video URL or ID', 400);
  const key = `video:${id}:${region || ''}`;
  if (refresh) cacheDrop(key, `player:${id}:${region || ''}`, `lite:${id}`);
  const cached = cacheGet(key);
  if (cached) return cached;

  const player = await dedupe(`player:${id}:${region || ''}`, () =>
    innertube('player', { videoId: id, contentCheckOk: true, racyCheckOk: true }, { region, language }),
  );
  if (!player?.videoDetails) throw new YouTubeError('Video not found or unavailable', 404);
  const details = player.videoDetails;

  let next = null;
  try {
    next = await innertube('next', { videoId: id }, { region, language });
  } catch {
    /* watch-next data is best effort: likes, comments, publish date */
  }

  const raw = next ? JSON.stringify(next) : '';
  const likeMatch =
    raw.match(/"likeCountIfLikedNumber":"?(\d+)/) ||
    raw.match(/like this video along with ([\d,]+) other people/) ||
    raw.match(/"likeCount":\{"simpleText":"([\d,.KM]+)"/);
  const likes = likeMatch ? parseCount(likeMatch[1]) : null;

  const commentMatch =
    raw.match(/"commentCount":\{"simpleText":"([^"]+)"/) ||
    raw.match(/"commentCount":\{[^}]*?"content":"([^"]+)"/) ||
    raw.match(/"contextualInfo":\{"runs":\[\{"text":"([\d,.KM]+)"\}/);
  const comments = commentMatch ? parseCount(commentMatch[1]) : null;

  let publishedText = firstMatch(next, /^((?:\d+|a|an)\s+(?:second|minute|hour|day|week|month|year)s?\s+ago)$/i)?.[1] || '';
  let publishedAt = parseRelativeDate(publishedText);
  let absoluteText = '';
  walk(next || {}, (node) => {
    if (node.dateText?.simpleText && !absoluteText) absoluteText = node.dateText.simpleText;
    if (node.publishDate?.simpleText && !absoluteText) absoluteText = node.publishDate.simpleText;
  });
  if (!publishedAt && absoluteText) publishedAt = parseAbsoluteDate(absoluteText);
  if (!publishedText && absoluteText) publishedText = absoluteText;
  // player.microformat carries an exact ISO publish date — use it when the
  // watch-next payload gave us nothing parseable.
  const microDate = player.microformat?.playerMicroformatRenderer?.publishDate;
  if (!publishedAt && microDate) publishedAt = new Date(microDate);
  if (!publishedText && microDate) publishedText = new Date(microDate).toISOString().slice(0, 10);

  const durationSeconds = Number(details.lengthSeconds) || null;
  const video = {
    id,
    url: `https://www.youtube.com/watch?v=${id}`,
    title: details.title || '',
    channel: {
      id: details.channelId || '',
      name: details.author || '',
    },
    views: parseCount(details.viewCount),
    likes,
    comments,
    publishedAt: publishedAt ? publishedAt.toISOString() : null,
    publishedText,
    absoluteDateText: absoluteText,
    durationSeconds,
    isShort: Boolean(durationSeconds && durationSeconds <= 61),
    isLive: Boolean(details.isLiveContent),
    tags: details.keywords || [],
    description: details.shortDescription || '',
    thumbnail:
      bestThumb(details.thumbnail?.thumbnails) || `https://i.ytimg.com/vi/${id}/maxresdefault.jpg`,
    category: player.microformat?.playerMicroformatRenderer?.category || '',
    viewCountExact: details.viewCount || '',
  };

  cacheSet(key, video, 600);
  return video;
}

/**
 * Cheap single-request video read (player only). Used by the extension for
 * hover badges, where a full analysis would mean two more round trips.
 */
export async function getVideoLite(input, { region, language, refresh = false } = {}) {
  const id = extractVideoId(input);
  if (!id) throw new YouTubeError('That does not look like a YouTube video URL or ID', 400);
  const key = `lite:${id}`;
  if (refresh) cacheDrop(key, `player:${id}:${region || ''}`);
  const cached = cacheGet(key);
  if (cached) return cached;

  const player = await dedupe(`player:${id}:${region || ''}`, () =>
    innertube('player', { videoId: id, contentCheckOk: true, racyCheckOk: true }, { region, language }),
  );
  if (!player?.videoDetails) throw new YouTubeError('Video not found or unavailable', 404);
  const d = player.videoDetails;
  const publishDate = player.microformat?.playerMicroformatRenderer?.publishDate || null;
  const views = parseCount(d.viewCount);
  const ageHours = publishDate ? Math.max(0.2, (Date.now() - Date.parse(publishDate)) / 3_600_000) : null;
  const durationSeconds = Number(d.lengthSeconds) || null;

  const lite = {
    id,
    title: d.title || '',
    views,
    publishedAt: publishDate,
    ageHours: ageHours == null ? null : Math.round(ageHours * 10) / 10,
    vph: ageHours ? Math.round((views / ageHours) * 10) / 10 : null,
    channelId: d.channelId || '',
    channelName: d.author || '',
    durationSeconds,
    isShort: Boolean(durationSeconds && durationSeconds <= 61),
    thumbnail: bestThumb(d.thumbnail?.thumbnails) || `https://i.ytimg.com/vi/${id}/mqdefault.jpg`,
  };
  cacheSet(key, lite, 600);
  return lite;
}

/* ------------------------------------------------------------------ */
/* discovery                                                           */
/* ------------------------------------------------------------------ */

export async function autocomplete(query, { region, language } = {}) {
  const q = String(query || '').trim();
  if (!q) return [];
  const key = `ac:${q}:${region || ''}`;
  const cached = cacheGet(key);
  if (cached) return cached;

  const url = new URL('https://suggestqueries.google.com/complete/search');
  url.searchParams.set('client', 'firefox');
  url.searchParams.set('ds', 'yt');
  url.searchParams.set('hl', language || 'en');
  url.searchParams.set('gl', region || 'US');
  url.searchParams.set('q', q);

  try {
    const res = await limiter.run(() => fetch(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(12000) }));
    if (!res.ok) return [];
    const body = await res.text();
    const parsed = JSON.parse(body);
    const list = Array.isArray(parsed?.[1]) ? parsed[1].map(String) : [];
    const unique = [...new Set(list.map((s) => s.trim()).filter(Boolean))];
    cacheSet(key, unique, 3600);
    return unique;
  } catch {
    return [];
  }
}

/**
 * "Trending" in videoQ = top-performing uploads in a window, optionally for a
 * topic. YouTube's own FEtrending feed rejects anonymous web clients, and this
 * filtered search is the same signal creators care about anyway.
 */
export async function trending({ topic = '', upload = 'week', region, language, limit = 24 } = {}) {
  const query = String(topic || '').trim();
  if (!query) {
    // No topic: pull top performing uploads for a handful of broad verticals.
    const seeds = ['', 'vlog', 'tech', 'gaming', 'music', 'fitness', 'cooking', 'finance', 'news'];
    const pick = seeds[Math.floor(Date.now() / 3_600_000) % seeds.length] || 'trending';
    return searchVideos(pick === '' ? 'trending' : pick, { sort: 'views', upload, region, language, limit });
  }
  return searchVideos(query, { sort: 'views', upload, region, language, limit });
}

export function clearCache() {
  cache.clear();
  inflight.clear();
  try { fs.unlinkSync(CACHE_FILE); } catch { /* nothing persisted yet */ }
}

/** Cache and upstream health, surfaced by GET /api/diag. */
export function cacheStats() {
  const now = Date.now();
  let fresh = 0;
  for (const entry of cache.values()) if (entry.expires > now) fresh++;
  const total = stats.hits + stats.misses;
  return {
    entries: cache.size,
    fresh,
    ...stats,
    hitRate: total ? Math.round((stats.hits / total) * 100) : null,
    inflight: inflight.size,
    persistedTo: 'data/cache.json',
  };
}

/* ------------------------------------------------------------------ */
/* comments + captions                                                 */
/* ------------------------------------------------------------------ */

/** The continuation token that opens the comment section of a watch page. */
function commentSectionToken(root) {
  let token = '';
  walk(root, (node) => {
    if (token || node.sectionIdentifier !== 'comment-item-section') return;
    walk(node, (inner) => {
      if (!token && inner.continuationCommand?.token) token = inner.continuationCommand.token;
    });
  });
  return token;
}

/**
 * The token for the *next page of top-level comments*. Reply threads carry their
 * own tokens, and taking one of those would return somebody's replies dressed up
 * as comments — hence the trigger check.
 */
function nextPageToken(root) {
  let token = '';
  walk(root, (node) => {
    if (token) return;
    const item = node.continuationItemRenderer;
    if (item?.trigger === 'CONTINUATION_TRIGGER_ON_ITEM_SHOWN') {
      token = item.continuationEndpoint?.continuationCommand?.token || '';
    }
  });
  return token;
}

const numeric = (value) => (typeof value === 'number' ? value : parseCount(String(value ?? '')) ?? 0);

function collectComments(root, into) {
  walk(root, (node) => {
    const payload = node.commentEntityPayload;
    const props = payload?.properties;
    const body = props?.content?.content;
    if (!body) return;
    const id = props.commentId || `${payload?.author?.displayName || ''}:${String(body).slice(0, 40)}`;
    if (into.has(id)) return;
    into.set(id, {
      id,
      text: String(body).trim(),
      author: payload?.author?.displayName || '',
      likes: numeric(props.toolbar?.likeCountNotliked ?? props.toolbar?.likeCountLiked),
      replies: numeric(props.toolbar?.replyCount),
      publishedText: props.publishedTime || '',
    });
  });
}

/**
 * Public comments for one video, through the same `next` endpoint the watch page
 * uses: the first response carries a token for the comment section, and paging
 * means posting that token back. Three pages is plenty for mining — the point is
 * the pattern in what people say, not a full archive.
 */
export async function getComments(input, { limit = 20, region, language, refresh = false } = {}) {
  const id = extractVideoId(input);
  if (!id) throw new YouTubeError('That does not look like a YouTube video URL or ID', 400);
  const key = `comments:${id}:${limit}`;
  if (refresh) cacheDrop(key);
  const cached = cacheGet(key);
  if (cached) return cached;

  const first = await dedupe(`next:${id}:${region || ''}`, () =>
    innertube('next', { videoId: id }, { region, language }),
  );
  let token = commentSectionToken(first);
  const found = new Map();
  let pages = 0;
  while (token && found.size < limit && pages < 3) {
    const data = await innertube('next', { continuation: token }, { region, language });
    pages += 1;
    collectComments(data, found);
    token = nextPageToken(data);
  }

  const comments = [...found.values()].slice(0, limit);
  cacheSet(key, comments, 900);
  return comments;
}

/**
 * Caption track for one video. `player` already lists the tracks; asking for one
 * with `fmt=json3` returns clean timed segments instead of timed XML, so this
 * needs no parser dependency.
 */
export async function getTranscript(input, { language, region } = {}) {
  const id = extractVideoId(input);
  if (!id) throw new YouTubeError('That does not look like a YouTube video URL or ID', 400);
  const key = `transcript:${id}:${language || ''}`;
  const cached = cacheGet(key);
  if (cached) return cached;

  const player = await dedupe(`player:${id}:${region || ''}`, () =>
    innertube('player', { videoId: id, contentCheckOk: true, racyCheckOk: true }, { region, language }),
  );
  const tracks = player?.captions?.playerCaptionsTracklistRenderer?.captionTracks || [];
  const listed = tracks.map((track) => ({
    languageCode: track.languageCode || '',
    name: text(track.name) || track.languageCode || '',
    auto: track.kind === 'asr',
  }));

  if (!tracks.length) {
    const empty = {
      id,
      language: null,
      auto: false,
      tracks: [],
      lines: [],
      note: 'This video has no caption track, so there is no transcript to read. YouTube only exposes text the uploader added or its own speech recognition produced.',
    };
    cacheSet(key, empty, 600);
    return empty;
  }

  const track =
    tracks.find((item) => language && item.languageCode === language) ||
    tracks.find((item) => item.kind !== 'asr') ||
    tracks[0];
  const url = new URL(track.baseUrl);
  url.searchParams.set('fmt', 'json3');
  const res = await limiter.run(() =>
    fetch(url.toString(), {
      headers: { 'User-Agent': UA, 'Accept-Language': `${language || 'en'}-${region || 'US'},en;q=0.9` },
      signal: AbortSignal.timeout(20000),
    }),
  );
  if (!res.ok) throw new YouTubeError(`YouTube would not serve that caption track (${res.status})`, 502);

  let events = [];
  try {
    events = JSON.parse(await res.text()).events || [];
  } catch {
    /* a malformed payload means no lines, not a crash */
  }
  const lines = events
    .filter((event) => Array.isArray(event.segs))
    .map((event) => ({
      at: Math.round((event.tStartMs || 0) / 1000),
      text: event.segs.map((seg) => seg.utf8 || '').join('').replace(/\s+/g, ' ').trim(),
    }))
    .filter((line) => line.text);

  const payload = {
    id,
    language: track.languageCode || '',
    auto: track.kind === 'asr',
    tracks: listed,
    lines,
    note:
      track.kind === 'asr'
        ? 'This is YouTube’s automatic transcript, so it contains recognition errors — read a line before you reuse it.'
        : '',
  };
  cacheSet(key, payload, 1800);
  return payload;
}
