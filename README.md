# videoQ

A self-hosted YouTube growth toolkit: channel audits, keyword research, outlier detection,
competitor tracking, an AI packaging studio, and a Chrome overlay that puts the numbers on
youtube.com itself.

**No API keys. No accounts. No quota forms.** videoQ talks to the same public endpoints the
youtube.com website uses (the "Innertube" web API), so it works the moment you start it.

```
start-videoQ.bat  →  Windows: double-click to start the server and open the dashboard
npm start          →  http://localhost:4321
npm run check      →  live integration test (25 checks)
```

On Windows just double-click **`start-videoQ.bat`**: it checks for Node 20+, reuses a copy that is
already running on the port instead of starting a second one, and keeps its window open so the
log stays visible. Closing that window (or Ctrl+C) stops videoQ.

Requires Node.js 20+ (built and tested on Node 24). Zero dependencies.

---

## What's in the box

| Area | What videoQ does |
| --- | --- |
| **Dashboard** | Your channel card (latest upload scorecard), watchlist overview, recent keyword research, best-performing uploads from tracked channels |
| **My Channels** | A roster of every channel you own — not just one. Per-channel audit, uploads/week, median views, growth vs first snapshot, latest-upload scorecard, your own best upload day, keyword gaps. Switch between them without reconnecting anything, and **drag the chips to set the order** (saved server-side, not in the browser) |
| **Discover** | Rising topics, outlier videos and breakout channels for any niche — the three things vidIQ's Research tab is actually built from, with no channel connected |
| **Keyword Research** | Demand / difficulty / opportunity scores, related keyword ladder, live top-10 SERP, bulk compare (6 keywords) |
| **Video Analyzer** | Views/hour, engagement + like rate, outlier multiple vs channel median, title/description/tag scoring with fixes |
| **Channel Audit** | Weighted 0–100 score across 7 signals, letter grade, prioritised fixes, publishing pattern, recent uploads |
| **Competitors** | Side-by-side table: subs, median views, views/video, uploads/week, like rate, audit score, subscriber delta |
| **AI Studio** | Titles, descriptions, tags, video ideas, thumbnail text, and a conversational **Coach** — local Ollama model by default, heuristic playbook when it cannot answer |
| **Trending** | Top uploads in the last 24h / week / month, optionally scoped to a niche |
| **Chrome extension** | Watch-page SEO/VPH panel, search badges + query chip, hover VPH on any thumbnail, channel audit card, thumbnail comparison, YouTube Studio upload optimizer |

### Extension

1. `chrome://extensions` → enable **Developer mode**
2. **Load unpacked** → select the `extension/` folder
3. Keep the videoQ server running, then open any YouTube video / search / channel page

The popup is laid out like a mini dashboard: a **channel strip** at the top (your connected channel,
click to change it), three tabs — **Channel / This page / Keyword** — and a footer of destinations.
The Channel tab shows audit, median views, cadence, Shorts count, the latest upload with its
view-per-hour and top fix, and your keyword gaps. It proxies every request through its service
worker to `http://localhost:4321`, so the page's CSP never blocks it; any localhost port works
because the manifest allows `http://localhost/*`.

