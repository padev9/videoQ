/**
 * YouTube Studio CSV import.
 *
 * Impressions, click-through rate and average percentage viewed are the three
 * numbers that actually explain a view count, and none of them are public —
 * videoQ cannot read them the way it reads views and likes. YouTube does hand
 * them to the channel owner though, in Studio's own export, so this module
 * parses that file instead of asking for an OAuth client, a Cloud project and a
 * quota.
 *
 * The export is not a fixed schema. Column names move between reports and UI
 * languages ("Watch time (hours)" vs "Watch time"), some reports omit columns
 * entirely, and every file ends with a totals row. So headers are matched by
 * fuzzy name rather than position, whatever was recognised is kept, and what was
 * ignored is reported back instead of being guessed at.
 */
import { formatCount, median, round } from './metrics.js';

const badRequest = (message) => Object.assign(new Error(message), { status: 400 });

/**
 * Header aliases, normalised (lowercase, parenthetical units stripped, all
 * punctuation removed), so "Impressions click-through rate (%)" and
 * "Impressions CTR" both land on `impressionsclickthroughrate`.
 */
const FIELDS = {
  id: ['video', 'videoid', 'videourl', 'content'],
  title: ['videotitle', 'title'],
  publishedAt: ['videopublishtime', 'publishtime', 'date'],
  views: ['views'],
  impressions: ['impressions'],
  ctr: ['impressionsclickthroughrate', 'impressionsctr', 'ctr'],
  watchHours: ['watchtime', 'watchtimehours'],
  avgViewDuration: ['averageviewduration', 'avgviewduration'],
  avgViewedPct: ['averagepercentageviewed', 'averageviewed', 'averagepercentviewed'],
  likes: ['likes'],
  comments: ['comments'],
  subs: ['subscribers', 'subscribersgained'],
};

const normaliseHeader = (value) =>
  String(value ?? '')
    .replace(/^\uFEFF/, '')
    .toLowerCase()
    .replace(/\([^)]*\)/g, ' ')
    .replace(/[^a-z0-9]+/g, '');

const videoIdOf = (value) => {
  const raw = String(value ?? '').trim();
  if (/^[\w-]{11}$/.test(raw)) return raw;
  const match = raw.match(/[?&]v=([\w-]{11})/) || raw.match(/youtu\.be\/([\w-]{11})/) || raw.match(/\/(?:shorts|embed|live)\/([\w-]{11})/);
  return match ? match[1] : '';
};

/**
 * Numbers arrive as `1234`, `1,234`, `4.21%` or `12.4 %`, and blank cells arrive
 * as `-` or an empty string. Anything that is not a number comes back as null so
 * the analysis can skip it rather than average a zero into the median.
 */
function toNumber(value) {
  const raw = String(value ?? '').trim();
  if (!raw) return null;
  const cleaned = raw.replace(/[%,\s\u00A0]/g, '').replace(/[^\d.\-]/g, '');
  if (!cleaned || cleaned === '-' || cleaned === '.' || cleaned === '-.') return null;
  const number = Number(cleaned);
  return Number.isFinite(number) ? number : null;
}

/** Average view duration is exported as `0:42`, `1:02:03`, or plain seconds. */
function toSeconds(value) {
  const raw = String(value ?? '').trim();
  if (!raw) return null;
  if (/^\d+(\.\d+)?$/.test(raw)) return Math.round(Number(raw));
  const parts = raw.split(':').map((part) => Number(part));
  if (!parts.length || parts.some((part) => !Number.isFinite(part))) return null;
  return Math.round(parts.reduce((total, part) => total * 60 + part, 0));
}

/**
 * RFC-4180-ish reader: quoted fields may contain commas, newlines and doubled
 * quotes. A real CSV parser would be a dependency; this is 30 lines and handles
 * exactly what Studio writes.
 */
