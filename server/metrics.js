/**
 * videoQ scoring engine.
 *
 * These are videoQ's own, documented heuristics. They are not vidIQ's
 * proprietary numbers and should be read as comparative signals: use them to
 * rank opportunities and spot outliers, not as absolute truth.
 */
import { parseCount } from './yt.js';

export const clamp = (n, min = 0, max = 100) => Math.min(max, Math.max(min, n));
export const round = (n, digits = 0) => {
  if (n == null || Number.isNaN(n)) return null;
  const f = 10 ** digits;
  return Math.round(n * f) / f;
};

export function median(values) {
  const list = values.filter((v) => typeof v === 'number' && Number.isFinite(v) && v > 0).sort((a, b) => a - b);
  if (!list.length) return null;
  const mid = Math.floor(list.length / 2);
  return list.length % 2 ? list[mid] : (list[mid - 1] + list[mid]) / 2;
}

export function mean(values) {
  const list = values.filter((v) => typeof v === 'number' && Number.isFinite(v));
  if (!list.length) return null;
  return list.reduce((a, b) => a + b, 0) / list.length;
}

/** Human-friendly number: 1.2M, 45.3K, 912 */
export function formatCount(n) {
  if (n == null || Number.isNaN(n)) return '—';
  if (n >= 1e9) return `${round(n / 1e9, 1)}B`;
  if (n >= 1e6) return `${round(n / 1e6, 1)}M`;
  if (n >= 1e3) return `${round(n / 1e3, 1)}K`;
  return String(Math.round(n));
}

const POWER_WORDS = [
  'secret', 'ultimate', 'proven', 'insane', 'shocking', 'brutally', 'honest', 'nobody',
  'everyone', 'mistake', 'stop', 'never', 'fastest', 'easiest', 'free', 'best', 'worst',
  'truth', 'actually', 'finally', 'instantly', 'guaranteed', 'real', 'why', 'how',
];

const STOP_WORDS = new Set(
  ('a an the and or but if then than that this these those is are was were be been being do does did doing ' +
    'have has had having i you he she it we they me him her us them my your his its our their of in on at to for ' +
    'with from by as about into over after before under above so very just really can could should would will ' +
    'not no yes all any some more most much many few how what when where who which why')
    .split(/\s+/),
);

