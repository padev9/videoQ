/**
 * Growth Radar.
 *
 * Three parts, deliberately separate:
 *
 *  1. `TACTICS` — platform features that still move views, each with an
 *     official source and the month it was checked. Written down here because
 *     YouTube renames and retires things: the Inspiration tab was deprecated in
 *     August 2026, Ask Studio replaced it. A tactic without a source is a rumour.
 *  2. `scanGaps()` — a deterministic comparison of that library against this
 *     channel's public numbers. No model involved: the same channel always
 *     produces the same gaps, so the advice is reviewable.
 *  3. The model — only turns the gaps into this week's plan, and only reads a
 *     page the user pasted. It never invents a number and never guesses a
 *     feature's availability; that is what the source links are for.
 */
import { callLLM, llmConfigured } from './ai.js';

const CHECKED = '2026-12';

export const TACTICS = [
  {
    id: 'ab-tests',
    title: 'Test up to 3 titles or thumbnails before the audience decides',
    area: 'Packaging',
    what: 'One long-form video can carry up to three titles, three thumbnails, or three title+thumbnail pairs. YouTube splits the audience, then shows the winner — the version with the highest watch time per impression — to everyone.',
    why: 'Packaging is the only lever that raises views on videos you have already uploaded. Judging on watch time per impression also punishes a click that nobody stays for.',
    effort: 'low',
    eligibility: 'Desktop Studio, advanced features enabled. Long-form and Live archives only — not Shorts, scheduled lives or Premieres.',
    source: { label: 'YouTube Help — A/B test titles & thumbnails', url: 'https://support.google.com/youtube/answer/16391400' },
    checked: CHECKED,
  },
  {
    id: 'dynamic-thumbnails',
    title: 'Upload three thumbnails and let YouTube pick per viewer',
    area: 'Packaging',
    what: 'Dynamic Thumbnails let a video keep three thumbnails at once, with YouTube choosing the one that fits each viewer instead of running a timed test.',
    why: 'It removes the waiting: the winner is selected continuously, so a good second thumbnail keeps earning after the test window would have closed.',
    effort: 'low',
    eligibility: 'Rolling out from December 2026 — availability is uneven, check the thumbnail picker on your next upload.',
    source: { label: '9to5Google — Dynamic Thumbnails rolling out (10 Dec 2026)', url: 'https://9to5google.com/2026/12/10/youtube-dynamic-thumbnails-rolling-out/' },
    checked: CHECKED,
  },
  {
    id: 'ask-studio',
    title: 'Get a second opinion from Ask Studio before publishing',
    area: 'Packaging',
    what: 'Ask Studio is the AI partner inside Studio: it reviews a draft title, structure, script and pacing, brainstorms ideas and generates channel-matched thumbnail options.',
    why: 'The cheapest fix for a video you have stared at for a week is a reader who has not. It also drafts thumbnail variants worth testing.',
    effort: 'low',
    eligibility: 'Most creators globally, desktop and the Studio mobile app. Not available to Official Artist channels, Made-for-Kids channels or creators under 18.',
    source: { label: 'YouTube Help — Ask Studio', url: 'https://support.google.com/youtube/answer/16291691' },
    checked: CHECKED,
  },
  {
    id: 'studio-research',
    title: 'Use Studio → Insights → Research to find outliers in your niche',
    area: 'Discovery',
    what: 'Research lists high-performing videos for a topic, including what your own viewers watched on other channels, with filters built for creators.',
    why: '“What my existing audience already watches elsewhere” is a topic you can win with the subscribers you have, instead of recruiting strangers.',
    effort: 'low',
    eligibility: 'Desktop YouTube Studio, eligible creators (rolled out November 2026).',
    source: { label: 'YouTube Help — Research content & find trends', url: 'https://support.google.com/youtube/answer/17232321' },
    checked: CHECKED,
  },
  {
    id: 'shorts-series',
    title: 'Turn Shorts into a series instead of loose clips',
    area: 'Format',
    what: 'Shorts series group clips into seasons and episodes. Viewers get a “watch series” button and sequential playback across mobile, desktop and TV, and Shorts can carry custom thumbnails.',
    why: 'A series gives every new episode a reason to pull viewers back through the older ones, which is how Shorts build a habit rather than a spike.',
    effort: 'medium',
    eligibility: 'Rolled out globally from September 2026. Custom Shorts thumbnails on desktop Studio; phone support is still spreading.',
    source: { label: 'YouTube Help — Create a Shorts series', url: 'https://support.google.com/youtube/answer/16590581' },
    checked: CHECKED,
  },
  {
    id: 'hype',
    title: 'Get hyped in the first seven days',
    area: 'Discovery',
    what: 'Viewers spend three free hypes a week on new uploads from creators between 500 and 500,000 subscribers. Hyped videos collect points on a country leaderboard during their first 7 days.',
    why: 'The points bonus scales with how small the channel is, so a young channel gets the largest boost per hype — but only inside that window.',
    effort: 'low',
    eligibility: 'YouTube Partner Program, 500–500,000 subscribers, eligible countries. Paid hype with Jewels reached the US, Canada, Germany, Ireland, Italy, Poland, Spain, Turkey and the UK on 6 Nov 2026.',
    source: { label: 'YouTube Help — Hype a video', url: 'https://support.google.com/youtube/answer/15333273' },
    checked: CHECKED,
  },
  {
    id: 'playlists',
    title: 'Make the series a playlist, not a folder of videos',
    area: 'Format',
    what: 'A playlist groups uploads so the next episode autoplays and the whole set is reachable from a single link, on the watch page and in search.',
    why: 'Session watch time compounds: one viewer who stays for three episodes is three views and three chances to subscribe, at no extra production cost.',
    effort: 'low',
    eligibility: 'Any channel. Public playlist limits rise with verification tier.',
    source: { label: 'YouTube Help — Create & manage playlists', url: 'https://support.google.com/youtube/answer/57792' },
    checked: CHECKED,
  },
  {
    id: 'auto-dubbing',
    title: 'Check whether auto-dubbing can carry your upload to other languages',
    area: 'Reach',
    what: 'YouTube keeps expanding auto-dubbing so a single upload can carry several language tracks instead of needing a second edit.',
    why: 'A lesson recorded in Arabic can reach viewers who do not read Arabic without you recording it twice.',
    effort: 'low',
    eligibility: 'Rollout varies by channel and region — open the video in Studio → Languages and see what is offered.',
    source: { label: 'YouTube Blog — Made on YouTube 2026', url: 'https://blog.youtube/madeonyoutube' },
    checked: CHECKED,
  },
  {
    id: 'shorts-to-long',
    title: 'Put a Short in front of every long upload',
    area: 'Format',
    what: 'A Short published within a few days of a long video gives that video a second discovery surface inside the Shorts feed, which reaches people who never searched the topic.',
    why: 'For a channel without search presence, the feed is the only place new viewers meet the content at all. videoQ measures your own pairing in Insights → Shorts.',
    effort: 'medium',
    eligibility: 'Any channel. The pairing figure here is correlation inside your own uploads, not a platform guarantee.',
    source: { label: 'videoQ — Insights → Shorts (your own uploads)', url: '#/insights?tab=shorts' },
    checked: CHECKED,
  },
];

