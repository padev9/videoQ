/**
 * videoQ AI Studio.
 *
 * Two engines:
 *  1. `heuristics` (always available) — a deterministic template engine that
 *     needs no endpoint and works offline.
 *  2. `llm` — an OpenAI-compatible chat endpoint configured in Settings.
 *     Defaults to a local Ollama server, so a plain `ollama serve` is enough.
 *
 * Every generator returns { engine, items|..., warning } so the UI can say
 * which engine ran and, when the LLM was configured but failed, why it fell
 * back instead of pretending everything is fine.
 */
import { clamp, round } from './metrics.js';

const YEAR = new Date().getFullYear();

const FALLBACK_BASE = 'http://127.0.0.1:11434/v1';
const FALLBACK_MODEL = 'qwen3.8:27b-Q3';

const TITLE_PATTERNS = [
  (k, extra) => `${k} in ${YEAR}: The Complete Beginner Guide`,
  (k, extra) => `I Tried ${k} for 30 Days — Here's What Actually Happened`,
  (k, extra) => `7 ${k} Mistakes That Are Killing Your Results`,
  (k, extra) => `The Fastest Way to Master ${k} (Step by Step)`,
  (k, extra) => `${k}: What Nobody Tells You`,
  (k, extra) => `Stop Doing ${k} Like This — Do This Instead`,
  (k, extra) => `${k} Tutorial for Beginners (${YEAR} Update)`,
  (k, extra) => `How I Use ${k} to ${extra || 'save hours every week'}`,
  (k, extra) => `${k} vs The Alternatives: An Honest Comparison`,
  (k, extra) => `Everything You Need to Know About ${k} in 10 Minutes`,
  (k, extra) => `Why Your ${k} Isn't Working (And How to Fix It)`,
  (k, extra) => `${k} From Zero: My Exact Workflow`,
];

const IDEA_PATTERNS = [
  { format: 'Tutorial', title: (k) => `How to ${k} — full walkthrough for beginners`, why: 'Evergreen search demand and a strong rewatch loop.' },
  { format: 'Listicle', title: (k) => `10 ${k} tips I wish I knew sooner`, why: 'Lists are skimmable and easy to turn into Shorts clips.' },
  { format: 'Mistakes', title: (k) => `5 ${k} mistakes that cost me months`, why: 'Confessional framing lifts CTR without clickbait.' },
  { format: 'Comparison', title: (k) => `I tested every ${k} approach — here's the winner`, why: 'Comparison content attracts high-intent viewers.' },
  { format: 'Case study', title: (k) => `How I got my first real result with ${k}`, why: 'Proof-driven videos convert watchers into subscribers.' },
  { format: 'Myths', title: (k) => `${k} myths that need to die`, why: 'Contrarian angles spark comments, which feed the algorithm.' },
  { format: 'Tool roundup', title: (k) => `The only ${k} tools worth using in ${YEAR}`, why: 'Tool lists are easy to produce and get affiliate interest.' },
  { format: 'Challenge', title: (k) => `30 days of ${k} — the honest results`, why: 'Series-friendly format with built-in narrative tension.' },
  { format: 'Behind the scenes', title: (k) => `My real ${k} workflow, start to finish`, why: 'Process transparency builds trust with returning viewers.' },
  { format: 'Beginner path', title: (k) => `${k} roadmap: what to learn first, then next`, why: 'Sequential content raises session time across uploads.' },
  { format: 'Speedrun', title: (k) => `${k} in 60 seconds`, why: 'Short-form cut that feeds traffic to the long version.' },
  { format: 'FAQ', title: (k) => `Your top ${k} questions, answered`, why: 'Harvests real comment questions and boosts engagement.' },
];

const POWER_WORDS = ['actually', 'proven', 'honest', 'fastest', 'no fluff', 'step by step', 'beginner-friendly', 'real'];

const TAG_MODIFIERS = [
  'tutorial', 'for beginners', 'guide', 'tips', 'how to', 'step by step', String(YEAR + 1), 'best',
  'explained', 'mistakes', 'workflow', 'tools', 'course', 'review', 'free', 'easy',
];

const HASHTAG_BANK = ['shorts', 'tutorial', 'howto', 'creator', 'youtubetips', 'learn', 'beginner'];