**Where it shows up** (each toggle lives in the extension's Options page):

| Surface | What you get | Toggle |
| --- | --- | --- |
| Watch page | SEO score, VPH (+ comparison to the channel's baseline), outlier, engagement, best day, title/description/tag subscores, copyable tags, keyword shortcut, thumbnail preview | `showWatch` |
| Search results | Opportunity chip for the query, `2.4×`-style strength badge per result, hover to enlarge each thumbnail to 480px | `showSearch`, `showThumbCompare` |
| Any video card | Hover stats: views/hour, total views, age, channel | `showBrowse` |
| Channel page | Floating 0–100 audit card with grade, median views, cadence, top fix and one-click track | `showChannel` |
| YouTube Studio | Live **Optimize score** in the upload flow, per-section scores, prioritised suggestions, title score chip, best day to publish | `showStudio` |

Notes on the overlays:

- Views/hour on an upload older than 180 days is labelled **lifetime avg** — it is not current
  velocity, and pretending otherwise is how creators get misled.
- Outlier multiples are capped at `99×+` for display; a viral video on a dormant channel can
  otherwise produce five-digit numbers that mean nothing.
- The Studio optimizer reads the same fields you type into (title, description, tags) and scores
  them with the same engine as the dashboard, so the number in Studio matches the number in
  videoQ. It only appears while an upload/edit form is on screen.
- Change the server URL and toggle any overlay from **Settings** in the popup footer.

---

## How the scores work

These are videoQ's own documented heuristics — **not** vidIQ's proprietary numbers, and not
YouTube's official metrics. Use them to rank relative opportunities.

**Video**

- `VPH = views ÷ hours since publish`
- `engagement rate = (likes + comments) ÷ views × 100`
- `outlier = views ÷ median(views of the channel's recent uploads)`
  - labelled 2×/3×/5×/10× outlier
- Title score penalises length outside 40–70 chars, missing/misplaced keyword, no number;
  rewards power words, a year, a separator.
- Description score checks 200+ chars, chapters, hashtags, links, keyword in the first 150 chars.
- Tag score checks count (8–15 ideal), the 500-char ceiling, keyword as first tag, duplicates.

**Keyword**

- **Demand (0–100)** — from YouTube autocomplete: how many suggestions contain the phrase, the
  exact suggestion's rank, word count (shorter usually means broader), intent markers
  (`how to`, `best`, `vs`), and whether the phrase autocompletes at all.
- **Difficulty (0–100)** — from the live top 10 results: median channel subscribers (0–40),
  median views (0–30), share of uploads under 30 days old (0–10), share from 1M+ channels (0–20).
- **Opportunity** — `demand × (1 − difficulty/100)`, scaled, graded Excellent → Avoid.

**Channel audit (7 signals, 100 points)**

| Signal | Weight | Passes when |
| --- | --- | --- |
| Channel description | 15 | 300+ chars with 5+ meaningful keywords |
| Channel art | 5 | banner detected |
| Upload cadence | 20 | ≥2 videos/week measured across the last 12 uploads |
| Like rate | 20 | median ≥2% (full marks at 4%) |
| Title craft | 15 | median title score ≥75 |
| View consistency | 15 | coefficient of variation ≤1.5 |
| Thumbnail coverage | 10 | every recent upload has a thumbnail |

**Growth** is measured from snapshots videoQ stores each time the watchlist refreshes — deltas
get more meaningful the longer you keep the server on.

---

## AI Studio

**Default: your local Ollama server** at `http://127.0.0.1:11434/v1`, model
`qwen3.8:27b-Q3`. Change it in Settings → AI engine:

- **List models** reads `<endpoint>/api/tags` (Ollama) or `<endpoint>/models` (OpenAI-compatible)
  and fills a dropdown, including parameter size and quantization where the server reports it.
- **Test connection** sends a two-token prompt and reports the real latency or the exact error.
- Temperature, max tokens and timeout are editable; the timeout defaults to 240 s because a 27B
  model loading cold genuinely takes that long.

| Provider | Base URL | Notes |
| --- | --- | --- |
| Ollama (default) | `http://127.0.0.1:11434/v1` | native `/api/chat` is used with thinking off, so a reasoning model answers in seconds instead of 30 |
| OpenAI | `https://api.openai.com/v1` | needs an API key |
| OpenRouter | `https://openrouter.ai/api/v1` | any model slug |
| LM Studio / vLLM | `http://localhost:1234/v1` | any OpenAI-compatible server |

If the endpoint is down, AI Studio still answers: every generator returns which engine ran **and a
visible warning naming the reason** it fell back, instead of silently presenting template output
as model output. The **Coach** tab keeps a short conversation and falls back to a written playbook.

Disable the LLM entirely (Settings → "Use the LLM…") to get instant, deterministic templates.

---

## Your channels — plural, and never OAuth

**Recommendation: use the handle/URL, not OAuth.** In the dashboard, **My Channel → Add
channel** and paste `@yourhandle`, a `youtube.com/channel/UC…` URL, or the bare channel id.
Paste as many as you own: they form a roster with one primary, and the dashboard and the
extension follow whichever one you select. The chips above the workspace are draggable — the
order you leave them in is stored on the server (`POST /api/my-channels/reorder`) so it survives
reloads, other browsers and a cache clear. Reordering never changes which channel is primary.
That is deliberate:

| | Handle / URL (built in) | Google OAuth |
| --- | --- | --- |
| Setup | paste one string | Google Cloud project, OAuth consent screen, client secret, redirect URI |
| Gives you | public stats, own best upload day, outliers, keyword gaps, growth snapshots | all of the above **plus** watch time, retention, impressions CTR, traffic sources, revenue |
| Needs | nothing | verified scopes, quota management, token refresh, a server you keep secure |
| Breaks when | never — it is public data | scopes change, tokens expire, quota runs out |

videoQ stays keyless because the private numbers are only worth the OAuth machinery once the
public numbers are no longer enough. When that day comes, the extension points are already in
place: `store.myChannels` holds the roster, `myChannelOverview()` is the aggregation point, and
the dashboard reads everything from `/api/my-channel/overview?channelId=…`.

### How accurate are the numbers?

Every figure is a public YouTube number, and each one carries its own precision:

| Number | Precision |
| --- | --- |
| Video view counts | **exact** (the player's own counter) |
| Subscriber totals | **rounded by YouTube** ("1.23M") — the dashboard says so next to them |
| Total channel views, joined date, country | only when YouTube serves the About panel; otherwise blank, never guessed |
| Uploads/week, medians, outliers | computed from the last 24 uploads you can see |
| Growth deltas | real, but only as old as your first snapshot |

Nothing is interpolated to look more precise than its source. If a value cannot be read, it is
`null` and the UI shows a dash — that is the whole point of the *accuracy* note in
`/api/my-channel/overview`.

---

## Architecture

```
29 VideoQ/
├── server/
│   ├── index.js     HTTP server, routes, static hosting, CORS
│   ├── yt.js        Innertube client: search, player, next, browse, resolve_url, autocomplete
│   ├── metrics.js   scoring engine (videos, keywords, audit, growth, posting pattern)
│   ├── ai.js        AI Studio (heuristics + optional OpenAI-compatible LLM)
│   └── store.js     JSON store with atomic debounced writes
├── public/          dashboard (vanilla JS SPA, no build step)
├── extension/       Manifest V3 overlay: content.js (youtube.com), studio.js (YouTube Studio),
│                    popup, options, overlay.css — all prefixed `videoq-*` so nothing collides
├── scripts/         smoke-test.js
└── data/store.json  watchlist, snapshots, keyword history, settings
```

Notes on the data layer:

- Requests are cached (5 min search, 10 min video, 30 min channel), rate-limited to 5 concurrent
  calls, and **coalesced**: two widgets asking for the same channel at the same moment make one
  request, not two.
- Long-lived cache entries are **persisted to `data/cache.json`**, so restarting the server does
  not mean re-fetching every channel from YouTube.
- Upstream failures retry with jittered exponential backoff and honour `Retry-After`. A failed
  YouTube call never takes the process down: rejections are logged, not fatal.
- `GET /api/diag` reports cache size, hit rate, network/error counters and a store summary.
- Search filters (sort by views, upload window) are encoded as protobuf `params`, so "fast movers"
  is a real filtered search rather than a scraped guess.
- YouTube's own trending feed rejects anonymous web clients (`browse FEtrending` → 400), so
  **Trending** ranks uploads in a window by view count instead — same signal, honest label.

---

## Coverage vs vidIQ

Implemented here: keyword research + inspector, VPH/outlier overlays, channel audit, competitor
tracking, AI title/description/tag/idea/thumbnail-text generation, a conversational Coach,
optimizer-style scoring, best-effort posting-time pattern, a multi-channel workspace,
extension overlays on watch/search/channel pages plus a dashboard-style popup, and a **Discover**
view covering the three signals vidIQ's Research tab is built from (rising topics, outlier videos,
breakout channels) — all of it without a connected channel.

See [`VIDIQ-MAP.md`](VIDIQ-MAP.md) for the route-by-route map of the real vidIQ app, which parts
of it are gated behind connecting a channel, and exactly which numbers can and cannot be
reproduced from public data.

Not included, because they need something videoQ deliberately avoids — OAuth to your channel or
paid third-party data:

- Your own real-time analytics: watch time, retention curves, traffic sources, subscribers gained
  (requires YouTube Analytics API + OAuth — see “Connecting your channel” above)
- Daily Ideas personalised to *your* channel history (requires your channel's private data)
- Shorts clipping / video remixing, thumbnail image *editor*, script writer, Instagram + TikTok
- Achievements, trend alert notifications, scorecard emails
- Accurate search *volume* (no one gets this free; videoQ's demand score is an autocomplete proxy)

Those are the natural next steps if you connect Google OAuth with the YouTube Data + Analytics APIs.

---

## Legal / etiquette

videoQ reads public YouTube data as an anonymous web client, at human-ish rates, with caching.
Use it for your own research. Don't republish YouTube data at scale, don't resell it, and respect
YouTube's Terms of Service — you are responsible for how you run it.

Not affiliated with YouTube or vidIQ.