const byId = new Map(TACTICS.map((tactic) => [tactic.id, tactic]));
export const tacticById = (id) => byId.get(id) || null;

const SEVERITY = { high: 0, medium: 1, low: 2 };

/**
 * Compares the library against one channel's public numbers.
 *
 * Every rule states its evidence in the same shape, so the UI can show *why* a
 * gap exists instead of asserting it. Rules are skipped when the input is
 * missing rather than defaulting to zero — a channel with no parsed dates
 * should not be told it stopped uploading.
 */
export function scanGaps({ channel = {}, stats = {}, videos = [], audit = {}, latest = null, topVideo = null, hasStudio = false } = {}) {
  const gaps = [];
  const recent = Array.isArray(videos) ? videos.length : 0;
  const shorts = Number.isFinite(stats.shorts) ? stats.shorts : null;
  const perWeek = Number.isFinite(stats.uploadsPerWeek) ? stats.uploadsPerWeek : null;
  const medianViews = Number.isFinite(stats.medianViews) ? stats.medianViews : null;
  const subs = Number.isFinite(channel.subscribers) ? channel.subscribers : null;
  const uploads = Number.isFinite(channel.videosCount) ? channel.videosCount : null;
  const latestAge = Number.isFinite(latest?.ageDays) ? latest.ageDays : null;
  const outlier = Number.isFinite(topVideo?.outlier) ? topVideo.outlier : null;

  if (recent && shorts === 0) {
    gaps.push({
      id: 'no-shorts',
      severity: 'high',
      title: 'Nothing in the Shorts feed',
      evidence: `0 of the last ${recent} public uploads are Shorts.`,
      action: 'Cut one 30-second Short from the newest long upload every week and point it at the full video.',
      tactics: ['shorts-series', 'shorts-to-long'],
    });
  } else if (recent && shorts != null && shorts / recent < 0.3) {
    gaps.push({
      id: 'thin-shorts',
      severity: 'medium',
      title: 'Shorts are the exception, not the habit',
      evidence: `${shorts} of the last ${recent} public uploads are Shorts.`,
      action: 'Aim for one Short per long upload before adding any other format.',
      tactics: ['shorts-series', 'shorts-to-long'],
    });
  }

  if (perWeek != null && perWeek < 1) {
    gaps.push({
      id: 'cadence',
      severity: 'high',
      title: 'Less than one upload a week',
      evidence: `${perWeek}/week across the recent uploads.`,
      action: 'Fix one publishing day and hold it for four weeks before trying a second format.',
      tactics: ['shorts-series'],
    });
  } else if (latestAge != null && latestAge > 14) {
    gaps.push({
      id: 'long-gap',
      severity: 'medium',
      title: 'The channel has gone quiet',
      evidence: `Newest upload is ${Math.round(latestAge)} days old.`,
      action: 'Publish the next episode of whatever already worked, even if it is shorter than planned.',
      tactics: ['shorts-to-long', 'playlists'],
    });
  }

  if (medianViews != null && medianViews < 100) {
    gaps.push({
      id: 'reach',
      severity: 'high',
      title: 'Too few people see any upload',
      evidence: `Median ${medianViews} views on the last ${recent} uploads.`,
      action: 'Stop starting new topics: take the best-performing upload and make the obvious sequel, then point a Short at it.',
      tactics: ['shorts-to-long', 'studio-research', 'playlists'],
    });
  }

  if (Number.isFinite(audit.score) && audit.score < 70) {
    const firstFix = audit.topFixes?.[0]?.fix;
    gaps.push({
      id: 'audit',
      severity: audit.score < 45 ? 'high' : 'medium',
      title: 'Basics still missing from the channel',
      evidence: `Audit score ${audit.score}/100.`,
      action: firstFix || 'Fix the first failing check in Channel Audit, then rescore.',
      tactics: ['ask-studio', 'ab-tests'],
    });
  }

  if (subs != null && subs >= 500 && subs <= 500_000) {
    gaps.push({
      id: 'hype-window',
      severity: 'medium',
      title: 'Inside the Hype window',
      evidence: `${subs} subscribers — between 500 and 500,000.`,
      action: 'Ask for a hype in the pinned comment, description and a post during the first 7 days of the next upload.',
      tactics: ['hype'],
    });
  } else if (subs != null && subs < 500) {
    gaps.push({
      id: 'hype-gate',
      severity: 'low',
      title: 'Below the Hype threshold',
      evidence: `${subs} subscribers — Hype starts at 500.`,
      action: 'Treat Hype as a reward, not a plan: grow past 500 with Shorts first, then use the first-week window.',
      tactics: ['hype', 'shorts-series'],
    });
  }

  if (outlier != null && outlier >= 3) {
    gaps.push({
      id: 'one-hit',
      severity: 'medium',
      title: 'One upload carries the channel',
      evidence: `Best upload is ${Math.round(outlier)}× the channel median.`,
      action: 'Build the next three uploads as parts of that video, and put them in one playlist.',
      tactics: ['playlists', 'shorts-to-long'],
    });
  }

  if (!hasStudio) {
    gaps.push({
      id: 'no-studio',
      severity: 'medium',
      title: 'No private numbers imported',
      evidence: 'No Studio CSV in the workspace.',
      action: 'Export Analytics → Content as CSV and import it in Studio Import — without CTR and retention every packaging fix is a guess.',
      tactics: ['ab-tests'],
    });
  }

  if (uploads != null && uploads < 10) {
    gaps.push({
      id: 'small-library',
      severity: 'low',
      title: 'Too small to judge',
      evidence: `${uploads} public uploads.`,
      action: 'Reach ten uploads in one format before deciding any of them failed.',
      tactics: ['playlists'],
    });
  }

  return gaps.sort((a, b) => SEVERITY[a.severity] - SEVERITY[b.severity]).slice(0, 6);
}