export function keywordsFromText(text, limit = 12) {
  const counts = new Map();
  for (const raw of String(text || '').toLowerCase().split(/[^a-z0-9'\u00c0-\u024f]+/)) {
    const word = raw.trim();
    if (!word || word.length < 3 || STOP_WORDS.has(word) || /^\d+$/.test(word)) continue;
    counts.set(word, (counts.get(word) || 0) + 1);
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, limit)
    .map(([word, count]) => ({ word, count }));
}

/* ------------------------------------------------------------------ */
/* videos                                                             */
/* ------------------------------------------------------------------ */

export function videoMetrics(video, siblings = []) {
  const views = video.views ?? 0;
  const ageHours = video.publishedAt
    ? Math.max(0.2, (Date.now() - Date.parse(video.publishedAt)) / 3_600_000)
    : null;
  const vph = ageHours ? views / ageHours : null;
  const engagementRate = views ? (((video.likes || 0) + (video.comments || 0)) / views) * 100 : null;
  const likeRate = views && video.likes != null ? (video.likes / views) * 100 : null;
  const siblingViews = siblings
    .filter((v) => v.id !== video.id)
    .map((v) => v.views ?? 0)
    .filter((v) => v > 0);
  const baseline = median(siblingViews);
  const outlier = baseline ? views / baseline : null;
  const title = analyzeTitle(video.title, '');
  const tags = analyzeTags(video.tags, '');
  const description = analyzeDescription(video.description, '');

  return {
    views,
    viewsText: formatCount(views),
    // Views/hour on a years-old upload is a lifetime average, not current
    // velocity — the UI labels it so nobody reads it as "right now".
    vphIsLifetime: ageHours != null && ageHours > 24 * 180,
    vph: round(vph, 1),
    vphText: vph == null ? '—' : `${formatCount(vph)}/hr`,
    ageHours: round(ageHours, 1),
    engagementRate: round(engagementRate, 2),
    likeRate: round(likeRate, 2),
    commentsPerThousand: views ? round(((video.comments || 0) / views) * 1000, 2) : null,
    baselineViews: baseline,
    outlier: round(outlier, 2),
    outlierLabel: outlierLabel(outlier),
    title,
    tags,
    description,
  };
}

export function outlierLabel(multiplier) {
  if (multiplier == null) return 'No baseline';
  if (multiplier >= 10) return '10x outlier';
  if (multiplier >= 5) return '5x outlier';
  if (multiplier >= 3) return '3x outlier';
  if (multiplier >= 2) return '2x outlier';
  if (multiplier >= 1) return 'Around baseline';
  return 'Below baseline';
}

/* ------------------------------------------------------------------ */
/* title / description / tags                                         */
/* ------------------------------------------------------------------ */

export function analyzeTitle(title, keyword) {
  const value = String(title || '');
  const lower = value.toLowerCase();
  const words = value.split(/\s+/).filter(Boolean);
  const kw = String(keyword || '').toLowerCase().trim();
  // The keyword is derived from the title with punctuation stripped, so the
  // containment test has to ignore punctuation too — otherwise a title like
  // "Quran Memorization • Al Baqarah" reports its own words as missing.
  const squash = (s) => String(s || '').toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim();
  const searchTitle = squash(value);
  const searchKw = squash(keyword);
  const issues = [];
  const wins = [];

  if (value.length === 0) {
    return { length: 0, score: 0, issues: ['Add a title'], wins: [], keywordInTitle: false, hasNumber: false, powerWords: [] };
  }
  if (value.length < 25) issues.push('Title is short — aim for 40–70 characters so it reads well in browse.');
  else if (value.length > 75) issues.push('Title is long — it will be clipped on mobile and search.');
  if (value.length >= 40 && value.length <= 70) wins.push('Length is in the sweet spot (40–70 characters).');

  if (kw) {
    if (!searchKw || !searchTitle.includes(searchKw)) issues.push(`Exact keyword "${keyword}" is missing from the title.`);
    else {
      wins.push('Exact keyword is in the title.');
      if (searchTitle.indexOf(searchKw) < 20) wins.push('Keyword is front-loaded.');
      else issues.push('Move the keyword closer to the start of the title.');
    }
  }

  const hasNumber = /\d/.test(value);
  if (hasNumber) wins.push('Contains a number, which tends to lift click-through.');
  else issues.push('Try a number (e.g. "7 ways", "2027") for a CTR bump.');

  const powerWords = POWER_WORDS.filter((w) => new RegExp(`\\b${w}\\b`, 'i').test(value));
  if (powerWords.length) wins.push(`Uses power word(s): ${powerWords.slice(0, 4).join(', ')}.`);

  if (/\b(20\d{2})\b/.test(value)) wins.push('Includes a year — good for freshness signals.');
  if (value.includes('|') || value.includes(':')) wins.push('Uses a separator, easy to scan.');
  if (words.length > 16) issues.push('Very long word count — trim filler words.');
  if (/[A-Z]{5,}/.test(value) && !/[A-Z]{5,}/.test(value.replace(/[^A-Z]/g, ''))) {
    /* no-op guard */
  }
  if ((value.match(/\b[A-Z]{4,}\b/g) || []).length > 2) issues.push('Several ALL-CAPS words can read as shouting.');

  let score = 100;
  score -= Math.min(25, issues.length * 8);
  if (kw && searchKw && searchTitle.includes(searchKw)) score += 5;
  if (hasNumber) score += 3;
  if (powerWords.length) score += 4;
  score = clamp(score, 0, 100);

  return {
    length: value.length,
    wordCount: words.length,
    score,
    issues,
    wins,
    keywordInTitle: kw ? Boolean(searchKw && searchTitle.includes(searchKw)) : null,
    keywordPosition: kw && searchKw && searchTitle.includes(searchKw) ? searchTitle.indexOf(searchKw) : null,
    hasNumber,
    powerWords,
  };
}

export function analyzeDescription(description, keyword) {
  const value = String(description || '');
  const lower = value.toLowerCase();
  const kw = String(keyword || '').toLowerCase().trim();
  // Unicode-aware: \w is ASCII-only, so “#قرآن” or “#तिलावत” used to be read as
  // “no hashtags” while the description clearly had them.
  const hashtags = value.match(/#[\p{L}\p{N}_]+/gu) || [];
  // Accept links without a protocol too (youtube.com/…, www.…, youtu.be/…).
  const links = value.match(/(?:https?:\/\/|www\.)[^\s]+|\b[\w-]+\.(?:com|net|org|io|co|tv|me|ly|be|app|link)\b\S*/gi) || [];
  const timestamps = value.match(/\b\d{1,2}:\d{2}\b/g) || [];
  const first150 = value.slice(0, 150);
  const issues = [];
  const wins = [];
  // Same normalisation as the title check: punctuation between words must not
  // make a present keyword look absent.
  const squash = (s) => String(s || '').toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim();
  const flatDesc = squash(value);
  const flatKw = squash(keyword);
  const kwCount = flatKw && flatDesc.includes(flatKw) ? flatDesc.split(flatKw).length - 1 : 0;

  if (value.length < 200) issues.push('Description is under 200 characters — add context for search.');
  else wins.push(`Description has ${value.length} characters of context.`);
  if (!timestamps.length && /\d{1,2}:\d{2}/.test(value) === false) {
    issues.push('No chapters — timestamps make the video easier to navigate and can surface in search.');
  } else wins.push('Has chapters/timestamps.');
  if (!hashtags.length) issues.push('No hashtags — add 2–3 relevant ones.');
  else wins.push(`Uses ${hashtags.length} hashtag(s).`);
  if (!links.length) issues.push('No links — add a CTA link (site, playlist, newsletter).');
  if (kw) {
    if (!kwCount) issues.push(`Keyword "${keyword}" does not appear in the description.`);
    else if (kwCount < 2) issues.push('Mention the keyword 2–3 times naturally (including the first 150 characters).');
    else wins.push(`Keyword appears ${kwCount}\u00d7 in the description.`);
    if (flatKw && squash(first150).includes(flatKw)) wins.push('Keyword is in the first 150 characters.');
  }

  const score = clamp(
    100 -
      (value.length < 200 ? 25 : 0) -
      (!timestamps.length ? 15 : 0) -
      (!hashtags.length ? 10 : 0) -
      (!links.length ? 10 : 0) -
      (kw && !kwCount ? 20 : 0),
    0,
    100,
  );

  return {
    length: value.length,
    score,
    issues,
    wins,
    hashtags,
    links: links.slice(0, 5),
    chapterCount: timestamps.length,
    topKeywords: keywordsFromText(value, 10),
  };
}

export function analyzeTags(tags, keyword) {
  const list = Array.isArray(tags) ? tags.filter(Boolean) : [];
  const kw = String(keyword || '').toLowerCase().trim();
  const issues = [];
  const wins = [];
  const totalChars = list.join(',').length;

  if (!list.length) issues.push('No tags — add 8–15 descriptive tags.');
  else if (list.length < 6) issues.push('Fewer than 6 tags — broaden the set.');
  else wins.push(`${list.length} tags set.`);
  if (totalChars > 480) issues.push('Tags are close to the 500-character limit.');
  if (kw && list.some((t) => t.toLowerCase() === kw)) wins.push('Exact keyword is used as a tag.');
  else if (kw) issues.push(`Add the exact keyword "${keyword}" as the first tag.`);
  const duplicates = list.filter((t, i) => list.findIndex((x) => x.toLowerCase() === t.toLowerCase()) !== i);
  if (duplicates.length) issues.push(`Duplicate tags: ${duplicates.slice(0, 3).join(', ')}.`);

  return {
    count: list.length,
    totalChars,
    score: clamp(100 - issues.length * 22, 0, 100),
    issues,
    wins,
    duplicates,
    list: list.slice(0, 40),
  };
}

/* ------------------------------------------------------------------ */
/* keywords                                                           */
/* ------------------------------------------------------------------ */

function logScore(value, floor, ceiling, weight) {
  if (!value || value <= 0) return 0;
  const l = Math.log10(value + 1);
  const f = Math.log10(floor);
  const c = Math.log10(ceiling);
  return clamp(((l - f) / (c - f)) * weight, 0, weight);
}

/** Rough demand proxy derived from autocomplete breadth/rank. No search call. */
export function quickVolume(keyword, suggestions = []) {
  const kw = String(keyword || '').toLowerCase().trim();
  if (!kw) return 0;
  const words = kw.split(/\s+/).filter(Boolean);
  const containing = suggestions.filter((s) => words.every((w) => String(s).toLowerCase().includes(w)));
  const exactIndex = suggestions.findIndex((s) => String(s).toLowerCase().trim() === kw);
  let score = 0;
  score += Math.min(20, containing.length * 2);
  if (exactIndex >= 0) score += Math.max(0, 20 - exactIndex * 3);
  score += words.length <= 2 ? 20 : words.length === 3 ? 14 : words.length === 4 ? 8 : 3;
  if (/how to|tutorial|guide|for beginners|step by step/.test(kw)) score += 10;
  if (/best|review|\bvs\b|top \d|cheap|free/.test(kw)) score += 8;
  score += suggestions.length ? 10 : 0;
  return clamp((score / 90) * 100);
}

/**
 * Scores one keyword.
 * @param {object} args
 * @param {string} args.keyword
 * @param {string[]} args.suggestions autocomplete results for the keyword
 * @param {object[]} args.results     top search results (videos)
 * @param {Map<string, number>} args.channelSubs subscribers per result channel
 */
export function scoreKeyword({ keyword, suggestions = [], results = [], channelSubs = new Map() }) {
  const kw = String(keyword || '').toLowerCase().trim();
  const top = results.slice(0, 10);
  const volume = round(quickVolume(kw, suggestions));

  const subsArrays = top.map((r) => channelSubs.get(r.channel?.id) ?? parseCount(r.channel?.subscribersText)).filter((n) => n > 0);
  const medianSubs = median(subsArrays);
  const medianViews = median(top.map((r) => r.views));
  const fresh = top.filter((r) => {
    if (!r.publishedAt) return false;
    return Date.now() - Date.parse(r.publishedAt) < 30 * 86_400_000;
  }).length;
  const freshShare = top.length ? fresh / top.length : 0;
  const bigShare = top.length
    ? top.filter((r) => (channelSubs.get(r.channel?.id) ?? 0) >= 1_000_000).length / top.length
    : 0;

  const subsPressure = logScore(medianSubs, 1_000, 20_000_000, 40);
  const viewPressure = logScore(medianViews, 1_000, 100_000_000, 30);
  const freshPressure = freshShare * 10;
  const bigPressure = bigShare * 20;
  const difficulty = round(clamp(subsPressure + viewPressure + freshPressure + bigPressure));
  const opportunity = round(clamp(volume * (1 - difficulty / 100) * 1.35));

  const related = suggestions
    .filter((s) => String(s).toLowerCase().trim() !== kw)
    .slice(0, 24)
    .map((s) => ({ keyword: s, volume: round(quickVolume(s, suggestions)) }));

  const grade =
    opportunity >= 70 ? 'Excellent' :
    opportunity >= 55 ? 'Good' :
    opportunity >= 40 ? 'Fair' :
    opportunity >= 25 ? 'Tough' : 'Avoid';

  return {
    keyword,
    volume,
    difficulty,
    opportunity,
    grade,
    medianViews,
    medianSubs,
    freshShare: round(freshShare * 100),
    signals: {
      volume: [
        { label: 'Autocomplete matches', value: String(suggestions.filter((s) => String(s).toLowerCase().includes(kw)).length) },
        { label: 'Exact suggestion rank', value: (() => { const i = suggestions.findIndex((s) => String(s).toLowerCase().trim() === kw); return i < 0 ? 'not listed' : `#${i + 1}`; })() },
        { label: 'Word count', value: String(kw.split(/\s+/).filter(Boolean).length) },
        { label: 'Intent', value: /how to|tutorial|guide/.test(kw) ? 'informational' : /best|review|\bvs\b/.test(kw) ? 'commercial' : 'general' },
      ],
      difficulty: [
        { label: 'Median channel subs (top 10)', value: formatCount(medianSubs) },
        { label: 'Median views (top 10)', value: formatCount(medianViews) },
        { label: 'Fresh uploads (<30 days)', value: `${round(freshShare * 100)}%` },
        { label: 'Mega channels (1M+) in results', value: `${round(bigShare * 100)}%` },
      ],
    },
    topResults: top.map((r) => ({
      id: r.id,
      title: r.title,
      thumbnail: r.thumbnail,
      channel: r.channel?.name,
      channelId: r.channel?.id,
      channelSubs: channelSubs.get(r.channel?.id) ?? null,
      views: r.views,
      viewsText: formatCount(r.views),
      publishedText: r.publishedText,
      publishedAt: r.publishedAt,
      durationText: r.durationText,
    })),
    related,
  };
}

/* ------------------------------------------------------------------ */
/* channel audit                                                      */
/* ------------------------------------------------------------------ */

const DAY = 86_400_000;

export function channelAudit(channel, videos = []) {
  const recent = videos.slice(0, 12);
  const withDates = recent.filter((v) => v.publishedAt).map((v) => ({ ...v, ts: Date.parse(v.publishedAt) }));
  const checks = [];

  // 1. Description depth + keyword coverage
  const descLen = String(channel.description || '').length;
  const descWords = keywordsFromText(channel.description, 8).length;
  checks.push({
    id: 'description',
    name: 'Channel description',
    weight: 15,
    earned: descLen >= 300 && descWords >= 5 ? 15 : descLen >= 120 ? 9 : descLen > 0 ? 4 : 0,
    status: descLen >= 300 ? 'pass' : descLen > 0 ? 'warn' : 'fail',
    detail: `${descLen} characters, ${descWords} notable keywords`,
    fix: descLen >= 300 ? null : 'Write 300+ characters explaining what you publish, who it is for, and your main keywords.',
  });

  // 2. Banner
  checks.push({
    id: 'banner',
    name: 'Channel art',
    weight: 5,
    earned: channel.banner ? 5 : 0,
    status: channel.banner ? 'pass' : 'fail',
    detail: channel.banner ? 'Banner detected' : 'No banner found',
    fix: channel.banner ? null : 'Upload a 2048×1152 banner with your value proposition.',
  });

  // 3. Upload cadence over the last 12 uploads
  const spanDays = withDates.length >= 2 ? (withDates[0].ts - withDates[withDates.length - 1].ts) / DAY : null;
  const perWeek = spanDays && spanDays > 0 ? ((withDates.length - 1) / spanDays) * 7 : null;
  checks.push({
    id: 'cadence',
    name: 'Upload cadence',
    weight: 20,
    earned: perWeek == null ? 5 : perWeek >= 2 ? 20 : perWeek >= 1 ? 16 : perWeek >= 0.5 ? 10 : 4,
    status: perWeek == null ? 'warn' : perWeek >= 1 ? 'pass' : 'warn',
    detail: perWeek == null ? 'Not enough dated uploads to measure' : `${round(perWeek, 2)} videos/week across the last ${withDates.length} uploads`,
    fix: perWeek != null && perWeek >= 1 ? null : 'Publish on a fixed schedule — one video per week beats sporadic bursts.',
  });

  // 4. Engagement
  const engagement = recent
    .filter((v) => v.views > 0)
    .map((v) => ((v.likes || 0) / v.views) * 100);
  const medEngagement = median(engagement);
  checks.push({
    id: 'engagement',
    name: 'Like rate',
    weight: 20,
    earned: medEngagement == null ? 5 : medEngagement >= 4 ? 20 : medEngagement >= 2 ? 15 : medEngagement >= 1 ? 9 : 4,
    status: medEngagement == null ? 'warn' : medEngagement >= 2 ? 'pass' : 'warn',
    detail: medEngagement == null ? 'No like data' : `${round(medEngagement, 2)}% median like rate`,
    fix: medEngagement != null && medEngagement >= 2 ? null : 'Ask for a like at the payoff moment, and cut intros that delay it.',
  });

  // 5. Title quality
  const titleScores = recent.map((v) => analyzeTitle(v.title, '').score);
  const medTitle = median(titleScores);
  checks.push({
    id: 'titles',
    name: 'Title craft',
    weight: 15,
    earned: medTitle == null ? 5 : Math.round((medTitle / 100) * 15),
    status: medTitle == null ? 'warn' : medTitle >= 75 ? 'pass' : 'warn',
    detail: medTitle == null ? 'No titles found' : `${round(medTitle)} / 100 median title score`,
    fix: medTitle != null && medTitle >= 75 ? null : 'Front-load keywords, keep 40–70 characters, and add one concrete number.',
  });

  // 6. View consistency (outliers are good, flatlines are not)
  const views = recent.map((v) => v.views).filter((n) => n > 0);
  const avgViews = mean(views);
  const sd = views.length > 1 ? Math.sqrt(mean(views.map((v) => (v - avgViews) ** 2))) : 0;
  const cv = avgViews ? sd / avgViews : null;
  checks.push({
    id: 'consistency',
    name: 'View consistency',
    weight: 15,
    earned: cv == null ? 5 : cv <= 0.8 ? 15 : cv <= 1.5 ? 10 : 5,
    status: cv == null ? 'warn' : cv <= 1.5 ? 'pass' : 'warn',
    detail: cv == null ? 'Not enough data' : `Median ${formatCount(median(views))} views, spread ${round(cv * 100)}%`,
    fix: cv != null && cv <= 1.5 ? null : 'Your views swing a lot — repeat formats that already outperform instead of restarting each time.',
  });

  // 7. Thumbnails present
  const missingThumbs = recent.filter((v) => !v.thumbnail).length;
  checks.push({
    id: 'thumbnails',
    name: 'Thumbnail coverage',
    weight: 10,
    earned: recent.length ? Math.round(((recent.length - missingThumbs) / recent.length) * 10) : 0,
    status: missingThumbs === 0 && recent.length ? 'pass' : 'warn',
    detail: `${recent.length - missingThumbs}/${recent.length} recent uploads have a thumbnail`,
    fix: missingThumbs ? 'Every upload needs a custom thumbnail with 3–4 words of large text.' : null,
  });

  const earned = checks.reduce((sum, c) => sum + c.earned, 0);
  const total = checks.reduce((sum, c) => sum + c.weight, 0);
  const score = Math.round((earned / total) * 100);
  const fixes = checks.filter((c) => c.fix).sort((a, b) => b.weight - a.weight);

  return {
    score,
    grade: score >= 85 ? 'A' : score >= 70 ? 'B' : score >= 55 ? 'C' : score >= 40 ? 'D' : 'F',
    checks,
    topFixes: fixes.slice(0, 4),
    videosPerWeek: perWeek == null ? null : round(perWeek, 2),
  };
}

/* ------------------------------------------------------------------ */
/* growth deltas                                                      */
/* ------------------------------------------------------------------ */

export function growthFromSnapshots(snapshots = []) {
  if (!snapshots.length) return { subscribersDelta: null, videosDelta: null, since: null, perDay: null };
  const first = snapshots[0];
  const last = snapshots[snapshots.length - 1];
  const days = Math.max((Date.parse(last.at) - Date.parse(first.at)) / DAY, 0);
  const subsDelta =
    first.subscribers != null && last.subscribers != null ? last.subscribers - first.subscribers : null;
  return {
    subscribersDelta: subsDelta,
    videosDelta: first.videos != null && last.videos != null ? last.videos - first.videos : null,
    since: first.at,
    days: round(days, 1),
    perDay: subsDelta != null && days > 0 ? round(subsDelta / days, 1) : null,
    snapshots: snapshots.length,
  };
}

/* ------------------------------------------------------------------ */
/* posting pattern                                                    */
/* ------------------------------------------------------------------ */

const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

export function postingPattern(videos = []) {
  const byDay = new Map();
  const byHour = new Map();
  for (const v of videos) {
    if (!v.publishedAt) continue;
    const d = new Date(v.publishedAt);
    byDay.set(d.getDay(), (byDay.get(d.getDay()) || 0) + 1);
    byHour.set(d.getHours(), (byHour.get(d.getHours()) || 0) + 1);
  }
  const days = DAY_NAMES.map((name, i) => ({ name, count: byDay.get(i) || 0 }));
  const hours = Array.from({ length: 24 }, (_, i) => ({ hour: i, count: byHour.get(i) || 0 }));
  const best = [...days].sort((a, b) => b.count - a.count)[0];
  return { days, hours, bestDay: best?.count ? best.name : null, datedVideos: [...byDay.values()].reduce((a, b) => a + b, 0) };
}

export function parseViewsText(value) {
  return parseCount(value);
}

/* ------------------------------------------------------------------ */
/* packaging score (studio upload flow + extension hover card)        */
/* ------------------------------------------------------------------ */

/**
 * Single 0–100 "optimize" score for a draft upload, weighted the way the
 * upload optimizer shows it: title 40%, description 35%, tags 25%.
 * Accepts tags as an array or a comma-separated string.
 */
export function packagingScore({ title = '', description = '', tags = [], keyword = '' } = {}) {
  const tagList = Array.isArray(tags)
    ? tags
    : String(tags || '').split(',').map((t) => t.trim()).filter(Boolean);
  const titleReport = analyzeTitle(title, keyword);
  const descriptionReport = analyzeDescription(description, keyword);
  const tagsReport = analyzeTags(tagList, keyword);

  const seo = round(clamp(
    titleReport.score * 0.4 + descriptionReport.score * 0.35 + tagsReport.score * 0.25,
  ));

  const suggestions = [
    ...titleReport.issues.map((text) => ({ area: 'Title', text })),
    ...descriptionReport.issues.map((text) => ({ area: 'Description', text })),
    ...tagsReport.issues.map((text) => ({ area: 'Tags', text })),
  ].slice(0, 8);

  const wins = [
    ...titleReport.wins.map((text) => ({ area: 'Title', text })),
    ...descriptionReport.wins.map((text) => ({ area: 'Description', text })),
    ...tagsReport.wins.map((text) => ({ area: 'Tags', text })),
  ].slice(0, 6);

  return {
    seo,
    grade: seo >= 85 ? 'A' : seo >= 70 ? 'B' : seo >= 55 ? 'C' : seo >= 40 ? 'D' : 'F',
    keyword,
    title: { score: titleReport.score, chars: titleReport.length, issues: titleReport.issues, wins: titleReport.wins },
    description: {
      score: descriptionReport.score,
      chars: descriptionReport.length,
      chapters: descriptionReport.chapterCount,
      hashtags: descriptionReport.hashtags.length,
      links: descriptionReport.links.length,
      issues: descriptionReport.issues,
      wins: descriptionReport.wins,
    },
    tags: { score: tagsReport.score, count: tagsReport.count, chars: tagsReport.totalChars, issues: tagsReport.issues, wins: tagsReport.wins },
    suggestions,
    wins,
  };
}

/**
 * Which weekdays actually earn the most views for a channel (median views of
 * uploads published that day). Powers "best time to publish" without needing
 * any private analytics.
 */
export function bestDayByPerformance(videos = []) {
  const buckets = new Map();
  for (const video of videos) {
    if (!video.publishedAt || !video.views) continue;
    const day = new Date(video.publishedAt).getDay();
    if (!buckets.has(day)) buckets.set(day, []);
    buckets.get(day).push(video.views);
  }
  const rows = DAY_NAMES.map((name, index) => {
    const views = buckets.get(index) || [];
    return {
      day: name,
      index,
      uploads: views.length,
      medianViews: median(views),
      medianViewsText: formatCount(median(views)),
    };
  });
  const ranked = rows
    .filter((row) => row.uploads > 0)
    .sort((a, b) => (b.medianViews || 0) - (a.medianViews || 0));
  return {
    days: rows,
    ranked,
    recommended: ranked[0] || null,
    sampleSize: [...buckets.values()].reduce((sum, list) => sum + list.length, 0),
  };
}

/* ------------------------------------------------------------------ */
/* discovery: outliers, breakouts, rising topics                      */
/* ------------------------------------------------------------------ */

/**
 * Outlier multiple for a video against its own channel's median views.
 *
 * Returns null rather than a number when there is no baseline. "12x vs. an
 * unknown" is how creators talk themselves into chasing a fluke.
 */
export function outlierMultiple(views, baselineViews) {
  if (!views || !baselineViews || baselineViews <= 0) return null;
  return round(views / baselineViews, 1);
}

/** Display badge for an outlier multiple, capped so viral flukes stay readable. */
export function outlierBadge(multiple) {
  if (multiple == null) return { label: 'no baseline', tone: 'neutral', value: null };
  if (multiple >= 99) return { label: '99x+', tone: 'hot', value: 99 };
  if (multiple >= 10) return { label: `${Math.round(multiple)}x`, tone: 'hot', value: multiple };
  if (multiple >= 3) return { label: `${round(multiple, 1)}x`, tone: 'good', value: multiple };
  if (multiple >= 1.5) return { label: `${round(multiple, 1)}x`, tone: 'warn', value: multiple };
  return { label: `${round(multiple, 1)}x`, tone: 'neutral', value: multiple };
}

/** Views earned per subscriber — the honest "is this channel punching above its size" test. */
export function viewsPerSubscriber(medianViews, subscribers) {
  if (!medianViews || !subscribers || subscribers <= 0) return null;
  return round(medianViews / subscribers, 2);
}

/**
 * Breakout score for a channel you do not own, from public numbers only.
 *
 * vidIQ surfaces these as "breakout channels": small audiences pulling far more
 * views than their subscriber count implies. That is measurable as views per
 * subscriber, weighted with how much of their output is recent and how often
 * they post — no private analytics involved.
 */
export function breakoutScore({ subscribers, medianViews, videosPerWeek = null, freshShare = 0 } = {}) {
  const ratio = viewsPerSubscriber(medianViews, subscribers);
  if (ratio == null) return null;
  const ratioScore = clamp(60 + 25 * Math.log10(ratio), 0, 100);
  const freshScore = clamp(freshShare * 100, 0, 100);
  const cadenceScore = videosPerWeek == null ? 35 : clamp(videosPerWeek * 33, 0, 100);
  const score = round(ratioScore * 0.55 + freshScore * 0.25 + cadenceScore * 0.2);
  return {
    score,
    ratio,
    ratioLabel: ratio >= 1 ? 'out-pulls its audience' : ratio >= 0.3 ? 'healthy' : 'smaller than its audience',
    grade: score >= 75 ? 'Breakout' : score >= 60 ? 'Rising' : score >= 45 ? 'Steady' : 'Quiet',
  };
}

/**
 * "Rising" for a topic, measured from what videoQ can actually see.
 *
 * vidIQ shows a search volume and a % change from its own proprietary index;
 * videoQ has no access to that and will not invent it. What it can measure is
 * whether fresh uploads are capturing the views: if the last few days of
 * uploads earn views faster per day than the older results, the topic is hot.
 */
export function risingSignal(results = [], { window = 7 } = {}) {
  const now = Date.now();
  const dated = results.filter((r) => r.publishedAt && r.views != null);
  if (!dated.length) {
    return { momentum: null, freshShare: null, freshViewShare: null, viewsPerDay: null, label: 'no data', sample: 0 };
  }
  const horizon = window * 86_400_000;
  const freshness = (r) => now - Date.parse(r.publishedAt) <= horizon;
  const vpd = (r) => {
    const days = Math.max((now - Date.parse(r.publishedAt)) / 86_400_000, 0.25);
    return (r.views || 0) / days;
  };

  const fresh = dated.filter(freshness);
  const older = dated.filter((r) => !freshness(r));
  // Two older results minimum: a single stale 3-view upload from 2019 would
  // otherwise divide the ratio into the thousands and read as "surging".
  const steady = fresh.length > 0 && older.length >= 2;

  const freshVpd = fresh.length ? median(fresh.map(vpd)) : null;
  const olderVpd = older.length ? median(older.map(vpd)) : null;
  const ratio = steady && olderVpd ? freshVpd / olderVpd : null;
  const momentum = ratio == null ? null : round(Math.min(ratio, 20), 2);

  const totalViews = dated.reduce((sum, r) => sum + (r.views || 0), 0);
  const freshViewShare = totalViews ? round((fresh.reduce((sum, r) => sum + (r.views || 0), 0) / totalViews) * 100) : null;

  const label =
    momentum == null ? 'not enough history' :
    momentum >= 3 ? 'surging' :
    momentum >= 1.5 ? 'rising' :
    momentum >= 0.8 ? 'steady' : 'cooling';

  const capped = ratio != null && ratio > 20;

  return {
    momentum,
    freshShare: round((fresh.length / dated.length) * 100),
    freshViewShare,
    viewsPerDay: freshVpd == null ? null : Math.round(freshVpd),
    label,
    capped,
    sample: dated.length,
    window,
  };
}

/* ------------------------------------------------------------------ */
/* playbook — which patterns already earn views on this channel        */
/* ------------------------------------------------------------------ */

/**
 * Descriptive, not predictive: this reads a channel's own public uploads and
 * asks which *packaging* choices sit above its median. It deliberately does not
 * claim a video will get N views — with 20–50 uploads and overlapping features
 * that would be a lie dressed as a forecast.
 */
const THEME_STOP = new Set(
  ('a an the and or but if then than that this these those is are was were be been being do does did doing have has had ' +
    'having i you he she it we they me him her us them my your his its our their of in on at to for with from by as about ' +
    'into over after before under above so very just really can could should would will not no yes all any some more most ' +
    'much many few how what when where who which why new vs ft feat official video videos part full best top').split(/\s+/),
);

function titleWords(title) {
  return String(title || '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .split(/\s+/)
    // Two-letter tokens matter in this niche: "AI", "3D", "VR", "4K" are the
    // topic, and dropping them left "AI tools" titles with no theme at all.
    .filter((word) => word.length >= 2 && !THEME_STOP.has(word) && !/^\d+$/.test(word));
}

function minutesOf(seconds) {
  return seconds ? seconds / 60 : null;
}

export function playbook(videos = []) {
  const items = videos.filter((v) => v && typeof v.views === 'number' && v.views > 0);
  const overallMedian = median(items.map((v) => v.views));

  const empty = {
    sample: items.length,
    medianViews: overallMedian,
    medianViewsText: formatCount(overallMedian),
    traits: [],
    doMore: [],
    avoid: [],
    themes: [],
    weekday: [],
    best: null,
    shortsShare: null,
    note: 'Not enough public uploads on this channel to measure patterns yet.',
  };
  if (!items.length || !overallMedian) return empty;

  const traits = [];
  const add = (id, category, label, list) => {
    const set = list.filter((v) => v.views > 0);
    if (!set.length) return;
    const med = median(set.map((v) => v.views));
    if (!med) return;
    traits.push({
      id,
      category,
      label,
      count: set.length,
      medianViews: med,
      medianViewsText: formatCount(med),
      lift: round(med / overallMedian, 2),
      examples: [...set]
        .sort((a, b) => b.views - a.views)
        .slice(0, 2)
        .map((v) => ({ id: v.id, title: v.title, views: v.views, viewsText: formatCount(v.views) })),
    });
  };

  const isShort = (v) => Boolean(v.isShort || (v.durationSeconds && v.durationSeconds <= 60));
  const duration = (v) => minutesOf(v.durationSeconds);
  const hasNumbers = (v) => /\d/.test(String(v.title || ''));
  const isQuestion = (v) => /\?\s*$/.test(String(v.title || '')) || /^(how|why|what|can|should|is|are|does|did|when|where|who)\b/i.test(String(v.title || ''));
  const hasYear = (v) => /\b20\d{2}\b/.test(String(v.title || ''));
  const hasBrackets = (v) => /[\[(]/.test(String(v.title || ''));
  const hasCaps = (v) => /\b[A-Z]{4,}\b/.test(String(v.title || ''));

  add('short', 'Format', 'Shorts (≤60s)', items.filter((v) => isShort(v)));
  add('long', 'Format', 'Long-form', items.filter((v) => !isShort(v)));

  add('title-short', 'Title', 'Title under 40 characters', items.filter((v) => String(v.title || '').length < 40));
  add('title-mid', 'Title', 'Title 40–70 characters', items.filter((v) => {
    const len = String(v.title || '').length;
    return len >= 40 && len <= 70;
  }));
  add('title-long', 'Title', 'Title over 70 characters', items.filter((v) => String(v.title || '').length > 70));

  add('number', 'Title', 'Has a number', items.filter(hasNumbers));
  add('no-number', 'Title', 'No number', items.filter((v) => !hasNumbers(v)));
  add('question', 'Title', 'Question or “how/why” hook', items.filter(isQuestion));
  add('statement', 'Title', 'Statement title', items.filter((v) => !isQuestion(v)));
  add('year', 'Title', 'Includes a year', items.filter(hasYear));
  add('brackets', 'Title', 'Has [brackets] or (parentheses)', items.filter(hasBrackets));
  add('caps', 'Title', 'Has an ALL-CAPS word', items.filter(hasCaps));

  add('dur-short', 'Length', 'Under 1 minute', items.filter((v) => duration(v) != null && duration(v) < 1));
  add('dur-1-4', 'Length', '1–4 minutes', items.filter((v) => duration(v) >= 1 && duration(v) < 4));
  add('dur-4-10', 'Length', '4–10 minutes', items.filter((v) => duration(v) >= 4 && duration(v) < 10));
  add('dur-10-20', 'Length', '10–20 minutes', items.filter((v) => duration(v) >= 10 && duration(v) < 20));
  add('dur-20', 'Length', '20 minutes and up', items.filter((v) => duration(v) >= 20));

  // Topic themes: repeated word pairs in titles. A pair needs to appear in at
  // least three uploads before it is called a theme — two is a coincidence.
  const themeMap = new Map();
  for (const video of items) {
    const words = titleWords(video.title);
    const seen = new Set();
    for (let i = 0; i < words.length - 1; i += 1) {
      const key = `${words[i]} ${words[i + 1]}`;
      if (seen.has(key)) continue;
      seen.add(key);
      if (!themeMap.has(key)) themeMap.set(key, []);
      themeMap.get(key).push(video);
    }
  }
  const rankedThemes = [...themeMap.entries()]
    .filter(([, list]) => list.length >= 3)
    .map(([theme, list]) => {
      const med = median(list.map((v) => v.views));
      const top = [...list].sort((a, b) => b.views - a.views)[0];
      return {
        theme,
        words: theme.split(' '),
        count: list.length,
        medianViews: med,
        medianViewsText: formatCount(med),
        lift: med ? round(med / overallMedian, 2) : null,
        top: { id: top.id, title: top.title, views: top.views, viewsText: formatCount(top.views) },
      };
    })
    .sort((a, b) => (b.lift ?? 0) - (a.lift ?? 0));

  // Overlapping pairs prove the same thing: "saad al", "al ghamdi" and "baqarah
  // saad" all point at one upload. Two themes whose best example is the same
  // video are one insight, so keep only the stronger lift.
  const kept = [];
  for (const theme of rankedThemes) {
    if (!kept.some((k) => k.top.id === theme.top.id)) kept.push(theme);
  }
  const themes = kept.slice(0, 8).map(({ words, ...rest }) => rest);

  const weekday = bestDayByPerformance(items).days.filter((d) => d.uploads > 0);
  const best = [...items].sort((a, b) => b.views - a.views)[0];

  // Three uploads is the floor for naming a pattern: below that the "lift" is
  // one video's luck, and a creator who reorganises around it gets burned.
  const strong = traits.filter((t) => t.count >= 3 && t.lift != null);
  const doMore = strong.filter((t) => t.lift >= 1.25).sort((a, b) => b.lift - a.lift).slice(0, 5);
  const avoid = strong.filter((t) => t.lift <= 0.8).sort((a, b) => a.lift - b.lift).slice(0, 4);

  return {
    sample: items.length,
    medianViews: overallMedian,
    medianViewsText: formatCount(overallMedian),
    // True when every upload shares the same packaging (e.g. a series of 20-min
    // long-form videos in one title band): then only the subject can explain a
    // difference, and the UI should say so instead of showing an empty card.
    uniform: strong.every((t) => t.count >= items.length),
    traits: strong.sort((a, b) => (b.lift ?? 0) - (a.lift ?? 0)),
    doMore,
    avoid,
    themes,
    weekday,
    best: best
      ? {
          id: best.id,
          title: best.title,
          views: best.views,
          viewsText: formatCount(best.views),
          multiple: round(best.views / overallMedian, 2),
          publishedAt: best.publishedAt || null,
        }
      : null,
    shortsShare: round((items.filter(isShort).length / items.length) * 100),
    note: 'Measured from this channel\u2019s public uploads. Each pattern needs at least 3 uploads before it is listed; treat a small sample as a hint, not a rule.',
  };
}
