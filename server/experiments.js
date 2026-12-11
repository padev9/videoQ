/**
 * YouTube A/B tests, planned locally.
 *
 * YouTube's "Test & compare" runs in Studio on desktop, on public long-form
 * videos, with advanced features enabled — and it has no public API. There is no
 * endpoint to start a test and none to read its result (`thumbnails.set` just
 * sets one thumbnail; it cannot create or read an experiment). videoQ therefore
 * cannot run a test, and pretending otherwise would be worse than useless.
 *
 * What it can do is the part creators get wrong. YouTube warns that options
 * which are too similar make a test run for its full two weeks and still end
 * without a winner — and an inconclusive test teaches nothing. So a plan is
 * checked for that before it is launched, and the verdict is kept afterwards, so
 * a channel accumulates evidence instead of memory.
 */
import { round } from './metrics.js';

const KINDS = new Set(['title', 'thumbnail', 'both']);
const LABELS = ['A', 'B', 'C'];
// Above this share of the same meaningful words, the two options are variants of
// the same idea. YouTube is explicit that such tests resolve slowly or not at all.
const TOO_SIMILAR = 0.7;

const badRequest = (message) => Object.assign(new Error(message), { status: 400 });

export function videoIdFrom(value) {
  const raw = String(value ?? '').trim();
  if (/^[\w-]{11}$/.test(raw)) return raw;
  const match =
    raw.match(/[?&]v=([\w-]{11})/) ||
    raw.match(/youtu\.be\/([\w-]{11})/) ||
    raw.match(/\/(?:shorts|embed|live)\/([\w-]{11})/);
  return match ? match[1] : '';
}

/**
 * Meaningful words only: single letters and two-letter filler ("a", "of", "to")
 * carry no signal about whether two titles are the same idea, and counting them
 * would make any two English titles look alike.
 */
const wordsOf = (text) =>
  new Set(
    String(text ?? '')
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[^\p{L}\p{N}\s]+/gu, ' ')
      .split(/\s+/)
      .filter((word) => word.length > 2),
  );

/** Jaccard overlap: shared words over the union of both word sets. */
function overlap(a, b) {
  const left = wordsOf(a);
  const right = wordsOf(b);
  if (!left.size || !right.size) return 0;
  let shared = 0;
  for (const word of left) if (right.has(word)) shared += 1;
  return shared / (left.size + right.size - shared);
}

export function normalisePlan(body = {}) {
  const videoId = videoIdFrom(body.video);
  if (!videoId) throw badRequest('Paste a YouTube video URL or its 11-character id.');

  const kind = KINDS.has(body.kind) ? body.kind : 'title';
  const incoming = Array.isArray(body.variants) ? body.variants.slice(0, LABELS.length) : [];
  // Label after filtering, so an empty B cannot leave the survivor called "C".
  const variants = incoming
    .map((variant) => ({
      title: String(variant?.title ?? '').trim().slice(0, 160),
      thumb: String(variant?.thumb ?? '').trim().slice(0, 240),
    }))
    .filter((variant) => variant.title || variant.thumb)
    .map((variant, index) => ({ label: LABELS[index], ...variant }));

  if (variants.length < 2) throw badRequest('A test needs at least two options — YouTube compares 2 or 3.');

  return {
    videoId,
    videoTitle: String(body.videoTitle ?? '').trim().slice(0, 120),
    kind,
    variants,
    notes: String(body.notes ?? '').trim().slice(0, 500),
  };
}

/**
 * Returns warnings rather than blocking. Two similar options are a bad plan, not
 * an invalid one: the creator may know something about their audience that the
 * word overlap does not, and a planner that refuses to save their work is worse
 * than one that says "this will probably end without a winner".
 */
export function reviewPlan(plan) {
  // For a combined test the title is the thing YouTube's word overlap can judge;
  // two thumbnails can share words and still look nothing alike.
  const field = plan.kind === 'thumbnail' ? 'thumb' : 'title';
  const noun = field === 'thumb' ? 'thumbnail words' : 'title words';
  const pairs = [];
  const warnings = [];

  for (let i = 0; i < plan.variants.length; i += 1) {
    for (let j = i + 1; j < plan.variants.length; j += 1) {
      const a = plan.variants[i];
      const b = plan.variants[j];
      const score = overlap(a[field], b[field]);
      pairs.push({ a: a.label, b: b.label, similarity: round(score, 2) });
      if (a[field] && a[field].toLowerCase() === b[field].toLowerCase()) {
        warnings.push(`Options ${a.label} and ${b.label} are identical — one of them is a wasted slot.`);
      } else if (score >= 0.999) {
        // Same words, different punctuation — a different string, the same idea.
        warnings.push(`Options ${a.label} and ${b.label} use the same words, just arranged differently. YouTube cannot resolve a test between those, so change the idea rather than the punctuation.`);
      } else if (score >= TOO_SIMILAR) {
        warnings.push(
          `Options ${a.label} and ${b.label} share ${Math.round(score * 100)}% of their ${noun}. YouTube says options that are too similar make a test run its full two weeks and still end without a winner.`,
        );
      }
    }
  }

  if (plan.kind !== 'thumbnail') {
    const tooLong = plan.variants.filter((variant) => variant.title.length > 100).map((variant) => variant.label);
    if (tooLong.length) {
      warnings.push(`Option${tooLong.length > 1 ? 's' : ''} ${tooLong.join(', ')} exceed YouTube's 100-character title limit and will be cut off in the test.`);
    }
  }

  return { pairs, warnings };
}