/** One payload for the page: the gaps, and only the tactics that address them. */
export function report(overview = {}, { hasStudio = false } = {}) {
  const gaps = scanGaps({ ...overview, hasStudio });
  const ids = new Set(gaps.flatMap((gap) => gap.tactics));
  const tactics = ids.size ? TACTICS.filter((tactic) => ids.has(tactic.id)) : TACTICS;

  return {
    channel: {
      id: overview.channel?.id || null,
      title: overview.channel?.title || '',
      handle: overview.channel?.handle || '',
      avatar: overview.channel?.avatar || '',
      subscribersText: overview.channel?.subscribersText || '',
    },
    stats: {
      subscribers: overview.channel?.subscribers ?? null,
      medianViews: overview.stats?.medianViews ?? null,
      uploadsPerWeek: overview.stats?.uploadsPerWeek ?? null,
      shorts: overview.stats?.shorts ?? null,
      recent: Array.isArray(overview.videos) ? overview.videos.length : 0,
    },
    gaps,
    tactics,
    checked: CHECKED,
  };
}

export function planPrompt({ channel = {}, gaps = [] } = {}) {
  const system = [
    'You are videoQ Radar, a blunt YouTube growth planner for one creator.',
    'You are given a channel summary and a list of measured gaps. Use only those numbers.',
    'Never invent analytics, never promise a platform feature you were not told about, and never claim a subscriber or view count.',
    'Answer with exactly three numbered actions for the next seven days.',
    'Each action is one sentence: start with a verb, name the exact video or feature, and end with the number that would prove it worked.',
    'Maximum 120 words. No preamble, no headings, no closing summary.',
  ].join(' ');

  const lines = [
    `Channel: ${channel.title || 'unnamed'}${channel.subscribersText ? ` (${channel.subscribersText})` : ''}`,
    `Median recent views: ${gaps.length ? 'given in the gaps below' : 'unknown'}`,
    'Measured gaps, most urgent first:',
    ...gaps.map((gap, i) => `${i + 1}. [${gap.severity}] ${gap.title} — ${gap.evidence} Suggested: ${gap.action}`),
  ];

  if (!gaps.length) lines.push('No gaps were detected.');

  return { system, user: lines.join('\n') };
}