function splitRecords(text) {
  const records = [];
  let cells = [];
  let field = '';
  let quoted = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          quoted = false;
        }
      } else {
        field += ch;
      }
      continue;
    }
    if (ch === '"') {
      quoted = true;
    } else if (ch === ',') {
      cells.push(field);
      field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i += 1;
      cells.push(field);
      records.push(cells);
      cells = [];
      field = '';
    } else {
      field += ch;
    }
  }
  if (field || cells.length) {
    cells.push(field);
    records.push(cells);
  }
  return records.filter((record) => record.some((cell) => String(cell).trim()));
}

function mapColumns(header) {
  const index = new Map();
  header.forEach((cell, position) => {
    const key = normaliseHeader(cell);
    if (key && !index.has(key)) index.set(key, position);
  });
  const columns = {};
  const missing = [];
  for (const [field, aliases] of Object.entries(FIELDS)) {
    const hit = aliases.find((alias) => index.has(alias));
    columns[field] = hit ? index.get(hit) : -1;
    if (columns[field] < 0) missing.push(field);
  }
  return { columns, missing, headerCount: header.length };
}

const HEADER_HELP =
  'Open YouTube Studio → Analytics → Advanced mode, pick the Content tab, then Export → CSV and import that file.';

export function parseStudioCsv(text) {
  const records = splitRecords(String(text ?? ''));
  if (records.length < 2) throw badRequest(`That file has no data rows. ${HEADER_HELP}`);

  const { columns, missing } = mapColumns(records[0]);
  if (columns.id < 0) throw badRequest(`No video column found in that file. ${HEADER_HELP}`);

  const metrics = ['impressions', 'ctr', 'avgViewedPct', 'views'].filter((field) => columns[field] >= 0);
  if (!metrics.length) {
    throw badRequest('That file has no views, impressions or retention column — it is probably a summary export. Export the Content table instead.');
  }

  const byId = new Map();
  let skipped = 0;
  for (const cells of records.slice(1)) {
    const id = videoIdOf(cells[columns.id]);
    if (!id) {
      // Totals rows, section headers and blank padding all land here.
      skipped += 1;
      continue;
    }
    const pick = (field) => (columns[field] >= 0 ? cells[columns[field]] ?? '' : '');
    const publishedRaw = String(pick('publishedAt') || '').trim();
    const published = publishedRaw ? new Date(publishedRaw) : null;
    byId.set(id, {
      id,
      title: String(pick('title') || '').trim() || id,
      publishedAt: published && !Number.isNaN(published.getTime()) ? published.toISOString() : null,
      views: toNumber(pick('views')),
      impressions: toNumber(pick('impressions')),
      ctr: toNumber(pick('ctr')),
      watchHours: toNumber(pick('watchHours')),
      avgViewDuration: toSeconds(pick('avgViewDuration')),
      avgViewedPct: toNumber(pick('avgViewedPct')),
      likes: toNumber(pick('likes')),
      comments: toNumber(pick('comments')),
      subs: toNumber(pick('subs')),
    });
  }

  const rows = [...byId.values()];
  if (!rows.length) {
    throw badRequest(`Every row in that file was skipped — no video ids could be read. ${HEADER_HELP}`);
  }
  return { rows, skipped, columns: { found: ['id', 'title', ...metrics], missing } };
}

const sum = (values) => values.reduce((total, value) => total + value, 0);

/**
 * The one thing these numbers are genuinely good at: telling packaging apart
 * from content. CTR is the thumbnail and title; average percentage viewed is
 * whether the video delivers what they promised. Split both at the channel's own
 * median and each upload falls into one of four honest verdicts — no external
 * benchmark, because a 3% CTR on a niche channel is not a 3% CTR on a gaming one.
 */
