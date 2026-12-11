/**
 * Analysis for the four "after the upload" signals.
 *
 * Everything here is descriptive and local: it reads public numbers plus, when
 * you provide it, your own comment and caption text. None of it invents a metric
 * YouTube does not expose — the Shorts funnel in particular is reported as a
 * correlation in your own data, because that is what public data can honestly
 * show.
 */
import { formatCount, median, round } from './metrics.js';

const STOP = new Set(
  `a about after again all also am an and any are as at be because been before being but by can could did do does doing
   for from had has have he her here him his how i if in into is it its just me more most my no not now of on once only
   or other our out over own same she should so some such than that the their them then there these they this those to
   too under until up very was we were what when where which while who why will with would you your
   video please thanks thank salam assalamu alaikum brother sister bhai
   من في على الى إلى عن هذا هذه ذلك تلك التي الذي كان كانت كانوا مع لا ما أن ان إن هو هي هم كل بعد قبل حتى أو او ثم
   لكن كما بين عند إذا اذا قد لم لن هل يا أنا أنت نحن نحوا جدا جدًا الله`
    .split(/\s+/)
    .filter(Boolean),
);

const REQUEST = /(\bplease\b|\bpls\b|\bcan you\b|\bcould you\b|\bwould love\b|\bneed\b|\bupload\b|\bpart 2\b|\bnext part\b|\bmore\b|\brequest\b|من فضلك|لو سمحت|متى|أرجو|ارجو|نرجو|المزيد|نطلب|اطلب)/i;
const QUESTION = /[?؟]/;