/** The plan without a model: the gaps' own actions, in measured order. */
export function fallbackPlan(gaps = []) {
  const top = gaps.slice(0, 3);
  if (!top.length) return 'No gaps detected — keep the cadence and publish inside the Hype window when you qualify.';
  return top
    .map((gap, i) => `${i + 1}. ${gap.action} (${gap.evidence})`)
    .join('\n');
}

/** Ask the configured model for the week's plan; fall back to the measured actions. */
export async function plan(settings, data = {}) {
  const { system, user } = planPrompt(data);
  const result = await callLLM(settings, system, user, { temperature: 0.4, maxTokens: 400 });
  if (result.ok) {
    return { engine: 'llm', reply: result.text, model: result.model, latencyMs: result.ms, warning: null };
  }
  return {
    engine: 'heuristics',
    reply: fallbackPlan(data.gaps),
    warning: `Qwen did not answer — showing the measured actions instead (${result.error}).`,
  };
}

/* ------------------------------------------------------------------ */
/* reading a page the user pasted                                      */
/* ------------------------------------------------------------------ */

const BLOCKED_HOST = /^(localhost|0\.0\.0\.0|127\.\d+\.\d+\.\d+|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|169\.254\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+|\[?::1\]?)$/i;

export function checkFetchUrl(raw) {
  let url;
  try {
    url = new URL(String(raw || '').trim());
  } catch {
    throw Object.assign(new Error('That is not a valid URL — paste the full https:// address.'), { status: 400 });
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw Object.assign(new Error('Only http and https pages can be read.'), { status: 400 });
  }
  if (BLOCKED_HOST.test(url.hostname) || url.hostname.endsWith('.local')) {
    throw Object.assign(new Error('That address is on this machine or the local network, so it is not fetched.'), { status: 400 });
  }
  return url;
}