export function analyzeStudio(rows) {
  const list = (Array.isArray(rows) ? rows : []).filter((row) => row && row.id);
  const impressions = sum(list.map((row) => row.impressions).filter((n) => n != null));
  const views = sum(list.map((row) => row.views).filter((n) => n != null));
  const watchHours = sum(list.map((row) => row.watchHours).filter((n) => n != null));

  const ctrs = list.map((row) => row.ctr).filter((n) => n != null);
  const retained = list.map((row) => row.avgViewedPct).filter((n) => n != null);
  const medianCtr = ctrs.length ? round(median(ctrs), 2) : null;
  const medianViewedPct = retained.length ? round(median(retained), 1) : null;

  const both = list.filter((row) => row.ctr != null && row.avgViewedPct != null);
  // Four videos is the floor: with three, the "median" is just the middle row and
  // every verdict below would be a coin flip dressed up as a diagnosis.
  const enough = both.length >= 4 && medianCtr != null && medianViewedPct != null;

  const groups = [
    {
      key: 'working',
      label: 'Working',
      hint: 'Above-median CTR and above-median retention. Repeat this packaging and this structure.',
    },
    {
      key: 'overpromised',
      label: 'Thumbnail over-promises',
      hint: 'The click is there, the video does not hold it. Same promise, better first 30 seconds — or promise less.',
    },
    {
      key: 'underpackaged',
      label: 'Under-packaged',
      hint: 'People who click stay, almost nobody clicks. New thumbnail and title on these is the cheapest win you have.',
    },
    {
      key: 'rebuild',
      label: 'Rebuild or drop',
      hint: 'Below median on both. Either rework the idea or stop making this kind of video.',
    },
  ];

  const quadrants = enough
    ? groups.map((group) => {
        const members = both.filter((row) => {
          const goodCtr = row.ctr >= medianCtr;
          const goodHold = row.avgViewedPct >= medianViewedPct;
          if (group.key === 'working') return goodCtr && goodHold;
          if (group.key === 'overpromised') return goodCtr && !goodHold;
          if (group.key === 'underpackaged') return !goodCtr && goodHold;
          return !goodCtr && !goodHold;
        });
        return {
          ...group,
          count: members.length,
          rows: members
            .sort((a, b) => (b.impressions ?? 0) - (a.impressions ?? 0))
            .slice(0, 4)
            .map((row) => ({
              id: row.id,
              title: row.title,
              ctr: row.ctr,
              avgViewedPct: row.avgViewedPct,
              impressions: row.impressions,
              impressionsText: row.impressions == null ? '—' : formatCount(row.impressions),
            })),
        };
      })
    : null;

  return {
    sample: list.length,
    impressions,
    impressionsText: formatCount(impressions),
    views,
    viewsText: formatCount(views),
    watchHoursText: watchHours ? formatCount(Math.round(watchHours)) : '—',
    // Weighted, not the average of averages: a video with 40 impressions and a
    // 20% CTR must not move the channel number as much as one with 40,000.
    weightedCtr: impressions ? round((views / impressions) * 100, 2) : null,
    medianCtr,
    medianViewedPct,
    quadrants,
    // The 20 highest-impression uploads with both numbers on one row: that is the
    // list a creator actually works through when they have an hour to spare.
    top: list
      .slice()
      .sort((a, b) => (b.impressions ?? b.views ?? 0) - (a.impressions ?? a.views ?? 0))
      .slice(0, 20)
      .map((row) => ({
        id: row.id,
        title: row.title,
        views: row.views,
        viewsText: row.views == null ? '—' : formatCount(row.views),
        impressions: row.impressions,
        impressionsText: row.impressions == null ? '—' : formatCount(row.impressions),
        ctr: row.ctr,
        avgViewedPct: row.avgViewedPct,
      })),
    blockedReason: enough
      ? null
      : `Needs at least 4 videos with both impressions CTR and average percentage viewed before it can compare packaging with retention. This file has ${both.length}.`,
    note: 'Imported from your own Studio export, so these are real impressions, CTR and retention — not estimates. Verdicts split each video at your channel’s median, which is why they say nothing about other channels.',
  };
}