const wordsOf = (text) =>
  String(text ?? '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .split(/\s+/)
    .filter((word) => word.length > 2);

/**
 * Comment mining: what keeps coming up, what people ask, what they ask for.
 *
 * Frequency alone is noisy — a single excited comment can repeat a word five
 * times — so every phrase counts each comment once, and only phrases that
 * survive in at least two different comments are reported. That is the line
 * between "someone said it" and "people keep saying it".
 */
export function mineComments(comments = []) {
  const list = comments.filter((comment) => comment && comment.text);
  const phrases = new Map();

  for (const comment of list) {
    const tokens = wordsOf(comment.text);
    const hit = new Set();
    for (let i = 0; i < tokens.length - 1; i += 1) {
      const a = tokens[i];
      const b = tokens[i + 1];
      if (STOP.has(a) || STOP.has(b)) continue;
      const key = `${a} ${b}`;
      if (hit.has(key)) continue;
      hit.add(key);
      const entry = phrases.get(key) || { phrase: key, count: 0, examples: [] };
      entry.count += 1;
      if (entry.examples.length < 2) entry.examples.push({ id: comment.id, text: comment.text, likes: comment.likes ?? 0 });
      phrases.set(key, entry);
    }
  }

  const repeated = [...phrases.values()]
    .filter((entry) => entry.count >= 2)
    .sort((a, b) => b.count - a.count)
    .slice(0, 10);

  const byLikes = (a, b) => (b.likes ?? 0) - (a.likes ?? 0);
  const questions = list.filter((comment) => QUESTION.test(comment.text)).sort(byLikes).slice(0, 8);
  const requests = list.filter((comment) => REQUEST.test(comment.text)).sort(byLikes).slice(0, 8);
  const top = [...list].sort(byLikes).slice(0, 5);

  return {
    scanned: list.length,
    repeated,
    questions,
    requests,
    top,
    questionShare: list.length ? round((questions.length / list.length) * 100) : 0,
    note:
      'Counted from public comments on your own recent uploads. A phrase is only listed when it appears in at least two different comments — one enthusiastic person repeating a word is not a demand.',
  };
}

/**
 * Lines from a description, in the shape the scorer expects.
 *
 * Chapter lines are the best material in a description: "0:00 Why nobody
 * memorises" is a promise with a timestamp, which is exactly what a title or a
 * hook needs. Bare URLs and hashtag rows are noise, so they are dropped.
 */
export function descriptionLines(description) {
  const lines = [];
  for (const raw of String(description ?? '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    // A line carrying a link is boilerplate (socials, merch, source lists), not
    // title material — and descriptions are half links. Drop the whole line
    // rather than leaving a sentence with a hole in it.
    if (/https?:\/\/|\bwww\./i.test(line) || line.startsWith('#')) continue;

    const chapter = line.match(/^(\d{1,2}:\d{2}(?::\d{2})?)\s*[-–—:|]?\s*(.+)$/);
    if (chapter && chapter[2]) {
      const at = chapter[1].split(':').reduce((total, part) => total * 60 + Number(part), 0);
      lines.push({ at, text: chapter[2].trim() });
      continue;
    }

    // A paragraph is not a line: split on sentence ends so each one is scored
    // on its own, which is how a sentence becomes a title candidate.
    for (const sentence of line.split(/(?<=[.!?؟])\s+/)) {
      const text = sentence.trim();
      if (text) lines.push({ at: null, text });
    }
  }
  return lines;
}

/**
 * Caption lines worth reusing as a title or a description hook.
 *
 * The scoring is deliberately simple and explainable: a usable line is one
 * sentence long, contains something concrete (a number, a name, a specific
 * noun), and sits early enough to describe the promise of the video.
 */
export function packagingLines(lines = []) {
  const total = lines.length || 1;
  const scored = [];

  lines.forEach((line, index) => {
    const raw = String(line?.text ?? '').trim();
    if (!raw) return;
    const words = raw.split(/\s+/).filter(Boolean);
    // Too short to promise anything, too long to fit a title — but a chapter
    // title is short by nature ("Why nobody memorises"), and those are usually
    // the best candidates in a description, so they get a lower floor.
    const floor = line.at != null ? 2 : 5;
    if (words.length < floor || words.length > 28) return;

    let score = 0;
    if (/[.!?؟]$/.test(raw)) score += 1;
    if (/\d/.test(raw)) score += 1.5;
    if (raw.length >= 30 && raw.length <= 110) score += 1;
    const unique = new Set(words.map((word) => word.toLowerCase())).size / words.length;
    score += unique;
    // The opening of a video is where the promise is usually stated out loud.
    if (index / total < 0.15) score += 1.5;
    scored.push({ at: line.at ?? null, text: raw, score: round(score, 2) });
  });

  scored.sort((a, b) => b.score - a.score);
  const picked = [];
  for (const line of scored) {
    // Near-duplicates waste the list: compare the first few words.
    const head = line.text.toLowerCase().slice(0, 40);
    if (picked.some((kept) => kept.text.toLowerCase().slice(0, 40) === head)) continue;
    picked.push(line);
    if (picked.length >= 8) break;
  }

  const hook = scored.find((line) => line.at != null && line.at <= 60) || null;
  return {
    sample: lines.length,
    lines: picked,
    hook,
    note:
      'Lines are ranked on length, concreteness and position, not on meaning. Read them as candidates from your own transcript, not as an edit.',
  };
}

/**
 * Velocity: how fast views are arriving now, against how fast they arrived for
 * this channel generally. It needs at least two samples of the same video —
 * videoQ records one each time you open the page — so the honest answer early on
 * is "one sample, come back later", which is what it returns.
 */
export function velocityReport(series = {}, videos = [], { now = Date.now() } = {}) {
  const items = videos
    .map((video) => {
      const samples = (series[video.id]?.samples || [])
        .filter((sample) => sample && Number.isFinite(sample.at) && Number.isInteger(sample.views))
        .sort((a, b) => a.at - b.at);
      if (!samples.length) return null;
      const latest = samples[samples.length - 1];
      const previous = samples.length > 1 ? samples[samples.length - 2] : null;
      const published = video.publishedAt ? Date.parse(video.publishedAt) : null;
      const ageHours = published ? (now - published) / 3_600_000 : null;

      const windowHours = previous ? (latest.at - previous.at) / 3_600_000 : null;
      // Under an hour between samples is measurement noise, not a trend.
      const recentVph = previous && windowHours >= 1 ? round((latest.views - previous.views) / windowHours, 1) : null;
      const overallVph = ageHours && ageHours > 0.2 ? round(latest.views / ageHours, 1) : null;

      let direction = null;
      if (recentVph != null && overallVph) {
        const ratio = recentVph / overallVph;
        direction = ratio >= 1.15 ? 'accelerating' : ratio <= 0.85 ? 'cooling' : 'steady';
      }

      // 48-hour read: only when a sample actually lands near that mark.
      const at48 = samples.find((sample) => published && (sample.at - published) / 3_600_000 >= 40);
      const views48h = at48 && published && (at48.at - published) / 3_600_000 <= 80 ? at48.views : null;

      return {
        id: video.id,
        title: video.title,
        views: latest.views,
        viewsText: formatCount(latest.views),
        ageHours: ageHours == null ? null : round(ageHours, 1),
        recentVph,
        overallVph,
        direction,
        views48h,
        samples: samples.length,
        lastSampleAt: new Date(latest.at).toISOString(),
      };
    })
    .filter(Boolean);

  // Snapshots only ever grow, so the newest upload is the one worth watching;
  // older videos are the baseline, not candidates.
  const baselineVph = median(
    items.filter((item) => item.ageHours != null && item.ageHours > 72 && item.overallVph).map((item) => item.overallVph),
  );

  for (const item of items) {
    item.vsBaseline =
      item.overallVph && baselineVph && item.ageHours != null && item.ageHours <= 72
        ? round(item.overallVph / baselineVph, 2)
        : null;
  }

  return {
    items: items.sort((a, b) => (a.ageHours ?? 9e9) - (b.ageHours ?? 9e9)),
    baselineVph: baselineVph ? round(baselineVph, 1) : null,
    samples: items.reduce((total, item) => total + item.samples, 0),
    note:
      'Each visit records one views snapshot per video; velocity needs two of them. Comparing a fresh upload with your older uploads is the only way to know whether it is doing well for this channel, rather than well for YouTube.',
  };
}

/**
 * Shorts → long-form, as much as public data allows.
 *
 * The real funnel (Shorts feed → long video) only exists inside Analytics, under
 * traffic sources. What is public is timing: which long uploads were published
 * within a few days of a Short. Comparing those against long uploads published
 * without one is a correlation in your own data, and it is labelled as such.
 */
export function shortsLift({ shorts = [], longs = [] }, { windowDays = 3 } = {}) {
  const dated = shorts.filter((short) => short.publishedAt);
  const longDated = longs.filter((video) => video.publishedAt && video.views != null);
  const window = windowDays * 86_400_000;
  const withShort = [];
  const without = [];

  for (const video of longDated) {
    const published = Date.parse(video.publishedAt);
    if (Number.isNaN(published)) continue;
    const paired = dated.some((short) => {
      const at = Date.parse(short.publishedAt);
      return !Number.isNaN(at) && at <= published && at >= published - window;
    });
    (paired ? withShort : without).push(video);
  }

  const summarise = (group) => ({
    uploads: group.length,
    medianViews: median(group.map((video) => video.views)),
    medianViewsText: formatCount(median(group.map((video) => video.views))),
  });

  // Three uploads a side is the minimum before a difference means anything.
  const comparable = withShort.length >= 3 && without.length >= 3;
  const a = summarise(withShort);
  const b = summarise(without);

  return {
    shortsCount: shorts.length,
    shortsWithDates: dated.length,
    longsCount: longs.length,
    withShort: a,
    without: b,
    lift: comparable && b.medianViews ? round(a.medianViews / b.medianViews, 2) : null,
    shortsMedianViewsText: formatCount(median(shorts.map((short) => short.views).filter((n) => n != null))),
    note: dated.length
      ? `A long upload counts as paired when a Short went out in the ${windowDays} days before it. This is a correlation in your own channel — YouTube only reveals the real Shorts-feed traffic in Analytics, under Traffic source.`
      : 'Shorts rows on the channel page carry no publish date, so pairing needs the per-video lookup this page does for the newest Shorts.',
  };
}