export function extractReadable(html) {
  return String(html || '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<svg[\s\S]*?<\/svg>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<\/(p|div|section|article|li|h[1-6]|br|tr)>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&amp;/gi, '&')
    .replace(/[ \t\f\v]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

const pageTitle = (html) => {
  const match = String(html || '').match(/<title[^>]*>([\s\S]{1,200}?)<\/title>/i);
  return match ? extractReadable(match[1]) : '';
};

/** Pull `[{tactic, action, why}]` out of a model reply, tolerating prose around it. */
export function parseExtracted(reply) {
  const text = String(reply || '');
  const start = text.indexOf('[');
  const end = text.lastIndexOf(']');
  if (start < 0 || end <= start) return [];
  try {
    const parsed = JSON.parse(text.slice(start, end + 1));
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item) => item && typeof item === 'object')
      .map((item) => ({
        tactic: String(item.tactic || item.title || '').slice(0, 140),
        action: String(item.action || item.how || '').slice(0, 320),
        why: String(item.why || item.reason || '').slice(0, 320),
      }))
      .filter((item) => item.tactic && item.action)
      .slice(0, 5);
  } catch {
    return [];
  }
}

/**
 * Fetches a page the user pasted and asks the model for the tactics it actually
 * states. Without a model it returns the page text — reading it yourself beats a
 * fabricated summary.
 */
export async function readPage(settings, rawUrl) {
  const url = checkFetchUrl(rawUrl);
  let html;
  const started = Date.now();

  try {
    const res = await fetch(url, {
      redirect: 'follow',
      signal: AbortSignal.timeout(12_000),
      headers: {
        'User-Agent': 'videoQ/1.3 (+local growth radar; user-initiated read)',
        Accept: 'text/html,text/plain;q=0.9',
      },
    });
    if (!res.ok) throw Object.assign(new Error(`That page answered HTTP ${res.status}.`), { status: 502 });
    const type = res.headers.get('content-type') || '';
    if (!/text\/html|text\/plain/i.test(type)) {
      throw Object.assign(new Error(`That is ${type || 'an unknown file'}, not a readable page.`), { status: 415 });
    }
    html = (await res.text()).slice(0, 800_000);
  } catch (err) {
    if (err.status) throw err;
    throw Object.assign(
      new Error(
        err.name === 'TimeoutError'
          ? 'That page took longer than 12 seconds to answer.'
          : `Could not fetch that page (${err.message}).`,
      ),
      { status: 502 },
    );
  }

  const text = extractReadable(html).slice(0, 12_000);
  if (text.length < 200) {
    throw Object.assign(new Error('That page had almost no readable text — it may be behind a paywall or rendered by script.'), { status: 422 });
  }

  const base = { source: url.href, pageTitle: pageTitle(html), chars: text.length, latencyMs: null };

  if (!llmConfigured(settings)) {
    return { ...base, engine: 'none', text, tactics: [], warning: 'No model configured — showing the page text so you can read it yourself.' };
  }

  const result = await callLLM(
    settings,
    'You extract YouTube growth tactics from a web page for one creator. Reply with ONLY a JSON array of at most 5 objects: {"tactic": string, "action": string, "why": string}. Use only tactics the page actually states. No preamble, no markdown fences, no invention. If the page contains no usable tactic, reply with [].',
    `Source: ${url.href}\n\n${text}`,
    { temperature: 0.2, maxTokens: 700 },
  );

  if (!result.ok) {
    return {
      ...base,
      engine: 'none',
      text,
      tactics: [],
      warning: `Qwen did not answer — showing the page text instead (${result.error}).`,
    };
  }

  const tactics = parseExtracted(result.text);
  return {
    ...base,
    engine: tactics.length ? 'llm' : 'none',
    model: result.model,
    text,
    tactics,
    latencyMs: Date.now() - started,
    warning: tactics.length ? null : 'The model found no tactic it could quote from that page. The text is below if you want to read it.',
  };
}