function cleanKeyword(keyword) {
  return String(keyword || '').trim().replace(/\s+/g, ' ') || 'your topic';
}

function titleCase(value) {
  return String(value).replace(/\b[a-z]/g, (c) => c.toUpperCase());
}

function scoreTitle(title, keyword) {
  const lower = title.toLowerCase();
  let score = 55;
  if (title.length >= 35 && title.length <= 70) score += 12;
  else if (title.length <= 80) score += 4;
  else score -= 10;
  if (keyword && lower.includes(keyword.toLowerCase())) score += 12;
  if (/\d/.test(title)) score += 7;
  if (/[?:|—]/.test(title)) score += 4;
  if (POWER_WORDS.some((w) => lower.includes(w))) score += 5;
  if (lower.startsWith('how') || lower.startsWith('why')) score += 3;
  if (/(.)\1{3,}/.test(lower)) score -= 8;
  return clamp(Math.round(score));
}

/* ------------------------------------------------------------------ */
/* heuristics                                                          */
/* ------------------------------------------------------------------ */

export function heuristicTitles({ keyword, audience = '', angle = '' }) {
  const k = cleanKeyword(keyword);
  const K = titleCase(k);
  const items = TITLE_PATTERNS.map((make) => make(K, angle)).map((title) => ({
    title,
    chars: title.length,
    score: scoreTitle(title, k),
    note:
      title.length > 70 ? 'Trim to fit mobile browse' :
      !title.toLowerCase().includes(k.toLowerCase()) ? 'Keyword missing' :
      'Keyword front-loaded',
  }));
  return [...new Map(items.map((i) => [i.title, i])).values()].sort((a, b) => b.score - a.score);
}

export function heuristicDescription({ keyword, channel = '', audience = '', links = '' }) {
  const k = cleanKeyword(keyword);
  const who = audience.trim() || 'creators who want results without guesswork';
  const cta = links.trim() || 'Add your main link here (site, playlist, newsletter).';
  const body = [
    `In this video I break down ${k} from start to finish — what it is, why it matters, and the exact steps I use. If you are ${who}, this is the shortest path from "no idea" to "done".`,
    '',
    `WHAT YOU'LL LEARN`,
    `• The core idea behind ${k} (and the mistake most people make first)`,
    `• My full step-by-step workflow`,
    `• The tools I actually use, and which ones are not worth it`,
    `• How to check whether it worked`,
    '',
    `CHAPTERS`,
    `00:00 — Why ${k} matters`,
    `01:20 — The setup`,
    `03:45 — Step-by-step walkthrough`,
    `07:10 — Common mistakes`,
    `09:30 — Results and next steps`,
    '',
    `RESOURCES`,
    cta,
    '',
    `If this helped, subscribe${channel ? ` to ${channel}` : ''} — I publish practical ${k} videos every week.`,
    '',
    `#${k.split(/\s+/).slice(0, 2).join('')} #${HASHTAG_BANK[0]} #${HASHTAG_BANK[1]}`,
  ].join('\n');

  return {
    description: body,
    chars: body.length,
    keywordMentions: body.toLowerCase().split(k.toLowerCase()).length - 1,
    hashtags: (body.match(/#\w+/g) || []).length,
    notes: [
      'Keyword appears in the first 150 characters.',
      'Chapters are included — adjust the timestamps to your edit.',
      'Swap the RESOURCES link for your real CTA.',
    ],
  };
}

export function heuristicTags({ keyword, extra = [] }) {
  const k = cleanKeyword(keyword).toLowerCase();
  const base = [k, ...TAG_MODIFIERS.map((m) => `${k} ${m}`)];
  const extras = (Array.isArray(extra) ? extra : String(extra || '').split(','))
    .map((t) => String(t).trim().toLowerCase())
    .filter(Boolean);
  const all = [...new Set([...base, ...extras])];
  const kept = [];
  let chars = 0;
  for (const tag of all) {
    const cost = tag.length + (kept.length ? 1 : 0);
    if (chars + cost > 500) break;
    kept.push(tag);
    chars += cost;
  }
  return { tags: kept, totalChars: chars, count: kept.length, notes: ['Exact keyword first — YouTube weights the first tags most.'] };
}

export function heuristicIdeas({ keyword, count = 12 }) {
  const k = cleanKeyword(keyword).toLowerCase();
  return IDEA_PATTERNS.slice(0, count).map((pattern) => ({
    format: pattern.format,
    title: pattern.title(k),
    why: pattern.why,
    score: scoreTitle(pattern.title(k), k),
  }));
}

export function heuristicThumbnailText({ keyword }) {
  const k = cleanKeyword(keyword);
  const words = k.split(/\s+/).filter(Boolean);
  const short = words.slice(0, 2).join(' ');
  const options = [
    `${short.toUpperCase()}?!`,
    `${short} in ${words.length > 1 ? '10 min' : '60s'}`,
    `STOP ${short.toUpperCase()}`,
    `${short} → RESULTS`,
    `NOBODY TELLS YOU THIS`,
    `TRY THIS ${short.toUpperCase()}`,
  ].map((text) => ({ text, chars: text.length }));
  return {
    options,
    notes: [
      '3–4 words max, 90+ px tall, high contrast.',
      'Keep text out of the bottom-right corner (timestamp overlay).',
      'Face + text out-performs text alone in most niches.',
    ],
  };
}

/** Offline coaching playbook used when no LLM answers. */
export function heuristicCoach({ question = '', keyword = '', channel = '' } = {}) {
  const q = String(question || '').toLowerCase();
  const topic = cleanKeyword(keyword || 'your topic');
  const lines = [];

  if (/title|ctr|click|thumbnail/.test(q)) {
    lines.push(
      `**Packaging for “${topic}”**`,
      `• Promise + specificity beats cleverness: “${titleCase(topic)} in 8 Minutes (No Experience Needed)” beats “You won't believe this”.`,
      '• Keep the title under 62 characters so mobile browse does not truncate it.',
      '• Thumbnail: 3 words max, one face, one object, one colour contrast pair. Check it at 320 px wide before you publish.',
    );
  } else if (/keyword|rank|search|tag/.test(q)) {
    lines.push(
      `**Keyword plan for “${topic}”**`,
      `• Lead with the exact phrase in the title, first line of the description and the first tag.`,
      '• Add 10–14 long-tail variations, not 30 synonyms — YouTube ignores repetition.',
      '• Validate with videoQ Keyword Research: aim for demand 45+, difficulty under 55, opportunity 50+.',
    );
  } else if (/time|upload|schedule|post|day/.test(q)) {
    lines.push(
      '**Upload timing**',
      '• Run Channel Audit and read “best day” — it is computed from your own uploads, not a generic chart.',
      '• Publish 2–3 hours before your audience peak so early CTR is measured while people are awake.',
      '• Consistency matters more than the exact hour: same day, same time, every week.',
    );
  } else if (/retention|watch|drop|intro/.test(q)) {
    lines.push(
      '**Retention**',
      '• First 30 seconds: restate the promise, show the payoff, then start. No logo intro.',
      '• Cut every segment that does not advance the promise; a 6-minute tight video beats a 14-minute loose one.',
      '• Put a visual change every 20–30 seconds — b-roll, zoom, text card.',
    );
  } else {
    lines.push(
      `**Where I would start with “${topic}”**`,
      '1. Score the keyword — if opportunity is under 45, narrow the phrase until it is not.',
      '2. Look at the top 5 results: what promise do they make, and what do they fail to show?',
      '3. Make the version that fixes that gap, package it with a number in the title, and publish on your best day.',
      '4. Re-audit 48 hours later: if VPH is under the channel average, change the thumbnail before you change the topic.',
    );
  }
  if (channel) lines.push('', `Context used: ${channel}.`);
  lines.push('', '_Local playbook answer — configure the LLM in Settings for a conversational reply._');
  return lines.join('\n');
}

/* ------------------------------------------------------------------ */
/* LLM transport (OpenAI-compatible; Ollama by default)                */
/* ------------------------------------------------------------------ */

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Accepts `host:port`, `…/v1`, or a full `/chat/completions` URL. */
export function normalizeBase(raw) {
  let base = String(raw || '').trim() || FALLBACK_BASE;
  base = base.replace(/\/+$/, '').replace(/\/chat\/completions$/i, '');
  if (!/\/v\d+(?:beta\d*)?$/i.test(base)) base = `${base}/v1`;
  return base;
}

export function llmStatus(settings) {
  const llm = settings?.llm || {};
  const baseUrl = normalizeBase(llm.baseUrl);
  const model = String(llm.model || '').trim() || FALLBACK_MODEL;
  return {
    enabled: llm.enabled !== false,
    baseUrl,
    // resolve to the default so an empty stored value still reports a model
    model,
    configured: llm.enabled !== false && Boolean(baseUrl && model),
  };
}

export function llmConfigured(settings) {
  return llmStatus(settings).configured;
}

/**
 * Lists models reachable at the configured endpoint.
 * Ollama's native /api/tags is tried first because it reports parameter size
 * and context length, which the OpenAI shim does not expose.
 */
export async function listModels(settings) {
  const llm = settings?.llm || {};
  const base = normalizeBase(llm.baseUrl);
  const root = base.replace(/\/v\d+$/i, '');
  const timeout = Math.min(Math.max(Number(llm.timeoutMs) || 6000, 1000), 20000);
  const out = {
    baseUrl: base,
    provider: /11434|ollama/i.test(base) ? 'ollama' : 'openai-compatible',
    reachable: false,
    models: [],
    error: null,
  };

  try {
    const res = await fetch(`${root}/api/tags`, { signal: AbortSignal.timeout(timeout) });
    if (res.ok) {
      const data = await res.json();
      out.reachable = true;
      out.provider = 'ollama';
      out.models = (data.models || [])
        .map((m) => ({
          name: m.name,
          sizeBytes: m.size ?? null,
          parameters: m.details?.parameter_size || null,
          quantization: m.details?.quantization_level || null,
          contextLength: m.details?.context_length || null,
          family: m.details?.family || null,
          capabilities: m.capabilities || [],
        }))
        .sort((a, b) => String(a.name).localeCompare(String(b.name)));
      return out;
    }
    out.error = `HTTP ${res.status} from ${root}/api/tags`;
  } catch (err) {
    out.error = err.name === 'TimeoutError'
      ? `No answer from ${root} within ${Math.round(timeout / 1000)}s — is Ollama running?`
      : err.message;
  }

  try {
    const res = await fetch(`${base}/models`, {
      headers: llm.apiKey ? { Authorization: `Bearer ${llm.apiKey}` } : undefined,
      signal: AbortSignal.timeout(timeout),
    });
    if (res.ok) {
      const data = await res.json();
      out.reachable = true;
      out.models = (data.data || []).map((m) => ({ name: m.id })).sort((a, b) => a.name.localeCompare(b.name));
      out.error = null;
      return out;
    }
    out.error = `HTTP ${res.status} from ${base}/models`;
  } catch (err) {
    const message = err.name === 'TimeoutError'
      ? `No answer from ${base} within ${Math.round(timeout / 1000)}s`
      : err.message;
    out.error = out.error ? `${out.error}; ${message}` : message;
  }
  return out;
}

/**
 * Ollama's native chat API can switch "thinking" off, which the OpenAI shim
 * cannot express reliably. For a reasoning model that turns a 30s round trip
 * into a few seconds, so local endpoints try this first.
 */
async function ollamaChat(root, model, messages, { temperature, maxTokens, timeout }) {
  const post = (payload) =>
    fetch(`${root}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(timeout),
    });

  const payload = { model, messages, stream: false, think: false, options: { temperature, num_predict: maxTokens } };
  let res = await post(payload);
  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    // Older Ollama builds reject the `think` flag; drop it and try once more.
    if (/think/i.test(detail)) {
      delete payload.think;
      res = await post(payload);
      if (!res.ok) return { ok: false, error: `HTTP ${res.status}`, notFound: res.status === 404 };
    } else {
      return { ok: false, error: `HTTP ${res.status}${detail ? ` — ${detail.replace(/\s+/g, ' ').slice(0, 160)}` : ''}`, notFound: res.status === 404 };
    }
  }

  const data = await res.json();
  const content = data?.message?.content;
  if (typeof content !== 'string' || !content.trim()) {
    return { ok: false, error: 'The model returned an empty answer (the token budget was probably consumed by reasoning)' };
  }
  return { ok: true, text: content.trim(), model: data?.model || model };
}

async function chatCompletion(settings, messages, { temperature, maxTokens } = {}) {
  const llm = settings?.llm || {};
  if (llm.enabled === false) return { ok: false, text: null, error: 'LLM is turned off in Settings', ms: 0 };
  if (!normalizeBase(llm.baseUrl)) return { ok: false, text: null, error: 'No LLM endpoint configured', ms: 0 };

  const base = normalizeBase(llm.baseUrl);
  const url = `${base}/chat/completions`;
  const timeout = Math.min(Math.max(Number(llm.timeoutMs) || 180000, 5000), 600000);
  const effectiveTemp = clamp(Number(temperature ?? llm.temperature ?? 0.8), 0, 2);
  const effectiveTokens = Math.min(Math.max(Number(maxTokens ?? llm.maxTokens) || 1200, 64), 8192);
  const model = String(llm.model || '').trim() || FALLBACK_MODEL;
  const root = base.replace(/\/v\d+$/i, '');
  const local = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(root);
  const started = Date.now();
  let lastError = '';

  if (local) {
    try {
      const native = await ollamaChat(root, model, messages, { temperature: effectiveTemp, maxTokens: effectiveTokens, timeout });
      if (native.ok) return { ok: true, text: native.text, error: null, ms: Date.now() - started, model: native.model };
      if (native.notFound) lastError = ''; // not an Ollama server: use the OpenAI path
      else lastError = native.error || '';
    } catch (err) {
      lastError = err.name === 'TimeoutError'
        ? `Timed out after ${Math.round(timeout / 1000)}s`
        : err.message;
    }
  }

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(llm.apiKey ? { Authorization: `Bearer ${llm.apiKey}` } : {}),
        },
        body: JSON.stringify({
          model,
          temperature: effectiveTemp,
          max_tokens: effectiveTokens,
          messages,
          stream: false,
        }),
        signal: AbortSignal.timeout(timeout),
      });

      if (!res.ok) {
        const detail = await res.text().catch(() => '');
        lastError = `HTTP ${res.status}${detail ? ` — ${detail.replace(/\s+/g, ' ').slice(0, 180)}` : ''}`;
        // 404 = bad model/base URL, 401/403 = bad key: retrying cannot help.
        if ([400, 401, 403, 404].includes(res.status)) break;
        await sleep(500);
        continue;
      }

      const data = await res.json();
      const content = data?.choices?.[0]?.message?.content;
      if (typeof content !== 'string' || !content.trim()) {
        lastError = 'The model returned an empty completion';
        continue;
      }
      return { ok: true, text: content.trim(), error: null, ms: Date.now() - started, model: data?.model || llm.model || '' };
    } catch (err) {
      lastError = err.name === 'TimeoutError'
        ? `Timed out after ${Math.round(timeout / 1000)}s (first load of a large model can be slow)`
        : err.message === 'fetch failed'
          ? `Could not reach ${base} — is Ollama/your endpoint running?`
          : err.message;
      await sleep(400);
    }
  }
  return { ok: false, text: null, error: lastError || 'LLM request failed', ms: Date.now() - started };
}

/** Kept for backward compatibility: one system + one user message. */
export async function callLLM(settings, system, user, options = {}) {
  return chatCompletion(settings, [
    { role: 'system', content: system },
    { role: 'user', content: user },
  ], options);
}

export async function testLLM(settings) {
  const started = Date.now();
  const result = await chatCompletion(
    settings,
    [
      { role: 'system', content: 'You are a connectivity check. Answer in five words or fewer.' },
      { role: 'user', content: 'Reply with exactly: videoQ connected' },
    ],
    { temperature: 0, maxTokens: 32 },
  );
  return {
    ok: result.ok,
    model: String(settings?.llm?.model || '').trim() || FALLBACK_MODEL,
    baseUrl: normalizeBase(settings?.llm?.baseUrl),
    reply: result.text,
    error: result.error,
    latencyMs: Date.now() - started,
  };
}

/* ------------------------------------------------------------------ */
/* response parsing                                                    */
/* ------------------------------------------------------------------ */

function parseListResponse(raw) {
  if (!raw) return null;
  const cleaned = raw.replace(/^\s*```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim();

  // Some models wrap the array in prose; take the outermost [...] we can parse.
  const arrayText = (() => {
    const start = cleaned.indexOf('[');
    const end = cleaned.lastIndexOf(']');
    return start >= 0 && end > start ? cleaned.slice(start, end + 1) : null;
  })();

  for (const candidate of [cleaned, arrayText]) {
    if (!candidate) continue;
    try {
      const parsed = JSON.parse(candidate);
      if (Array.isArray(parsed)) return parsed.map((item) => String(typeof item === 'object' ? item.title || item.text || item.tag || '' : item)).filter(Boolean);
      if (parsed && typeof parsed === 'object') {
        const arr = Object.values(parsed).find((v) => Array.isArray(v));
        if (arr) return arr.map(String).filter(Boolean);
      }
    } catch {
      /* try the next candidate */
    }
  }

  return cleaned
    .split('\n')
    .map((line) => line.replace(/^[\s•\-*\d.)]+/, '').replace(/^"|"$/g, '').trim())
    .filter((line) => line.length > 3 && line.length < 200);
}

const warned = (result) => (result.ok ? null : `LLM unavailable, showing local heuristics — ${result.error}`);

/* ------------------------------------------------------------------ */
/* public API                                                          */
/* ------------------------------------------------------------------ */

export async function generateTitles(settings, input) {
  const fallback = heuristicTitles(input);
  const result = await callLLM(
    settings,
    'You are a YouTube packaging strategist. Reply with ONLY a JSON array of 10 title strings. Front-load the keyword, keep each title under 70 characters, no numbering, no explanation.',
    `Keyword: ${cleanKeyword(input.keyword)}\nAudience: ${input.audience || 'general'}\nAngle: ${input.angle || 'none'}`,
  );
  const list = result.ok ? parseListResponse(result.text) : null;
  if (!list?.length) return { engine: 'heuristics', items: fallback, warning: warned(result) };
  const items = list.slice(0, 10).map((title) => ({
    title,
    chars: title.length,
    score: scoreTitle(title, input.keyword),
    note: title.length > 70 ? 'Trim to fit mobile browse' : 'LLM suggestion',
  }));
  return { engine: 'llm', items: items.sort((a, b) => b.score - a.score), warning: null, latencyMs: result.ms };
}

export async function generateDescription(settings, input) {
  const fallback = heuristicDescription(input);
  const result = await callLLM(
    settings,
    'You write YouTube descriptions. Reply with ONLY the description text: a hook in the first 150 characters containing the keyword, a WHAT YOU WILL LEARN bullet list, a CHAPTERS block with plausible timestamps, a RESOURCES line, and 3 hashtags. No commentary.',
    `Keyword: ${cleanKeyword(input.keyword)}\nChannel: ${input.channel || 'not specified'}\nAudience: ${input.audience || 'general'}\nLinks: ${input.links || 'none provided'}`,
  );
  if (!result.ok) return { engine: 'heuristics', ...fallback, warning: warned(result) };
  return {
    engine: 'llm',
    description: result.text,
    chars: result.text.length,
    keywordMentions: result.text.toLowerCase().split(cleanKeyword(input.keyword).toLowerCase()).length - 1,
    hashtags: (result.text.match(/#\w+/g) || []).length,
    notes: ['Generated by your configured LLM. Verify chapters and links before publishing.'],
    warning: null,
    latencyMs: result.ms,
  };
}

export async function generateTags(settings, input) {
  const fallback = heuristicTags(input);
  const result = await callLLM(
    settings,
    'You are a YouTube SEO assistant. Reply with ONLY a JSON array of 18 tags, lowercase, longest-tail after the first, total under 500 characters.',
    `Keyword: ${cleanKeyword(input.keyword)}\nExisting tags: ${Array.isArray(input.extra) ? input.extra.join(', ') : input.extra || 'none'}`,
  );
  const list = result.ok ? parseListResponse(result.text) : null;
  if (!list?.length) return { engine: 'heuristics', ...fallback, warning: warned(result) };
  const kept = [];
  let chars = 0;
  for (const tag of list.map((t) => t.toLowerCase().trim())) {
    const cost = tag.length + (kept.length ? 1 : 0);
    if (chars + cost > 500) break;
    if (tag && !kept.includes(tag)) {
      kept.push(tag);
      chars += cost;
    }
  }
  return { engine: 'llm', tags: kept, totalChars: chars, count: kept.length, notes: ['Generated by your configured LLM.'], warning: null, latencyMs: result.ms };
}

export async function generateIdeas(settings, input) {
  const fallback = heuristicIdeas(input);
  const result = await callLLM(
    settings,
    'You are a YouTube content strategist. Reply with ONLY a JSON array of 12 objects, each {"format":"...","title":"...","why":"..."}. Titles under 70 characters, no numbering.',
    `Niche keyword: ${cleanKeyword(input.keyword)}\nAudience: ${input.audience || 'general'}`,
  );
  if (result.ok) {
    try {
      const cleaned = result.text.replace(/^\s*```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim();
      const start = cleaned.indexOf('[');
      const end = cleaned.lastIndexOf(']');
      const parsed = JSON.parse(start >= 0 && end > start ? cleaned.slice(start, end + 1) : cleaned);
      if (Array.isArray(parsed) && parsed.length) {
        return {
          engine: 'llm',
          items: parsed.slice(0, 12).map((idea) => ({
            format: String(idea.format || 'Idea'),
            title: String(idea.title || ''),
            why: String(idea.why || ''),
            score: scoreTitle(String(idea.title || ''), input.keyword),
          })),
          warning: null,
          latencyMs: result.ms,
        };
      }
    } catch {
      /* fall through to heuristics */
    }
  }
  return { engine: 'heuristics', items: fallback, warning: warned(result) };
}

export async function generateThumbnailText(settings, input) {
  const fallback = heuristicThumbnailText(input);
  const result = await callLLM(
    settings,
    'You design YouTube thumbnails. Reply with ONLY a JSON array of 6 short text overlays, each 2-4 words, no quotes.',
    `Keyword: ${cleanKeyword(input.keyword)}`,
  );
  const list = result.ok ? parseListResponse(result.text) : null;
  if (!list?.length) return { engine: 'heuristics', ...fallback, warning: warned(result) };
  return {
    engine: 'llm',
    options: list.slice(0, 6).map((text) => ({ text, chars: text.length })),
    notes: ['Generated by your configured LLM. Keep 2–4 words for legibility.'],
    warning: null,
    latencyMs: result.ms,
  };
}

/** Conversational coach. Falls back to the offline playbook, never errors out. */
export async function chat(settings, { messages = [], question = '', keyword = '', channel = '' } = {}) {
  const history = (Array.isArray(messages) ? messages : [])
    .filter((m) => m && typeof m.content === 'string' && m.content.trim())
    .slice(-8)
    .map((m) => ({ role: m.role === 'assistant' ? 'assistant' : 'user', content: String(m.content).slice(0, 2000) }));

  const prompt = [keyword ? `Focus keyword: ${cleanKeyword(keyword)}` : '', channel ? `Channel: ${channel}` : '', question]
    .filter(Boolean)
    .join('\n');

  const system = [
    'You are videoQ Coach, a blunt, practical YouTube growth strategist for a single creator.',
    'Answer in at most 180 words, use short markdown bullet points, and always give one concrete next action.',
    'Never invent view counts or analytics you were not given. If the data is missing, say what to check.',
  ].join(' ');

  const result = await chatCompletion(settings, [
    { role: 'system', content: system },
    ...history,
    { role: 'user', content: prompt || 'What should I work on this week?' },
  ]);

  if (result.ok) return { engine: 'llm', reply: result.text, model: result.model, latencyMs: result.ms, warning: null };
  return {
    engine: 'heuristics',
    reply: heuristicCoach({ question: prompt || question, keyword, channel }),
    warning: `Coach is answering from the local playbook — ${result.error}`,
  };
}

export const ENGINE_INFO = {
  heuristics: 'Built-in template engine — no endpoint required.',
  llm: 'Generated with your configured LLM endpoint.',
};

export { round };
