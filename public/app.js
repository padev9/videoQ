/* videoQ dashboard — vanilla ES modules, no build step. */

const view = document.getElementById('view');
const toastEl = document.getElementById('toast');
const state = { settings: null, lastChannel: null };

/* ------------------------------------------------------------------ */
/* utilities                                                           */
/* ------------------------------------------------------------------ */

const esc = (value) =>
  String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

const fmt = {
  count(n) {
    if (n == null || Number.isNaN(n)) return '—';
    if (n >= 1e9) return `${(n / 1e9).toFixed(1).replace(/\.0$/, '')}B`;
    if (n >= 1e6) return `${(n / 1e6).toFixed(1).replace(/\.0$/, '')}M`;
    if (n >= 1e3) return `${(n / 1e3).toFixed(1).replace(/\.0$/, '')}K`;
    return String(Math.round(n));
  },
  num(n) {
    return n == null || Number.isNaN(n) ? '—' : Math.round(n).toLocaleString('en-US');
  },
  pct(n, digits = 2) {
    return n == null || Number.isNaN(n) ? '—' : `${n.toFixed(digits).replace(/\.?0+$/, '')}%`;
  },
  money(n) {
    return `$${fmt.count(n)}`;
  },
  date(iso) {
    if (!iso) return '—';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '—';
    return d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
  },
  ago(iso) {
    if (!iso) return '—';
    const diff = Date.now() - Date.parse(iso);
    if (Number.isNaN(diff)) return '—';
    const days = diff / 86_400_000;
    if (days < 1) return `${Math.max(1, Math.round(diff / 3_600_000))}h ago`;
    if (days < 30) return `${Math.round(days)}d ago`;
    if (days < 365) return `${Math.round(days / 30)}mo ago`;
    return `${(days / 365).toFixed(1)}y ago`;
  },
  duration(seconds) {
    if (!seconds) return '—';
    const h = Math.floor(seconds / 3600);
    const m = Math.floor((seconds % 3600) / 60);
    const s = seconds % 60;
    return h ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
  },
};

function toast(message, kind = '') {
  toastEl.textContent = message;
  toastEl.className = `toast show ${kind}`;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => { toastEl.className = 'toast'; }, 3600);
}

async function api(path, { method = 'GET', body } = {}) {
  const res = await fetch(path, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  let payload = null;
  try { payload = await res.json(); } catch { payload = {}; }
  if (!res.ok) throw new Error(payload.error || `Request failed (${res.status})`);
  return payload;
}

const scoreClass = (value) => (value >= 70 ? 'good' : value >= 45 ? 'warn' : 'bad');
// A single mega-viral upload against a dormant channel can produce five-digit
// multiples; cap the display so tables stay readable.
const outlierText = (value) => (value == null ? '—' : value > 99 ? '99×+' : `${value}×`);
const scoreColor = (value) => (value >= 70 ? 'var(--good)' : value >= 45 ? 'var(--warn)' : 'var(--bad)');
// Views/hour reads better as a rounded integer below 1K, and compact above it.
// A slow upload genuinely earns under one view an hour — showing "0" for that
// reads as broken, so say "<1" instead of pretending it is nothing.
const vphText = (video) => {
  if (video?.vph == null) return '—';
  if (video.vph >= 1000) return fmt.count(video.vph);
  if (video.vph > 0 && video.vph < 1) return '<1';
  return String(Math.round(video.vph));
};

function ring(value, label, { small = false } = {}) {
  const v = Math.max(0, Math.min(100, Number(value) || 0));
  return `
    <div class="ring ${small ? 'small' : ''}">
      <div class="circle" style="--val:${v};--col:${scoreColor(v)}"><span>${Math.round(v)}</span></div>
      <div class="cap">${esc(label)}</div>
    </div>`;
}

function metric(label, value, sub = '', tone = '') {
  return `<div class="metric ${tone}"><div class="k">${esc(label)}</div><div class="v">${esc(value)}</div>${sub ? `<div class="s">${esc(sub)}</div>` : ''}</div>`;
}

function loading(rows = 3) {
  view.innerHTML = `<div class="stack">${Array.from({ length: rows }, (_, i) => `<div class="skeleton" style="height:${i === 0 ? 96 : 64}px"></div>`).join('')}</div>`;
}

function emptyState(title, text, cta = '') {
  return `<div class="empty"><h3>${esc(title)}</h3><p>${esc(text)}</p>${cta ? `<div class="row" style="justify-content:center;margin-top:14px">${cta}</div>` : ''}</div>`;
}

const thumbUrl = (video) =>
  video.thumbnail || (video.id ? `https://i.ytimg.com/vi/${video.id}/mqdefault.jpg` : '');

const videoIdOf = (text) => {
  const raw = String(text || '').trim();
  if (/^[\w-]{11}$/.test(raw)) return raw;
  const m = raw.match(/[?&]v=([\w-]{11})/) || raw.match(/youtu\.be\/([\w-]{11})/) || raw.match(/\/(?:shorts|embed|live)\/([\w-]{11})/);
  return m ? m[1] : '';
};

/* ------------------------------------------------------------------ */
/* dashboard                                                           */
/* ------------------------------------------------------------------ */

async function renderDashboard() {
  loading();
  const [tracked, history, competitorData] = await Promise.all([
    api('/api/track/channels').catch(() => ({ channels: [] })),
    api('/api/history').catch(() => ({ keywords: [] })),
    api('/api/competitors').catch(() => ({ competitors: [] })),
  ]);
  const competitors = competitorData.competitors || [];
  const mine = await api('/api/my-channel/overview').catch(() => null);

  const bestRecent = competitors
    .flatMap((c) => (c.bestRecent || []).map((v) => ({ ...v, channel: c.title })))
    .sort((a, b) => (b.views || 0) - (a.views || 0))
    .slice(0, 5);

  view.innerHTML = `
    <div class="page-head">
      <div>
        <h1 class="page-title">Grow with numbers, not vibes.</h1>
        <p class="page-sub">Look up a channel, score a keyword, audit an upload. videoQ pulls live YouTube data over the public web API — no keys, no quota forms, nothing to pay for.</p>
      </div>
      <div class="row">
        <a class="btn" href="#/keyword">Research a keyword</a>
        <a class="btn ghost" href="#/ai">Open AI Studio</a>
      </div>
    </div>

    ${myChannelHero(mine)}

    <div class="grid c4" style="margin-bottom:16px">
      ${metric('Tracked channels', String(tracked.channels.length), 'competitor watchlist')}
      ${metric('Keywords scored', String(history.keywords.length), 'stored locally')}
      ${metric('AI engine', state.settings?.llmConfigured ? 'LLM' : 'Heuristic', state.settings?.llmConfigured ? state.settings.llm.model : 'no key needed')}
      ${metric('Data source', 'Innertube', 'live YouTube web API')}
    </div>

    <div class="grid c2">
      <section class="card">
        <div class="card-head">
          <div><h2 class="card-title">Add a channel to your watchlist</h2><p class="card-sub">Track growth, cadence and outliers against channels in your niche.</p></div>
        </div>
        <form class="row" id="quickTrack">
          <input class="input" name="input" placeholder="@handle, channel URL or UC… id" style="flex:1;min-width:220px" required />
          <button class="btn" type="submit">Track</button>
        </form>
        <div style="margin-top:14px" class="chips">
          ${(tracked.channels || []).slice(0, 8).map((c) => `
            <span class="chip">
              <a href="#/channel?input=${encodeURIComponent(c.id)}">${esc(c.title)}</a>
              <button data-untrack="${esc(c.id)}" title="Remove">×</button>
            </span>`).join('') || '<span class="dim tiny">Nothing tracked yet.</span>'}
        </div>
      </section>

      <section class="card">
        <div class="card-head">
          <div><h2 class="card-title">Recent keyword research</h2><p class="card-sub">Click any keyword to re-score it.</p></div>
          <a class="btn ghost small" href="#/keyword">New</a>
        </div>
        <div>
          ${(history.keywords || []).slice(0, 7).map((k) => `
            <a class="kw-row" href="#/keyword?q=${encodeURIComponent(k.keyword)}">
              <span class="q truncate">${esc(k.keyword)}</span>
              <span class="pill ${scoreClass(k.score)}">${k.score ?? '—'}</span>
            </a>`).join('') || `<p class="dim tiny" style="margin:0">No keywords scored yet.</p>`}
        </div>
      </section>
    </div>

    <section class="card" style="margin-top:16px">
      <div class="card-head">
        <div><h2 class="card-title">What's working for the channels you track</h2><p class="card-sub">Their best recent uploads, highest views first.</p></div>
        <a class="btn ghost small" href="#/competitors">All competitors</a>
      </div>
      ${bestRecent.length
        ? `<div class="table-wrap"><table class="table"><thead><tr><th>Video</th><th class="num">Views</th><th>Outlier</th><th>Published</th></tr></thead><tbody>
            ${bestRecent.map((v) => `
              <tr>
                <td>
                  <div class="vid-card">
                    <img src="${esc(thumbUrl(v))}" alt="" loading="lazy" />
                    <div style="min-width:0">
                      <a class="t" href="#/video?id=${esc(v.id)}">${esc(v.title)}</a>
                      <div class="m">${esc(v.channel || '')}</div>
                    </div>
                  </div>
                </td>
                <td class="num">${esc(v.viewsText || fmt.count(v.views))}</td>
                <td>${v.outlier ? `<span class="pill ${v.outlier >= 2 ? 'good' : ''}">${outlierText(v.outlier)}</span>` : '<span class="dim">—</span>'}</td>
                <td class="dim tiny">${esc(v.publishedText || fmt.ago(v.publishedAt))}</td>
              </tr>`).join('')}
          </tbody></table></div>`
        : emptyState('No competitor uploads yet', 'Track a channel above and videoQ will surface their outliers here.', '<a class="btn ghost" href="#/competitors">Set up competitors</a>')}
    </section>
  `;

  document.getElementById('myChannelForm')?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const input = event.target.input.value.trim();
    if (!input) return;
    try {
      await api('/api/my-channel', { method: 'POST', body: { input } });
      toast('Channel connected');
      renderDashboard();
    } catch (err) { toast(err.message, 'bad'); }
  });

  document.getElementById('quickTrack').addEventListener('submit', async (event) => {
    event.preventDefault();
    const input = event.target.input.value.trim();
    if (!input) return;
    try {
      const { info } = await api('/api/track/channels', { method: 'POST', body: { input } });
      toast(`Tracking ${info.title}`);
      location.hash = `#/channel?input=${encodeURIComponent(info.id)}`;
    } catch (err) {
      toast(err.message, 'bad');
    }
  });

  view.querySelectorAll('[data-untrack]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      await api(`/api/track/channels/${encodeURIComponent(btn.dataset.untrack)}`, { method: 'DELETE' });
      toast('Removed from watchlist');
      renderDashboard();
    });
  });
}

/* ------------------------------------------------------------------ */
/* channel report                                                      */
/* ------------------------------------------------------------------ */

async function renderChannel(params) {
  const input = params.get('input') || params.get('id') || '';
  view.innerHTML = `
    <div class="page-head">
      <div>
        <h1 class="page-title">Channel audit</h1>
        <p class="page-sub">Full channel read: growth signals, cadence, engagement, outlier detection and a weighted 0–100 audit with fixes.</p>
      </div>
    </div>
    <form class="row" id="channelForm" style="margin-bottom:18px">
      <input class="input" name="input" value="${esc(input)}" placeholder="@handle, https://youtube.com/@who, or UC…" style="flex:1;min-width:260px" required />
      <button class="btn" type="submit">Audit channel</button>
    </form>
    <div id="channelBody">${input ? '' : emptyState('Audit any channel', 'Paste a channel URL or @handle above to get the full breakdown.', '<a class="btn ghost" href="#/trending">Browse trending instead</a>')}</div>
  `;

  document.getElementById('channelForm').addEventListener('submit', async (event) => {
    event.preventDefault();
    const value = event.target.input.value.trim();
    if (value) location.hash = `#/channel?input=${encodeURIComponent(value)}`;
  });

  if (!input) return;

  const body = document.getElementById('channelBody');
  body.innerHTML = `<div class="stack">${'<div class="skeleton" style="height:120px"></div>'.repeat(3)}</div>`;

  let data;
  try {
    data = await api(`/api/channel?input=${encodeURIComponent(input)}`);
  } catch (err) {
    body.innerHTML = emptyState('Could not load that channel', err.message);
    return;
  }
  state.lastChannel = data;
  const { channel, videos, audit, pattern, growth, tracked, stats } = data;

  const totalViewsText = channel.totalViewsText || (channel.totalViews ? fmt.num(channel.totalViews) : '—');

  body.innerHTML = `
    <section class="card pad-lg" style="margin-bottom:16px">
      <div class="spread" style="align-items:flex-start;flex-wrap:wrap">
        <div class="row" style="gap:14px;align-items:center">
          <img class="avatar lg" src="${esc(channel.avatar)}" alt="" />
          <div>
            <h2 style="margin:0;font-size:21px;letter-spacing:-0.4px">${esc(channel.title)}</h2>
            <div class="row tiny dim" style="gap:10px;margin-top:4px">
              ${channel.handle ? `<span>${esc(channel.handle)}</span>` : ''}
              ${channel.country ? `<span>· ${esc(channel.country)}</span>` : ''}
              ${channel.joinedText ? `<span>· ${esc(channel.joinedText)}</span>` : ''}
              <a class="pill info" href="${esc(channel.url)}" target="_blank" rel="noopener">YouTube ↗</a>
            </div>
          </div>
        </div>
        <div class="row">
          <button class="btn ${tracked ? 'ghost' : ''}" id="trackBtn">${tracked ? 'In watchlist ✓' : 'Track channel'}</button>
          <a class="btn ghost" href="#/video?q=${encodeURIComponent(channel.title)}">Analyze a video</a>
        </div>
      </div>

      <div class="grid c4" style="margin-top:18px">
        ${metric('Subscribers', channel.subscribersText || fmt.count(channel.subscribers), `${channel.videosCountText || fmt.count(channel.videosCount)} uploads`)}
        ${metric('Total views', totalViewsText, channel.viewsPerVideo ? `${fmt.count(channel.viewsPerVideo)} per video` : '')}
        ${metric('Median recent views', fmt.count(stats.medianViews), 'last 30 uploads')}
        ${metric('Upload cadence', audit.videosPerWeek == null ? '—' : `${audit.videosPerWeek}/wk`, pattern.bestDay ? `publishes most on ${pattern.bestDay}` : '')}
      </div>
    </section>

    <div class="grid" style="grid-template-columns:minmax(0,1.1fr) minmax(0,1fr);margin-bottom:16px">
      <section class="card">
        <div class="card-head">
          <div><h2 class="card-title">Audit score</h2><p class="card-sub">Weighted across 7 signals. Fixes are ordered by impact.</p></div>
          <div class="grade ${String(audit.grade).toLowerCase()}">${esc(audit.grade)}</div>
        </div>
        <div class="row" style="gap:18px;margin-bottom:14px">
          ${ring(audit.score, 'score')}
          <div style="flex:1;min-width:180px">
            ${audit.checks.map((c) => `
              <div style="margin-bottom:9px">
                <div class="spread tiny" style="margin-bottom:3px"><span class="muted">${esc(c.name)}</span><span class="dim mono">${c.earned}/${c.weight}</span></div>
                <div class="bar ${c.status === 'pass' ? 'good' : c.status === 'warn' ? 'warn' : ''}"><i style="width:${Math.round((c.earned / c.weight) * 100)}%"></i></div>
              </div>`).join('')}
          </div>
        </div>
        ${audit.topFixes.length
          ? `<div class="stack" style="gap:8px">${audit.topFixes.map((f) => `<div class="note"><strong>${esc(f.name)}:</strong> ${esc(f.fix)}</div>`).join('')}</div>`
          : `<div class="note">Nothing urgent. Keep the cadence and titles consistent.</div>`}
      </section>

      <section class="card">
        <div class="card-head">
          <div><h2 class="card-title">Checklist detail</h2><p class="card-sub">Every signal, with the evidence behind it.</p></div>
        </div>
        ${audit.checks.map((c) => `
          <div class="check ${c.status}">
            <span class="ico">${c.status === 'pass' ? '✓' : c.status === 'warn' ? '!' : '×'}</span>
            <div>
              <div class="name">${esc(c.name)}</div>
              <div class="detail">${esc(c.detail)}</div>
              ${c.fix ? `<div class="fix">→ ${esc(c.fix)}</div>` : ''}
            </div>
            <span class="pts">${c.earned}/${c.weight}</span>
          </div>`).join('')}
      </section>
    </div>

    <div class="grid c2" style="margin-bottom:16px">
      <section class="card">
        <div class="card-head"><div><h2 class="card-title">Publishing pattern</h2><p class="card-sub">Which weekdays this channel ships on (last 30 uploads).</p></div></div>
        <div class="bars">
          ${pattern.days.map((d) => `<div title="${esc(d.name)}: ${d.count}">
            <i style="height:${d.count ? Math.max(8, (d.count / Math.max(1, ...pattern.days.map((x) => x.count))) * 64) : 2}px"></i>
            <span>${d.name.slice(0, 1)}</span>
          </div>`).join('')}
        </div>
        <p class="tiny dim" style="margin:10px 0 0">${pattern.datedVideos} of the recent uploads had a parseable publish date.</p>
      </section>

      <section class="card">
        <div class="card-head"><div><h2 class="card-title">Channel keywords</h2><p class="card-sub">Terms the channel itself uses in its description.</p></div></div>
        ${channel.keywords?.length
          ? `<div class="chips">${channel.keywords.slice(0, 18).map((k) => `<span class="chip">${esc(k)}</span>`).join('')}</div>`
          : `<p class="dim tiny" style="margin:0">No channel keywords set. Add them in YouTube Studio → Customization → Basic info.</p>`}
        ${channel.description ? `<p class="tiny muted" style="margin:14px 0 0;max-height:96px;overflow:hidden">${esc(channel.description)}</p>` : ''}
        ${growth ? `<div class="note" style="margin-top:12px">Tracked since ${fmt.date(growth.since)} · ${growth.subscribersDelta == null ? 'subscriber delta unavailable' : `${growth.subscribersDelta >= 0 ? '+' : ''}${fmt.num(growth.subscribersDelta)} subs`}${growth.perDay != null ? ` (${growth.perDay}/day)` : ''}.</div>` : ''}
      </section>
    </div>

    <section class="card">
      <div class="card-head">
        <div><h2 class="card-title">Recent uploads</h2><p class="card-sub">Outlier = views ÷ channel median of the last 30 uploads.</p></div>
        <span class="pill">${videos.length} videos</span>
      </div>
      ${videos.length ? `
      <div class="table-wrap"><table class="table">
        <thead><tr><th>Video</th><th class="num">Views</th><th class="num">VPH</th><th>Outlier</th><th>Published</th><th></th></tr></thead>
        <tbody>
          ${videos.map((v) => {
            const vph = v.views && v.ageDays != null && v.ageDays > 0 ? v.views / (v.ageDays * 24) : null;
            return `<tr>
              <td>
                <div class="vid-card">
                  <img src="${esc(thumbUrl(v))}" alt="" loading="lazy" />
                  <div style="min-width:0">
                    <a class="t" href="#/video?id=${esc(v.id)}">${esc(v.title)}</a>
                    <div class="m">${esc(v.durationText || fmt.duration(v.durationSeconds))}${v.isShort ? ' · Short' : ''}</div>
                  </div>
                </div>
              </td>
              <td class="num">${esc(v.viewsText || fmt.count(v.views))}</td>
              <td class="num dim">${vph ? fmt.count(vph) : '—'}</td>
              <td>${v.outlier ? `<span class="pill ${v.outlier >= 2 ? 'good' : v.outlier < 0.5 ? 'bad' : ''}">${outlierText(v.outlier)}</span>` : '<span class="dim">—</span>'}</td>
              <td class="dim tiny">${esc(v.publishedText || fmt.ago(v.publishedAt))}</td>
              <td><a class="copy" href="${esc(`https://www.youtube.com/watch?v=${v.id}`)}" target="_blank" rel="noopener">open</a></td>
            </tr>`;
          }).join('')}
        </tbody>
      </table></div>` : emptyState('No public uploads found', 'This channel may have its video tab empty or hidden.')}
    </section>
  `;

  const trackBtn = document.getElementById('trackBtn');
  trackBtn?.addEventListener('click', async () => {
    try {
      if (tracked) {
        await api(`/api/track/channels/${encodeURIComponent(channel.id)}`, { method: 'DELETE' });
        toast('Removed from watchlist');
      } else {
        await api('/api/track/channels', { method: 'POST', body: { id: channel.id } });
        toast(`Tracking ${channel.title}`);
      }
      renderChannel(params);
    } catch (err) {
      toast(err.message, 'bad');
    }
  });
}

/* ------------------------------------------------------------------ */
/* video analyzer                                                      */
/* ------------------------------------------------------------------ */

async function renderVideo(params) {
  const input = params.get('id') || params.get('q') || '';
  view.innerHTML = `
    <div class="page-head">
      <div>
        <h1 class="page-title">Video analyzer</h1>
        <p class="page-sub">Views per hour, engagement, outlier multiple against the channel's own baseline, plus packaging checks for the title, description and tags.</p>
      </div>
    </div>
    <form class="row" id="videoForm" style="margin-bottom:18px">
      <input class="input" name="input" value="${esc(input)}" placeholder="Paste a YouTube link or video ID" style="flex:1;min-width:260px" required />
      <button class="btn" type="submit">Analyze</button>
    </form>
    <div id="videoBody">${input ? '' : emptyState('Analyze any video', 'Paste a link above. No login, no API key.', '<a class="btn ghost" href="#/trending">Find something trending</a>')}</div>
  `;

  document.getElementById('videoForm').addEventListener('submit', (event) => {
    event.preventDefault();
    const value = event.target.input.value.trim();
    const id = videoIdOf(value);
    location.hash = `#/video?id=${encodeURIComponent(id || value)}`;
  });

  if (!input) return;

  const body = document.getElementById('videoBody');
  body.innerHTML = `<div class="stack">${'<div class="skeleton" style="height:120px"></div>'.repeat(2)}</div>`;

  let data;
  try {
    data = await api(`/api/video?id=${encodeURIComponent(input)}`);
  } catch (err) {
    body.innerHTML = emptyState('Could not analyze that video', err.message);
    return;
  }

  const { video, metrics, channel } = data;
  const checks = [
    { name: 'Title', score: metrics.title.score, items: metrics.title.issues, wins: metrics.title.wins, detail: `${metrics.title.length} characters` },
    { name: 'Description', score: metrics.description.score, items: metrics.description.issues, wins: metrics.description.wins, detail: `${metrics.description.length} characters · ${metrics.description.chapterCount} chapters` },
    { name: 'Tags', score: metrics.tags.score, items: metrics.tags.issues, wins: metrics.tags.wins, detail: `${metrics.tags.count} tags · ${metrics.tags.totalChars} chars` },
  ];

  body.innerHTML = `
    <div class="grid" style="grid-template-columns:minmax(0,1.4fr) minmax(0,1fr);gap:16px;margin-bottom:16px">
      <section class="card pad-lg">
        <div class="row" style="gap:16px;align-items:flex-start;flex-wrap:nowrap">
          <img src="${esc(video.thumbnail)}" alt="" style="width:220px;aspect-ratio:16/9;object-fit:cover;border-radius:10px;flex:none" />
          <div style="min-width:0">
            <h2 style="margin:0 0 6px;font-size:18px;line-height:1.3;letter-spacing:-0.3px">${esc(video.title)}</h2>
            <div class="row tiny dim" style="gap:8px">
              <a href="#/channel?input=${encodeURIComponent(video.channel.id)}">${esc(video.channel.name)}</a>
              ${channel?.subscribersText ? `<span class="pill">${esc(channel.subscribersText)}</span>` : ''}
              <span>${esc(video.publishedText || fmt.date(video.publishedAt))}</span>
              <span>${esc(fmt.duration(video.durationSeconds))}</span>
            </div>
            <div class="row" style="margin-top:12px">
              <a class="btn ghost small" href="#/keyword?q=${encodeURIComponent((video.title || '').split(/[|:\-–]/)[0].trim().slice(0, 60))}">Research this keyword</a>
              <a class="btn ghost small" href="https://www.youtube.com/watch?v=${esc(video.id)}" target="_blank" rel="noopener">Watch on YouTube</a>
            </div>
          </div>
        </div>
      </section>

      <section class="card">
        <div class="card-head"><div><h2 class="card-title">Performance</h2><p class="card-sub">Against ${channel ? `@${esc(channel.handle || channel.title)}` : 'this channel'}</p></div></div>
        <div class="row" style="gap:16px;justify-content:space-between">
          ${ring(metrics.outlier ? Math.min(100, Math.round((metrics.outlier / 5) * 100)) : 0, 'outlier index', { small: true })}
          <div style="flex:1">
            <div class="spread" style="margin-bottom:6px"><span class="tiny muted">This video</span><span class="tiny mono">${fmt.count(metrics.views)} views</span></div>
            <div class="spread" style="margin-bottom:6px"><span class="tiny muted">Channel baseline</span><span class="tiny mono">${fmt.count(metrics.baselineViews)}</span></div>
            <div class="spread"><span class="tiny muted">Multiple</span><span class="pill ${metrics.outlier >= 2 ? 'good' : metrics.outlier && metrics.outlier < 0.6 ? 'bad' : ''}">${metrics.outlierLabel}</span></div>
          </div>
        </div>
      </section>
    </div>

    <div class="grid c4" style="margin-bottom:16px">
      ${metric('Views per hour', metrics.vphText, metrics.ageHours != null ? `${fmt.count(metrics.ageHours)}h old` : 'publish date unknown')}
      ${metric('Engagement rate', metrics.engagementRate == null ? '—' : fmt.pct(metrics.engagementRate), `${fmt.count(video.likes)} likes · ${fmt.count(video.comments)} comments`)}
      ${metric('Like rate', metrics.likeRate == null ? '—' : fmt.pct(metrics.likeRate), metrics.likeRate >= 4 ? 'healthy' : 'target 4%+')}
      ${metric('Outlier multiple', outlierText(metrics.outlier), metrics.vphIsLifetime ? 'lifetime views/hour' : metrics.outlierLabel)}
    </div>

    <div class="grid c3" style="margin-bottom:16px">
      ${checks.map((c) => `
        <section class="card">
          <div class="card-head" style="margin-bottom:10px">
            <div><h2 class="card-title">${esc(c.name)}</h2><p class="card-sub">${esc(c.detail)}</p></div>
            ${ring(c.score, 'score', { small: true })}
          </div>
          ${c.wins?.length ? `<ul class="list-plain">${c.wins.map((w) => `<li><span style="color:var(--good)">✓</span><span>${esc(w)}</span></li>`).join('')}</ul>` : ''}
          ${c.items?.length ? `<ul class="list-plain">${c.items.map((w) => `<li><span style="color:var(--warn)">!</span><span>${esc(w)}</span></li>`).join('')}</ul>` : ''}
        </section>`).join('')}
    </div>

    <div class="grid c2">
      <section class="card">
        <div class="card-head"><div><h2 class="card-title">Description</h2><p class="card-sub">First 150 characters drive search snippets.</p></div></div>
        <p class="tiny muted" style="white-space:pre-wrap;max-height:260px;overflow:auto;margin:0">${esc(video.description || 'No description.')}</p>
      </section>
      <section class="card">
        <div class="card-head"><div><h2 class="card-title">Tags</h2><p class="card-sub">${metrics.tags.count} tags · ${metrics.tags.totalChars}/500 characters</p></div></div>
        ${metrics.tags.list.length
          ? `<div class="chips">${metrics.tags.list.map((t) => `<span class="chip">${esc(t)}</span>`).join('')}</div>`
          : '<p class="dim tiny" style="margin:0">No tags set on this upload.</p>'}
        ${metrics.description.topKeywords.length ? `<h3 class="label" style="margin-top:16px">Top description terms</h3><div class="chips">${metrics.description.topKeywords.map((k) => `<span class="chip">${esc(k.word)} ×${k.count}</span>`).join('')}</div>` : ''}
      </section>
    </div>
  `;
}

/* ------------------------------------------------------------------ */
/* keyword research                                                    */
/* ------------------------------------------------------------------ */

async function renderKeyword(params) {
  const initial = params.get('q') || '';
  view.innerHTML = `
    <div class="page-head">
      <div>
        <h1 class="page-title">Keyword research</h1>
        <p class="page-sub">videoQ scores demand from YouTube autocomplete and difficulty from the top 10 results (channel size, view counts, freshness). Opportunity = demand adjusted by how beatable the SERP is.</p>
      </div>
      <button class="btn ghost" id="bulkToggle">Compare keywords</button>
    </div>

    <section class="card" style="margin-bottom:16px">
      <form class="row" id="kwForm">
        <input class="input" name="q" value="${esc(initial)}" placeholder="e.g. ai video editing tutorial" style="flex:1;min-width:240px" required />
        <select class="select" name="region" style="width:120px">
          ${['US', 'GB', 'CA', 'AU', 'IN', 'DE', 'FR', 'ES', 'BR', 'MX', 'JP', 'KR', 'NG', 'ZA', 'AE', 'TR'].map((r) => `<option ${state.settings?.region === r ? 'selected' : ''}>${r}</option>`).join('')}
        </select>
        <button class="btn" type="submit">Score keyword</button>
      </form>
      <div id="bulkBox" style="display:none;margin-top:14px">
        <label class="label">Up to 6 keywords, one per line</label>
        <textarea class="textarea" id="bulkInput" placeholder="ai video editing&#10;best microphone for youtube&#10;how to grow a youtube channel"></textarea>
        <div class="row" style="margin-top:10px"><button class="btn small" id="bulkRun">Score all</button></div>
        <div id="bulkResults" style="margin-top:14px"></div>
      </div>
    </section>

    <div id="kwBody">${initial ? '' : emptyState('Start with a keyword', 'Type a topic above. videoQ pulls live autocomplete plus the real top results, then scores the opportunity.', '<a class="btn ghost" href="#/trending">See what is trending</a>')}</div>
  `;

  const body = document.getElementById('kwBody');
  const form = document.getElementById('kwForm');

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const q = form.q.value.trim();
    if (q) location.hash = `#/keyword?q=${encodeURIComponent(q)}`;
  });

  document.getElementById('bulkToggle').addEventListener('click', () => {
    const box = document.getElementById('bulkBox');
    box.style.display = box.style.display === 'none' ? 'block' : 'none';
  });

  document.getElementById('bulkRun').addEventListener('click', async () => {
    const keywords = document.getElementById('bulkInput').value.split('\n').map((s) => s.trim()).filter(Boolean).slice(0, 6);
    if (!keywords.length) return toast('Add at least one keyword', 'bad');
    const out = document.getElementById('bulkResults');
    out.innerHTML = '<div class="skeleton" style="height:80px"></div>';
    try {
      const data = await api('/api/keywords', { method: 'POST', body: { keywords } });
      out.innerHTML = `
        <div class="table-wrap"><table class="table">
          <thead><tr><th>Keyword</th><th class="num">Volume</th><th class="num">Difficulty</th><th class="num">Opportunity</th><th>Grade</th></tr></thead>
          <tbody>${data.results.map((r) => r.error
            ? `<tr><td>${esc(r.keyword)}</td><td colspan="4" class="dim tiny">${esc(r.error)}</td></tr>`
            : `<tr>
                <td><a href="#/keyword?q=${encodeURIComponent(r.keyword)}">${esc(r.keyword)}</a></td>
                <td class="num">${r.volume}</td>
                <td class="num">${r.difficulty}</td>
                <td class="num"><span class="pill ${scoreClass(r.opportunity)}">${r.opportunity}</span></td>
                <td class="tiny muted">${esc(r.grade)}</td>
              </tr>`).join('')}
          </tbody>
        </table></div>`;
    } catch (err) {
      out.innerHTML = `<p class="tiny" style="color:var(--bad)">${esc(err.message)}</p>`;
    }
  });

  if (!initial) return;

  body.innerHTML = `<div class="stack">${'<div class="skeleton" style="height:130px"></div>'.repeat(2)}</div>`;
  let report;
  try {
    report = await api(`/api/keyword?q=${encodeURIComponent(initial)}&region=${encodeURIComponent(state.settings?.region || 'US')}`);
  } catch (err) {
    body.innerHTML = emptyState('Could not score that keyword', err.message);
    return;
  }

  body.innerHTML = keywordReportHTML(report);
  bindRelated(body);

  function bindRelated(root) {
    root.querySelectorAll('[data-kw]').forEach((node) => {
      node.addEventListener('click', () => {
        location.hash = `#/keyword?q=${encodeURIComponent(node.dataset.kw)}`;
      });
    });
  }
}

function keywordReportHTML(r) {
  return `
    <div class="grid" style="grid-template-columns:minmax(0,1fr) minmax(0,1.2fr);gap:16px;margin-bottom:16px">
      <section class="card pad-lg">
        <div class="spread" style="align-items:flex-start">
          <div><h2 style="margin:0;font-size:19px;letter-spacing:-0.3px">${esc(r.keyword)}</h2>
          <p class="card-sub" style="margin-top:4px">Volume ${r.volume} · Difficulty ${r.difficulty}</p></div>
          <span class="pill ${scoreClass(r.opportunity)}">${esc(r.grade)}</span>
        </div>
        <div class="row" style="justify-content:space-around;margin:18px 0 6px">
          ${ring(r.volume, 'demand')}
          ${ring(r.difficulty, 'difficulty')}
          ${ring(r.opportunity, 'opportunity')}
        </div>
        <div class="note" style="margin-top:12px">${esc(
          r.opportunity >= 55
            ? 'Winnable. The top results are not all mega-channels — publish a stronger version of the best-ranking video.'
            : r.difficulty >= 70
              ? 'Crowded SERP. Either go long-tail or take a sharply different angle.'
              : 'Low demand. Use it as a supporting keyword inside a bigger video.',
        )}</div>
      </section>

      <section class="card">
        <div class="card-head"><div><h2 class="card-title">Why this score</h2><p class="card-sub">Demand signals come from autocomplete; difficulty from the live top results.</p></div></div>
        <div class="grid c2" style="gap:16px">
          <div>
            <h3 class="label">Demand signals</h3>
            <ul class="list-plain">${r.signals.volume.map((s) => `<li><span class="muted">${esc(s.label)}</span><span style="margin-left:auto" class="mono tiny">${esc(s.value)}</span></li>`).join('')}</ul>
          </div>
          <div>
            <h3 class="label">Difficulty signals</h3>
            <ul class="list-plain">${r.signals.difficulty.map((s) => `<li><span class="muted">${esc(s.label)}</span><span style="margin-left:auto" class="mono tiny">${esc(s.value)}</span></li>`).join('')}</ul>
          </div>
        </div>
      </section>
    </div>

    <div class="grid c2">
      <section class="card">
        <div class="card-head"><div><h2 class="card-title">Related keywords</h2><p class="card-sub">Click to score. Length shown is the autocomplete demand proxy.</p></div></div>
        <div style="max-height:420px;overflow:auto">
          ${r.related.length ? r.related.map((k) => `
            <div class="kw-row" data-kw="${esc(k.keyword)}">
              <span class="q truncate">${esc(k.keyword)}</span>
              <div class="mini-bar"><div class="bar"><i style="width:${k.volume}%"></i></div></div>
              <span class="v">${k.volume}</span>
            </div>`).join('') : '<p class="dim tiny" style="margin:0">No autocomplete suggestions came back for this seed.</p>'}
        </div>
      </section>

      <section class="card">
        <div class="card-head"><div><h2 class="card-title">Top results</h2><p class="card-sub">In the order YouTube returns them — this is what you must beat.</p></div></div>
        <div style="max-height:420px;overflow:auto">
          ${r.topResults.map((v) => `
            <div style="display:flex;gap:10px;padding:8px 0;border-bottom:1px solid var(--line-soft)">
              <img src="${esc(thumbUrl(v))}" alt="" loading="lazy" style="width:88px;aspect-ratio:16/9;object-fit:cover;border-radius:6px;flex:none" />
              <div style="min-width:0">
                <a class="tiny" style="font-weight:600;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden" href="#/video?id=${esc(v.id)}">${esc(v.title)}</a>
                <div class="tiny dim" style="margin-top:3px">${esc(v.channel)}${v.channelSubs ? ` · ${fmt.count(v.channelSubs)} subs` : ''} · ${esc(v.viewsText)} · ${esc(v.publishedText || '')}</div>
              </div>
            </div>`).join('')}
        </div>
      </section>
    </div>
  `;
}

/* ------------------------------------------------------------------ */
/* competitors                                                         */
/* ------------------------------------------------------------------ */

async function renderCompetitors() {
  loading(2);
  const { competitors } = await api('/api/competitors').catch(() => ({ competitors: [] }));

  view.innerHTML = `
    <div class="page-head">
      <div>
        <h1 class="page-title">Competitors</h1>
        <p class="page-sub">Side-by-side watchlist. Subscriber growth comes from snapshots videoQ stores each time you refresh.</p>
      </div>
      <button class="btn ghost" id="refreshCompetitors">Refresh all</button>
    </div>

    <section class="card" style="margin-bottom:16px">
      <form class="row" id="addCompetitor">
        <input class="input" name="input" placeholder="@handle or channel URL to add" style="flex:1;min-width:240px" required />
        <button class="btn" type="submit">Add</button>
      </form>
    </section>

    <section class="card">
      ${competitors.length ? `
      <div class="table-wrap"><table class="table">
        <thead><tr>
          <th>Channel</th><th class="num">Subs</th><th class="num">Median views</th><th class="num">Views/video</th>
          <th class="num">Uploads/wk</th><th class="num">Like rate</th><th class="num">Audit</th><th class="num">Growth</th><th></th>
        </tr></thead>
        <tbody>
          ${competitors.map((c) => `<tr>
            <td>
              <div class="row" style="gap:10px;flex-wrap:nowrap">
                <img class="avatar" src="${esc(c.avatar || '')}" alt="" loading="lazy" />
                <div style="min-width:0">
                  <a class="truncate" style="font-weight:600;display:block" href="#/channel?input=${encodeURIComponent(c.id)}">${esc(c.title || c.id)}</a>
                  <span class="tiny dim">${esc(c.handle || '')}</span>
                </div>
              </div>
            </td>
            <td class="num">${esc(c.subscribersText || '—')}</td>
            <td class="num">${esc(c.medianViewsText || '—')}</td>
            <td class="num dim">${c.totalViews && c.videosCount ? esc(fmt.count(Math.round(c.totalViews / c.videosCount))) : '—'}</td>
            <td class="num">${c.videosPerWeek ?? '—'}</td>
            <td class="num">${c.likeRate != null ? fmt.pct(c.likeRate) : '—'}</td>
            <td class="num"><span class="pill ${scoreClass(c.auditScore || 0)}">${c.auditScore ?? '—'}</span></td>
            <td class="num tiny ${c.growth?.subscribersDelta > 0 ? 'muted' : 'dim'}">${c.growth?.subscribersDelta == null ? '—' : `${c.growth.subscribersDelta >= 0 ? '+' : ''}${fmt.num(c.growth.subscribersDelta)}`}</td>
            <td><button class="copy" data-remove="${esc(c.id)}">remove</button></td>
          </tr>`).join('')}
        </tbody>
      </table></div>` : emptyState('No competitors yet', 'Add 3–5 channels in your niche. videoQ will show their median views, cadence and audit score so you can see who is actually winning.', '<a class="btn ghost" href="#/trending">Find channels in trending</a>')}
    </section>
  `;

  document.getElementById('addCompetitor').addEventListener('submit', async (event) => {
    event.preventDefault();
    const input = event.target.input.value.trim();
    if (!input) return;
    try {
      const { info } = await api('/api/track/channels', { method: 'POST', body: { input } });
      toast(`Added ${info.title}`);
      renderCompetitors();
    } catch (err) {
      toast(err.message, 'bad');
    }
  });

  document.getElementById('refreshCompetitors').addEventListener('click', () => {
    toast('Refreshing competitor data…');
    renderCompetitors();
  });

  view.querySelectorAll('[data-remove]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      await api(`/api/track/channels/${encodeURIComponent(btn.dataset.remove)}`, { method: 'DELETE' });
      toast('Removed');
      renderCompetitors();
    });
  });
}

/* ------------------------------------------------------------------ */
/* AI studio                                                           */
/* ------------------------------------------------------------------ */

const AI_TABS = [
  { id: 'titles', label: 'Titles' },
  { id: 'description', label: 'Description' },
  { id: 'tags', label: 'Tags' },
  { id: 'ideas', label: 'Video ideas' },
  { id: 'thumbnails', label: 'Thumbnail text' },
  { id: 'coach', label: 'Coach' },
];

/** Conversational strategist. Deliberately the only tab without a form-to-list flow. */
function renderCoach(body) {
  body.innerHTML = `
    <section class="card" style="margin-bottom:16px">
      <div class="card-head">
        <div><h2 class="card-title">Ask videoQ Coach</h2><p class="card-sub">Strategy questions, packaging problems, “why did this one flop”. Uses your local model; falls back to a built-in playbook when it cannot answer.</p></div>
        <span class="pill ${state.settings?.llmConfigured ? 'info' : ''}">${state.settings?.llmConfigured ? esc(state.settings.llm.model) : 'playbook'}</span>
      </div>
      <div class="chips" style="margin-bottom:12px">
        ${['What should I upload next?', 'My CTR dropped — what do I check first?', 'How do I fix low retention?', 'Is this keyword worth targeting?'].map((q) => `<button type="button" class="chip" data-q="${esc(q)}">${esc(q)}</button>`).join('')}
      </div>
      <form id="coachForm">
        <div class="grid c2" style="margin-bottom:12px">
          <div><label class="label">Focus keyword (optional)</label><input class="input" name="keyword" placeholder="ai video editing" /></div>
          <div><label class="label">Channel (optional)</label><input class="input" name="channel" placeholder="@yourhandle" /></div>
        </div>
        <label class="label">Question</label>
        <textarea class="textarea" name="question" rows="3" placeholder="Ask anything about your channel…" required style="margin-bottom:12px"></textarea>
        <button class="btn" type="submit">Ask Coach</button>
      </form>
    </section>
    <div id="coachLog" class="stack" style="gap:12px"></div>`;

  const log = document.getElementById('coachLog');
  const form = document.getElementById('coachForm');
  const history = [];

  form.querySelectorAll('[data-q]').forEach((chip) => {
    chip.addEventListener('click', () => {
      form.question.value = chip.dataset.q;
      form.question.focus();
    });
  });

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const question = form.question.value.trim();
    if (!question) return;
    const button = form.querySelector('button[type="submit"]');
    button.disabled = true;
    log.insertAdjacentHTML('beforeend', `
      <section class="card"><div class="tiny dim">You</div><div style="font-weight:600;margin-top:4px">${esc(question)}</div></section>
      <div class="skeleton" style="height:96px"></div>`);
    const skeleton = log.lastElementChild;
    try {
      const data = await api('/api/ai/chat', {
        method: 'POST',
        body: { question, keyword: form.keyword.value.trim(), channel: form.channel.value.trim(), messages: history.slice(-8) },
      });
      skeleton.remove();
      const reply = esc(data.reply || '')
        .replace(/\*\*(.+?)\*\*/g, '<b>$1</b>')
        .replace(/^[-•]\s/gm, '· ')
        .replace(/\n/g, '<br>');
      log.insertAdjacentHTML('beforeend', `
        <section class="card">
          <div class="card-head"><div class="tiny dim">videoQ Coach${data.latencyMs ? ` · ${(data.latencyMs / 1000).toFixed(1)}s` : ''}</div><span class="pill ${data.engine === 'llm' ? 'info' : ''}">${esc(data.engine)}</span></div>
          <div style="font-size:13.5px;line-height:1.6">${reply}</div>
          ${data.warning ? `<div class="note" style="margin-top:10px">${esc(data.warning)}</div>` : ''}
        </section>`);
      history.push({ role: 'user', content: question }, { role: 'assistant', content: data.reply || '' });
      form.question.value = '';
    } catch (err) {
      skeleton.remove();
      log.insertAdjacentHTML('beforeend', emptyState('Coach is unavailable', err.message));
    }
    button.disabled = false;
  });
}

async function renderAI(params) {
  const tab = params.get('tab') || 'titles';
  view.innerHTML = `
    <div class="page-head">
      <div>
        <h1 class="page-title">AI Studio</h1>
        <p class="page-sub">Packaging helpers. The built-in heuristic engine needs no key; connect any OpenAI-compatible endpoint in Settings to use your own model.</p>
      </div>
      <span class="pill ${state.settings?.llmConfigured ? 'info' : ''}">${state.settings?.llmConfigured ? `LLM: ${esc(state.settings.llm.model)}` : 'heuristic engine'}</span>
    </div>

    <div class="tabs">${AI_TABS.map((t) => `<button data-tab="${t.id}" class="${t.id === tab ? 'active' : ''}">${t.label}</button>`).join('')}</div>
    <div id="aiBody"></div>
  `;

  view.querySelectorAll('[data-tab]').forEach((btn) => {
    btn.addEventListener('click', () => { location.hash = `#/ai?tab=${btn.dataset.tab}`; });
  });

  const body = document.getElementById('aiBody');
  if (tab === 'coach') {
    renderCoach(body);
    return;
  }

  const common = `
    <div class="grid c2" style="margin-bottom:12px">
      <div><label class="label">Keyword or topic</label><input class="input" name="keyword" placeholder="e.g. ai video editing" required /></div>
      <div><label class="label">Audience (optional)</label><input class="input" name="audience" placeholder="beginner creators" /></div>
    </div>`;

  const forms = {
    titles: `${common}<div style="margin-bottom:12px"><label class="label">Angle (optional)</label><input class="input" name="angle" placeholder="save hours every week" /></div><button class="btn" type="submit">Generate titles</button>`,
    description: `${common}<div style="margin-bottom:12px"><label class="label">Channel name + links (optional)</label><input class="input" name="links" placeholder="https://yoursite.com/newsletter" /></div><button class="btn" type="submit">Generate description</button>`,
    tags: `${common}<div style="margin-bottom:12px"><label class="label">Existing tags to merge (optional)</label><input class="input" name="extra" placeholder="comma,separated,tags" /></div><button class="btn" type="submit">Generate tags</button>`,
    ideas: `${common}<button class="btn" type="submit">Generate ideas</button>`,
    thumbnails: `${common}<button class="btn" type="submit">Generate thumbnail text</button>`,
  };

  body.innerHTML = `
    <section class="card" style="margin-bottom:16px">
      <form id="aiForm">${forms[tab] || forms.titles}</form>
    </section>
    <div id="aiOut">${emptyState('Nothing generated yet', 'Fill the topic above and hit generate. Every result is copy-ready and scores itself where relevant.')}</div>
  `;

  const out = document.getElementById('aiOut');
  document.getElementById('aiForm').addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.target;
    const input = Object.fromEntries(new FormData(form).entries());
    if (!input.keyword?.trim()) return toast('Add a keyword first', 'bad');
    out.innerHTML = '<div class="skeleton" style="height:160px"></div>';
    try {
      const data = await api(`/api/ai/${tab}`, { method: 'POST', body: input });
      out.innerHTML = (data.warning ? `<div class="note" style="margin-bottom:12px">${esc(data.warning)}</div>` : '') + renderAIResult(tab, data, input);
      bindCopies(out);
    } catch (err) {
      out.innerHTML = emptyState('Generation failed', err.message);
    }
  });
}

function renderAIResult(tab, data, input) {
  const engineTag = `<span class="pill ${data.engine === 'llm' ? 'info' : ''}">${esc(data.engine)} engine</span>`;

  if (tab === 'titles') {
    return `<section class="card">
      <div class="card-head"><div><h2 class="card-title">Title options</h2><p class="card-sub">Ranked by videoQ's title score (length, keyword position, numbers, power words).</p></div>${engineTag}</div>
      ${data.items.map((t) => `
        <div class="spread" style="padding:10px 0;border-bottom:1px solid var(--line-soft);align-items:flex-start">
          <div style="min-width:0;padding-right:12px">
            <div style="font-size:13.5px;font-weight:600">${esc(t.title)}</div>
            <div class="tiny dim" style="margin-top:3px">${t.chars} characters · ${esc(t.note || '')}</div>
          </div>
          <div class="row" style="gap:8px;flex:none">
            <span class="pill ${scoreClass(t.score)}">${t.score}</span>
            <button class="copy" data-copy="${esc(t.title)}">copy</button>
          </div>
        </div>`).join('')}
    </section>`;
  }

  if (tab === 'description') {
    return `<section class="card">
      <div class="card-head"><div><h2 class="card-title">Description draft</h2><p class="card-sub">${data.chars} characters · ${data.keywordMentions} keyword mentions · ${data.hashtags} hashtags</p></div>${engineTag}</div>
      <pre class="textarea" style="min-height:340px;white-space:pre-wrap;overflow:auto">${esc(data.description)}</pre>
      <div class="row" style="margin-top:10px"><button class="copy" data-copy="${esc(data.description)}">Copy description</button></div>
      <ul class="list-plain" style="margin-top:10px">${(data.notes || []).map((n) => `<li><span class="dim">·</span><span class="muted tiny">${esc(n)}</span></li>`).join('')}</ul>
    </section>`;
  }

  if (tab === 'tags') {
    return `<section class="card">
      <div class="card-head"><div><h2 class="card-title">Tag set</h2><p class="card-sub">${data.count} tags · ${data.totalChars}/500 characters</p></div>${engineTag}</div>
      <div class="chips">${data.tags.map((t) => `<span class="chip">${esc(t)}</span>`).join('')}</div>
      <div class="row" style="margin-top:12px"><button class="copy" data-copy="${esc(data.tags.join(', '))}">Copy all tags</button></div>
      <div class="note" style="margin-top:12px">Paste into YouTube Studio → Details → Show more → Tags. Keep the exact keyword first.</div>
    </section>`;
  }

  if (tab === 'ideas') {
    return `<section class="card">
      <div class="card-head"><div><h2 class="card-title">Video ideas</h2><p class="card-sub">Formats that reliably work for “${esc(input.keyword)}”.</p></div>${engineTag}</div>
      <div class="grid c2">
        ${data.items.map((i) => `
          <div class="score-card" style="display:block">
            <div class="spread"><span class="pill">${esc(i.format)}</span><span class="pill ${scoreClass(i.score)}">${i.score}</span></div>
            <div style="font-weight:600;font-size:13.5px;margin:8px 0 5px">${esc(i.title)}</div>
            <div class="tiny dim">${esc(i.why)}</div>
            <div class="row" style="margin-top:8px">
              <button class="copy" data-copy="${esc(i.title)}">copy title</button>
              <a class="copy" href="#/keyword?q=${encodeURIComponent(i.title)}">research</a>
            </div>
          </div>`).join('')}
      </div>
    </section>`;
  }

  return `<section class="card">
    <div class="card-head"><div><h2 class="card-title">Thumbnail text</h2><p class="card-sub">Short overlays that survive a 120px-wide phone render.</p></div>${engineTag}</div>
    <div class="grid c3">${data.options.map((o) => `
      <div class="score-card" style="flex-direction:column;align-items:flex-start;gap:8px">
        <div style="font-weight:800;font-size:19px;letter-spacing:-0.4px">${esc(o.text)}</div>
        <div class="row" style="gap:8px"><span class="tiny dim">${o.chars} chars</span><button class="copy" data-copy="${esc(o.text)}">copy</button></div>
      </div>`).join('')}</div>
    <ul class="list-plain" style="margin-top:12px">${(data.notes || []).map((n) => `<li><span class="dim">·</span><span class="muted tiny">${esc(n)}</span></li>`).join('')}</ul>
  </section>`;
}

function bindCopies(root) {
  root.querySelectorAll('[data-copy]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(btn.dataset.copy);
        toast('Copied to clipboard');
      } catch {
        toast('Clipboard blocked by the browser', 'bad');
      }
    });
  });
}

/* ------------------------------------------------------------------ */
/* trending                                                            */
/* ------------------------------------------------------------------ */

async function renderTrending(params) {
  const topic = params.get('topic') || '';
  const upload = params.get('upload') || 'week';
  view.innerHTML = `
    <div class="page-head">
      <div>
        <h1 class="page-title">Trending & fast movers</h1>
        <p class="page-sub">YouTube blocks anonymous access to its own trending feed, so videoQ ranks uploads in a window by view count — the same "what is popping" signal, filtered to your niche.</p>
      </div>
    </div>
    <form class="row" id="trendForm" style="margin-bottom:16px">
      <input class="input" name="topic" value="${esc(topic)}" placeholder="Topic or niche (leave blank for a rotating broad feed)" style="flex:1;min-width:240px" />
      <select class="select" name="upload" style="width:150px">
        <option value="today" ${upload === 'today' ? 'selected' : ''}>Last 24 hours</option>
        <option value="week" ${upload === 'week' ? 'selected' : ''}>Last week</option>
        <option value="month" ${upload === 'month' ? 'selected' : ''}>Last month</option>
      </select>
      <button class="btn" type="submit">Show</button>
    </form>
    <div id="trendBody"><div class="skeleton" style="height:220px"></div></div>
  `;

  document.getElementById('trendForm').addEventListener('submit', (event) => {
    event.preventDefault();
    const form = event.target;
    location.hash = `#/trending?topic=${encodeURIComponent(form.topic.value.trim())}&upload=${form.upload.value}`;
  });

  const body = document.getElementById('trendBody');
  let data;
  try {
    data = await api(`/api/trending?topic=${encodeURIComponent(topic)}&upload=${encodeURIComponent(upload)}`);
  } catch (err) {
    body.innerHTML = emptyState('Could not load trending', err.message);
    return;
  }

  if (!data.results.length) {
    body.innerHTML = emptyState('Nothing came back', 'Try a broader topic or a wider time window.');
    return;
  }

  const max = Math.max(...data.results.map((v) => v.views || 0));
  body.innerHTML = `<section class="card">
    <div class="card-head"><div><h2 class="card-title">${topic ? `Fast movers for “${esc(topic)}”` : 'Broad fast movers'}</h2><p class="card-sub">${data.results.length} uploads · ranked by views in the selected window</p></div></div>
    <div class="table-wrap"><table class="table">
      <thead><tr><th>Video</th><th class="num">Views</th><th>Relative</th><th>Published</th><th></th></tr></thead>
      <tbody>${data.results.map((v) => `<tr>
        <td>
          <div class="vid-card">
            <img src="${esc(thumbUrl(v))}" alt="" loading="lazy" />
            <div style="min-width:0">
              <a class="t" href="#/video?id=${esc(v.id)}">${esc(v.title)}</a>
              <div class="m">${esc(v.channel?.name || '')}${v.channel?.id ? ` · <a href="#/channel?input=${encodeURIComponent(v.channel.id)}" class="dim">audit</a>` : ''}</div>
            </div>
          </div>
        </td>
        <td class="num">${esc(v.viewsText || fmt.count(v.views))}</td>
        <td style="min-width:110px"><div class="bar"><i style="width:${max ? Math.round(((v.views || 0) / max) * 100) : 0}%"></i></div></td>
        <td class="dim tiny">${esc(v.publishedText || '')}</td>
        <td><a class="copy" href="${esc(`https://www.youtube.com/watch?v=${v.id}`)}" target="_blank" rel="noopener">open</a></td>
      </tr>`).join('')}</tbody>
    </table></div>
  </section>`;
}

/* ------------------------------------------------------------------ */
/* my channel                                                          */
/* ------------------------------------------------------------------ */

function myChannelHero(mine) {
  if (!mine?.channel?.id) {
    return `
      <section class="card" style="margin-bottom:16px">
        <div class="card-head">
          <div>
            <h2 class="card-title">Connect your own channel</h2>
            <p class="card-sub">Pin the channel you publish to. Its latest upload gets a scorecard, its best upload day is tracked, and its keyword gaps become research targets — from public data, no Google sign-in.</p>
          </div>
          <span class="pill">not connected</span>
        </div>
        <form class="row" id="myChannelForm">
          <input class="input" name="input" placeholder="@yourhandle or https://youtube.com/@yourhandle" style="flex:1;min-width:240px" required />
          <button class="btn" type="submit">Use this channel</button>
        </form>
      </section>`;
  }

  const { channel, audit, latest, growth } = mine;
  const delta = growth?.subscribersDelta;
  return `
    <section class="card" style="margin-bottom:16px">
      <div class="card-head">
        <div style="display:flex;align-items:center;gap:12px;min-width:0">
          <img src="${esc(channel.avatar)}" alt="" style="width:44px;height:44px;border-radius:50%;background:#191c27;object-fit:cover;flex:none" />
          <div style="min-width:0">
            <h2 class="card-title" style="margin:0">${esc(channel.title)}</h2>
            <p class="card-sub" style="margin:2px 0 0">${esc(channel.subscribersText || fmt.count(channel.subscribers))} subscribers${delta != null ? ` · ${delta >= 0 ? '+' : ''}${fmt.num(delta)} since you connected` : ' · first snapshot today'}</p>
          </div>
        </div>
        <div class="row">
          <span class="pill ${scoreClass(audit.score)}">audit ${audit.score} (${audit.grade})</span>
          <a class="btn ghost small" href="#/mychannel">Open workspace</a>
        </div>
      </div>
      ${latest ? `
        <div class="vid-card" style="margin-top:4px">
          <img src="${esc(thumbUrl(latest))}" alt="" loading="lazy" />
          <div style="min-width:0;flex:1">
            <a class="t" href="#/video?id=${esc(latest.id)}">${esc(latest.title)}</a>
            <div class="m">latest upload · ${esc(fmt.ago(latest.publishedAt))} · ${esc(fmt.count(latest.views))} views${latest.vph ? ` · ${vphText(latest)}/hr${latest.vphLifetime ? ' (lifetime avg)' : ''}` : ''}${latest.outlier ? ` · ${outlierText(latest.outlier)} your median` : ''}</div>
          </div>
          <span class="pill ${scoreClass(latest.titleScore)}">title ${latest.titleScore}</span>
        </div>` : ''}
    </section>`;
}

async function renderMyChannel(params) {
  const [current, roster] = await Promise.all([
    api('/api/my-channel').catch(() => ({ connected: false })),
    api('/api/my-channels').catch(() => ({ channels: [], primaryId: null })),
  ]);
  const editing = params.get('edit') === '1';

  if (!current.connected || editing) {
    view.innerHTML = `
      <div class="page-head"><div>
        <h1 class="page-title">${editing ? 'Change your channel' : 'My channel'}</h1>
        <p class="page-sub">Connect the channel you publish to. videoQ pins it across the dashboard and the extension, scores your latest upload, and turns your keyword gaps into research targets.</p>
      </div></div>
      <section class="card">
        <form class="row" id="connectMyChannel">
          <input class="input" name="input" value="${esc(editing ? '' : '')}" placeholder="@yourhandle or https://youtube.com/@yourhandle" style="flex:1;min-width:260px" required />
          <button class="btn" type="submit">${editing ? 'Switch channel' : 'Connect channel'}</button>
          ${editing ? '<a class="btn ghost" href="#/mychannel">Cancel</a>' : ''}
        </form>
        <p class="tiny dim" style="margin:12px 0 0">Public YouTube data only — no Google sign-in and no quota. You can swap channels whenever you like.</p>
      </section>
      <section class="card" style="margin-top:16px">
        <div class="card-head"><div><h2 class="card-title">What connecting unlocks</h2><p class="card-sub">Everything below is computed from data anyone can see.</p></div></div>
        <div class="grid c2">
          ${[
            ['Latest upload scorecard', 'Views/hour vs your channel average, outlier multiple, like rate and title score for the video you just published.'],
            ['Your own best upload day', 'Derived from your last 24 uploads instead of a generic global chart.'],
            ['Keyword gaps', 'Terms your best-performing titles already use — one click into Keyword Research.'],
            ['Growth tracking', 'Subscriber and upload snapshots each time the workspace opens, so the delta is real, not estimated.'],
          ].map(([title, text]) => `<div class="metric"><div class="k">${esc(title)}</div><div class="s" style="font-size:12px;line-height:1.5">${esc(text)}</div></div>`).join('')}
        </div>
        <p class="tiny dim" style="margin:14px 0 0"><strong>Private analytics stay out of scope by design.</strong> Watch time, impressions CTR, traffic sources and revenue only exist behind the YouTube Analytics API, which needs a Google Cloud project, an OAuth client and quota. videoQ is keyless and local, so it shows public numbers and tells you how to reason about them rather than pretending to have yours.</p>
      </section>`;
    document.getElementById('connectMyChannel').addEventListener('submit', async (event) => {
      event.preventDefault();
      const input = event.target.input.value.trim();
      if (!input) return;
      try {
        await api('/api/my-channel', { method: 'POST', body: { input } });
        toast('Channel connected');
        if (editing) location.hash = '#/mychannel';
        else renderMyChannel(new URLSearchParams());
      } catch (err) { toast(err.message, 'bad'); }
    });
    return;
  }

  loading(3);
  const wanted = params.get('channelId');
  const data = await api(
    wanted ? `/api/my-channel/overview?channelId=${encodeURIComponent(wanted)}` : '/api/my-channel/overview',
  );
  const { channel, audit, growth, bestTime, latest, videos, stats, keywordIdeas, accuracy } = data;
  const recommended = bestTime?.recommended;
  const rosterChannels = roster.channels || [];

  view.innerHTML = `
    <div class="page-head">
      <div style="display:flex;align-items:center;gap:14px;min-width:0">
        <img src="${esc(channel.avatar)}" alt="" style="width:56px;height:56px;border-radius:50%;background:#191c27;object-fit:cover;flex:none" />
        <div style="min-width:0">
          <h1 class="page-title" style="margin:0">${esc(channel.title)}</h1>
          <p class="page-sub" style="margin:4px 0 0">${channel.handle ? `${esc(channel.handle)} · ` : ''}${esc(channel.subscribersText || fmt.count(channel.subscribers))} subscribers${channel.videosCount ? ` · ${fmt.num(channel.videosCount)} videos` : ''}${channel.totalViews ? ` · ${fmt.count(channel.totalViews)} total views` : ''}${stats.joinedText ? ` · ${esc(stats.joinedText)}` : ''}</p>
        </div>
      </div>
      <div class="row">
        <button class="btn ghost" id="refreshMine">Refresh</button>
        <a class="btn ghost" href="https://www.youtube.com/channel/${esc(channel.id)}" target="_blank" rel="noopener">Open on YouTube</a>
      </div>
    </div>

    <div class="chips" id="rosterBar" style="margin-bottom:16px">
      ${rosterChannels.map((c) => `<a class="chip roster-chip${c.id === channel.id ? ' active' : ''}" draggable="true" data-cid="${esc(c.id)}" href="#/mychannel?channelId=${encodeURIComponent(c.id)}" title="Drag to reorder · click to switch">${rosterChannels.length > 1 ? '<span class="grip" aria-hidden="true">⠿</span>' : ''}${esc(c.title || c.id)}${c.id === roster.primaryId ? ' <span class="dim">primary</span>' : ''}</a>`).join('')}
      <a class="chip" href="#/mychannel?edit=1">+ Add channel</a>
    </div>

    <div class="grid c4" style="margin-bottom:16px">
      ${metric('Audit score', `${audit.score} / 100`, `grade ${audit.grade}`, scoreClass(audit.score))}
      ${metric('Uploads / week', audit.videosPerWeek == null ? '—' : String(audit.videosPerWeek), `${videos.length} uploads analysed`)}
      ${metric('Median views', fmt.count(stats.medianViews), `median ${vphText({ vph: stats.medianVph })}/hr`)}
      ${metric('Subscribers', fmt.count(channel.subscribers), growth?.subscribersDelta != null ? `${growth.subscribersDelta >= 0 ? '+' : ''}${fmt.num(growth.subscribersDelta)} since connected` : 'first snapshot today')}
    </div>

    ${latest ? `
      <section class="card" style="margin-bottom:16px">
        <div class="card-head">
          <div><h2 class="card-title">Your latest upload</h2><p class="card-sub">${esc(fmt.ago(latest.publishedAt))} · published ${esc(fmt.date(latest.publishedAt))}</p></div>
          <a class="btn small" href="#/video?id=${esc(latest.id)}">Full analysis</a>
        </div>
        <div class="vid-card" style="margin-bottom:12px">
          <img src="${esc(thumbUrl(latest))}" alt="" loading="lazy" />
          <div style="min-width:0"><div class="t">${esc(latest.title)}</div><div class="m">${esc(fmt.count(latest.views))} views · ${fmt.count(latest.likes)} likes</div></div>
        </div>
        <div class="grid c4">
          ${metric('Views / hour', vphText(latest), latest.vphLifetime ? 'lifetime average' : 'since publish')}
          ${metric('Outlier', outlierText(latest.outlier), 'vs your median')}
          ${metric('Like rate', latest.engagementRate == null ? '—' : `${latest.engagementRate}%`, 'of views')}
          ${metric('Title score', String(latest.titleScore), latest.titleScore >= 70 ? 'packaging holds up' : 'rewrite the promise')}
        </div>
        ${audit.topFixes?.length ? `<div class="row" style="margin-top:12px;flex-wrap:wrap">${audit.topFixes.slice(0, 2).map((fix) => `<span class="pill warn">${esc(fix.name)}: ${esc(fix.fix)}</span>`).join('')}</div>` : ''}
      </section>` : ''}

    <div class="grid c2">
      <section class="card">
        <div class="card-head"><div><h2 class="card-title">Recent uploads</h2><p class="card-sub">Newest first, with views/hour and outlier against your median.</p></div></div>
        <div class="table-wrap"><table class="table">
          <thead><tr><th>Video</th><th class="num">Views</th><th class="num">VPH</th><th>Outlier</th></tr></thead>
          <tbody>${videos.map((v) => `
            <tr>
              <td><div class="vid-card"><img src="${esc(thumbUrl(v))}" alt="" loading="lazy" /><div style="min-width:0"><a class="t" href="#/video?id=${esc(v.id)}">${esc(v.title)}</a><div class="m">${esc(fmt.ago(v.publishedAt))} · title ${v.titleScore}</div></div></div></td>
              <td class="num">${esc(fmt.count(v.views))}</td>
              <td class="num">${esc(vphText(v))}</td>
              <td>${v.outlier ? `<span class="pill ${v.outlier >= 2 ? 'good' : ''}">${outlierText(v.outlier)}</span>` : '<span class="dim">—</span>'}</td>
            </tr>`).join('')}</tbody>
        </table></div>
      </section>

      <div class="stack" style="gap:16px">
        <section class="card">
          <div class="card-head"><div><h2 class="card-title">Best upload day</h2><p class="card-sub">From your own views, last ${videos.length} uploads.</p></div></div>
          ${recommended ? `<div class="row" style="align-items:baseline;gap:10px"><span style="font-size:30px;font-weight:700">${esc(recommended.day)}</span><span class="dim tiny">median ${esc(recommended.medianViewsText || fmt.count(recommended.medianViews))} views</span></div>` : '<p class="dim tiny">Not enough dated uploads yet.</p>'}
          <div class="row" style="margin-top:12px;flex-wrap:wrap">${(bestTime?.days || []).map((d) => `<span class="pill ${d.day === recommended?.day ? 'good' : ''}">${esc(d.day.slice(0, 3))} ${esc(fmt.count(d.medianViews))}</span>`).join('')}</div>
        </section>

        <section class="card">
          <div class="card-head"><div><h2 class="card-title">Keyword gaps to claim</h2><p class="card-sub">Terms your best titles already use — score them before the next upload.</p></div></div>
          <div class="chips">
            ${keywordIdeas.map((k) => `<a class="chip" href="#/keyword?q=${encodeURIComponent(k.keyword)}">${esc(k.keyword)}</a>`).join('') || '<span class="dim tiny">No keywords found in your titles yet.</span>'}
          </div>
        </section>

        <section class="card">
          <div class="card-head"><div><h2 class="card-title">Audit breakdown</h2><p class="card-sub">Weighted signals behind ${audit.score}/100.</p></div></div>
          ${audit.checks.map((c) => `<div class="kw-row" style="cursor:default"><span class="q truncate">${esc(c.name)}</span><span class="pill ${c.status === 'pass' ? 'good' : c.status === 'warn' ? 'warn' : 'bad'}">${c.earned}/${c.weight}</span></div>`).join('')}
        </section>
      </div>
    </div>

    ${accuracy?.note ? `<p class="tiny dim" style="margin-top:16px">${esc(accuracy.note)}</p>` : ''}

    <div class="row" style="margin-top:16px">
      <a class="btn ghost" href="#/mychannel?edit=1">Add / switch channel</a>
      <button class="btn ghost" id="disconnectMine">Remove from roster</button>
    </div>
  `;

  wireRosterDrag(rosterChannels, () => renderMyChannel(params));

  document.getElementById('refreshMine').addEventListener('click', async () => {
    await api('/api/cache', { method: 'DELETE' }).catch(() => {});
    renderMyChannel(params);
  });

  document.getElementById('disconnectMine').addEventListener('click', async () => {
    await api(`/api/my-channels/${encodeURIComponent(channel.id)}`, { method: 'DELETE' }).catch(() => {});
    toast('Channel removed from your roster');
    renderMyChannel(new URLSearchParams());
  });
}

/**
 * Drag-to-reorder for the channel roster. Order is saved on the server rather
 * than in localStorage, so every tab and every browser sees the same list and
 * clearing the cache does not lose it. The "+ Add channel" chip is never a
 * drop target, so it stays last.
 */
function wireRosterDrag(channels, reload) {
  const bar = document.getElementById('rosterBar');
  if (!bar || !Array.isArray(channels) || channels.length < 2) return;
  const order = () => [...bar.querySelectorAll('[data-cid]')].map((el) => el.dataset.cid);
  let baseOrder = order();
  let dragged = null;
  let moved = false;
  let droppedAt = 0;

  for (const chip of bar.querySelectorAll('[data-cid]')) {
    chip.addEventListener('dragstart', (event) => {
      dragged = chip;
      moved = false;
      chip.classList.add('dragging');
      event.dataTransfer.effectAllowed = 'move';
      // Some browsers refuse to start a drag without a payload.
      event.dataTransfer.setData('text/plain', chip.dataset.cid);
    });

    chip.addEventListener('dragover', (event) => {
      if (!dragged || dragged === chip) return;
      // Only preventDefault makes a chip a valid drop target — without it the
      // browser never fires drop and the drag silently reverts.
      event.preventDefault();
      event.dataTransfer.dropEffect = 'move';
      const box = chip.getBoundingClientRect();
      const after = event.clientX > box.left + box.width / 2;
      bar.insertBefore(dragged, after ? chip.nextSibling : chip);
      moved = true;
    });

    chip.addEventListener('drop', (event) => event.preventDefault());

    chip.addEventListener('dragend', async () => {
      chip.classList.remove('dragging');
      dragged = null;
      if (!moved) return;
      droppedAt = Date.now();
      const ids = order();
      if (ids.join(',') === baseOrder.join(',')) return;
      try {
        await api('/api/my-channels/reorder', { method: 'POST', body: { ids } });
        baseOrder = ids;
        toast('Channel order saved');
      } catch (err) {
        toast(err.message || 'Could not save the channel order', 'bad');
        if (typeof reload === 'function') reload();
      }
    });

    // A drag can end with a stray click on the chip it started from.
    chip.addEventListener('click', (event) => {
      if (Date.now() - droppedAt < 400) event.preventDefault();
    });
  }
}

/* ------------------------------------------------------------------ */
/* discover — research that needs no connected channel                 */
/* ------------------------------------------------------------------ */

async function renderDiscover(params) {
  const seed = params.get('q') || '';
  const upload = params.get('upload') || 'month';
  loading(4);

  const data = await api(`/api/discover?q=${encodeURIComponent(seed)}&upload=${encodeURIComponent(upload)}`);
  const { topic, rising = [], outliers = [], breakouts = [] } = data;

  const momentumPill = (item) => {
    if (item.momentum == null) return '<span class="pill">no baseline</span>';
    const tone = item.momentum >= 1.5 ? 'good' : item.momentum >= 0.8 ? '' : 'bad';
    return `<span class="pill ${tone}">${item.momentum}× fresh vs old</span>`;
  };

  view.innerHTML = `
    <div class="page-head">
      <div>
        <h1 class="page-title">Discover</h1>
        <p class="page-sub">Rising topics, outlier videos and breakout channels for any niche. No channel connection, no Google sign-in.</p>
      </div>
      <form class="row" id="discoverForm">
        <input class="input" name="q" value="${esc(seed)}" placeholder="Niche or seed keyword (e.g. AI tools)" style="min-width:220px" />
        <select class="input" name="upload" style="width:auto">
          ${[['week', 'This week'], ['month', 'This month'], ['year', 'This year'], ['all', 'Any time']].map(([value, label]) => `<option value="${value}" ${upload === value ? 'selected' : ''}>${label}</option>`).join('')}
        </select>
        <button class="btn" type="submit">Scan</button>
      </form>
    </div>

    <p class="tiny dim" style="margin-bottom:16px">Scanning <strong>${esc(topic)}</strong>. ${esc(data.note || '')}</p>

    <section class="card" style="margin-bottom:16px">
      <div class="card-head"><div><h2 class="card-title">Rising topics</h2><p class="card-sub">Autocomplete suggestions ranked by how much faster recent uploads earn views than the older results for the same query.</p></div></div>
      ${rising.length ? `<div class="table-wrap"><table class="table">
        <thead><tr><th>Keyword</th><th>Signal</th><th class="num">Fresh share</th><th class="num">Views/day (fresh)</th></tr></thead>
        <tbody>${rising.map((r) => `
          <tr>
            <td><a href="#/keyword?q=${encodeURIComponent(r.keyword)}">${esc(r.keyword)}</a></td>
            <td>${momentumPill(r)} <span class="dim tiny">${esc(r.label)}</span></td>
            <td class="num">${r.freshShare == null ? '—' : `${r.freshShare}%`}</td>
            <td class="num">${r.viewsPerDay == null ? '—' : fmt.count(r.viewsPerDay)}</td>
          </tr>`).join('')}</tbody>
      </table></div>` : '<p class="dim tiny">No autocomplete suggestions for this seed — try a broader term.</p>'}
    </section>

    <section class="card" style="margin-bottom:16px">
      <div class="card-head"><div><h2 class="card-title">Outlier videos</h2><p class="card-sub">Uploads beating their own channel's median views. A multiple is only shown when that baseline exists.</p></div></div>
      ${outliers.length ? `<div class="table-wrap"><table class="table">
        <thead><tr><th>Video</th><th class="num">Outlier</th><th class="num">Views</th><th class="num">Channel median</th></tr></thead>
        <tbody>${outliers.map((v) => `
          <tr>
            <td><div class="vid-card"><img src="${esc(thumbUrl(v))}" alt="" loading="lazy" /><div style="min-width:0"><a class="t" href="#/video?id=${esc(v.id)}">${esc(v.title)}</a><div class="m">${esc(v.channel?.name || '')} · ${esc(v.publishedText || fmt.ago(v.publishedAt))}</div></div></div></td>
            <td class="num"><span class="pill good">${esc(String(v.multiple))}×</span></td>
            <td class="num">${esc(v.viewsText || fmt.count(v.views))}</td>
            <td class="num">${v.baselineViews ? esc(fmt.count(v.baselineViews)) : '—'}</td>
          </tr>`).join('')}</tbody>
      </table></div>` : '<p class="dim tiny">Not enough baseline data for this seed — try another niche or a wider window.</p>'}
    </section>

    <section class="card">
      <div class="card-head"><div><h2 class="card-title">Breakout channels</h2><p class="card-sub">Views per subscriber, weighted by recency and posting cadence. Track one to add it to Competitors.</p></div></div>
      ${breakouts.length ? `<div class="table-wrap"><table class="table">
        <thead><tr><th>Channel</th><th class="num">Subs</th><th class="num">Median views</th><th class="num">Views / sub</th><th></th></tr></thead>
        <tbody>${breakouts.map((c) => `
          <tr>
            <td><div class="vid-card"><img src="${esc(c.avatar || '')}" alt="" loading="lazy" style="border-radius:50%" /><div style="min-width:0"><a class="t" href="#/channel?input=${encodeURIComponent(c.id)}">${esc(c.title || c.id)}</a><div class="m">${esc(c.breakout.grade)} · ${esc(c.breakout.ratioLabel)}</div></div></div></td>
            <td class="num">${esc(c.subscribersText)}</td>
            <td class="num">${esc(c.medianViewsText)}</td>
            <td class="num">${esc(String(c.breakout.ratio))}×</td>
            <td class="num">${c.tracked ? '<span class="pill">tracked</span>' : `<button class="btn small ghost" data-track="${esc(c.id)}">Track</button>`}</td>
          </tr>`).join('')}</tbody>
      </table></div>` : '<p class="dim tiny">No channels with enough baseline data.</p>'}
    </section>
  `;

  document.getElementById('discoverForm').addEventListener('submit', (event) => {
    event.preventDefault();
    const form = event.target;
    location.hash = `#/discover?q=${encodeURIComponent(form.q.value.trim())}&upload=${form.upload.value}`;
  });

  view.querySelectorAll('[data-track]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      try {
        await api('/api/track/channels', { method: 'POST', body: { input: btn.dataset.track } });
        const done = document.createElement('span');
        done.className = 'pill';
        done.textContent = 'tracked';
        btn.replaceWith(done);
        toast('Channel tracked');
      } catch (err) {
        btn.disabled = false;
        toast(err.message, 'bad');
      }
    });
  });
}

/* ------------------------------------------------------------------ */
/* settings                                                            */
/* ------------------------------------------------------------------ */

async function renderSettings() {
  loading(2);
  const settings = await api('/api/settings').catch(() => ({}));
  state.settings = settings;

  view.innerHTML = `
    <div class="page-head">
      <div>
        <h1 class="page-title">Settings</h1>
        <p class="page-sub">videoQ runs entirely on your machine. Nothing is uploaded anywhere except the YouTube requests needed to fetch the numbers you asked for.</p>
      </div>
    </div>

    <div class="grid c2" style="margin-bottom:16px">
      <section class="card">
        <div class="card-head"><div><h2 class="card-title">Region & language</h2><p class="card-sub">Changes which autocomplete and search results you get.</p></div></div>
        <form id="regionForm">
          <label class="label">Region</label>
          <select class="select" name="region" style="margin-bottom:12px">
            ${['US', 'GB', 'CA', 'AU', 'IN', 'DE', 'FR', 'ES', 'BR', 'MX', 'JP', 'KR', 'NG', 'ZA', 'AE', 'TR'].map((r) => `<option ${settings.region === r ? 'selected' : ''}>${r}</option>`).join('')}
          </select>
          <label class="label">Language</label>
          <select class="select" name="language" style="margin-bottom:14px">
            ${[['en', 'English'], ['es', 'Español'], ['fr', 'Français'], ['de', 'Deutsch'], ['pt', 'Português'], ['ar', 'العربية'], ['hi', 'हिन्दी'], ['id', 'Bahasa Indonesia'], ['ja', '日本語'], ['ko', '한국어'], ['tr', 'Türkçe']].map(([code, name]) => `<option value="${code}" ${settings.language === code ? 'selected' : ''}>${name}</option>`).join('')}
          </select>
          <button class="btn" type="submit">Save</button>
        </form>
      </section>

      <section class="card">
        <div class="card-head">
          <div><h2 class="card-title">AI engine</h2><p class="card-sub">Defaults to your local Ollama server. Any OpenAI-compatible endpoint works too.</p></div>
          <span class="pill ${settings.llmConfigured ? 'good' : ''}" id="llmPill">${settings.llmConfigured ? 'LLM ready' : 'heuristics only'}</span>
        </div>
        <div class="chips" style="margin-bottom:12px">
          <button type="button" class="chip" data-preset="ollama">Ollama · local</button>
          <button type="button" class="chip" data-preset="openai">OpenAI</button>
          <button type="button" class="chip" data-preset="openrouter">OpenRouter</button>
        </div>
        <form id="llmForm">
          <label class="label">Endpoint</label>
          <input class="input" name="baseUrl" value="${esc(settings.llm?.baseUrl || '')}" placeholder="http://127.0.0.1:11434/v1" style="margin-bottom:12px" />
          <label class="label">API key <span class="dim">— leave blank to keep the stored one</span></label>
          <input class="input" name="apiKey" type="password" value="" placeholder="${settings.llm?.hasApiKey ? 'stored — blank keeps it' : 'not needed for Ollama'}" style="margin-bottom:12px" />
          <label class="label">Model</label>
          <div class="row" style="margin-bottom:12px">
            <select class="select" name="model" id="llmModel" style="flex:1;min-width:200px">
              <option value="${esc(settings.llm?.model || '')}">${esc(settings.llm?.model || '—')}</option>
            </select>
            <button type="button" class="btn ghost small" id="llmRefresh">List models</button>
          </div>
          <div style="display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px;margin-bottom:12px">
            <div><label class="label">Temperature</label><input class="input" name="temperature" type="number" step="0.1" min="0" max="2" value="${esc(String(settings.llm?.temperature ?? 0.8))}" /></div>
            <div><label class="label">Max tokens</label><input class="input" name="maxTokens" type="number" min="64" max="8192" step="50" value="${esc(String(settings.llm?.maxTokens ?? 900))}" /></div>
            <div><label class="label">Timeout (ms)</label><input class="input" name="timeoutMs" type="number" min="5000" step="10000" value="${esc(String(settings.llm?.timeoutMs ?? 240000))}" /></div>
          </div>
          <label class="row" style="gap:8px;margin-bottom:12px;font-size:12.5px">
            <input type="checkbox" name="enabled" ${settings.llm?.enabled !== false ? 'checked' : ''} style="width:auto" />
            <span>Use the LLM for AI Studio and Coach (heuristics still answer if it fails)</span>
          </label>
          <div class="row">
            <button class="btn" type="submit">Save AI settings</button>
            <button class="btn ghost" type="button" id="llmTest">Test connection</button>
          </div>
          <div class="tiny dim" id="llmStatus" style="margin-top:10px">${settings.llmConfigured ? 'Saved. Test to confirm the model actually answers.' : 'Nothing configured — heuristics answer.'}</div>
        </form>
      </section>
    </div>

    <section class="card" style="margin-bottom:16px">
      <div class="card-head">
        <div><h2 class="card-title">Your channel</h2><p class="card-sub">The channel videoQ treats as yours across the dashboard and the extension.</p></div>
        ${settings.myChannel?.title ? `<span class="pill good">${esc(settings.myChannel.title)}</span>` : '<span class="pill">not connected</span>'}
      </div>
      <form class="row" id="myChannelSettingsForm">
        <input class="input" name="input" value="${esc(settings.myChannel?.handle || settings.myChannel?.id || '')}" placeholder="@yourhandle or https://youtube.com/@yourhandle" style="flex:1;min-width:240px" />
        <button class="btn" type="submit">${settings.myChannel ? 'Reconnect' : 'Connect'}</button>
        ${settings.myChannel ? '<button class="btn ghost" type="button" id="myChannelSettingsClear">Disconnect</button>' : ''}
      </form>
      <p class="tiny dim" style="margin:10px 0 0">Public channel data only — no Google login. Watch time, impressions CTR and traffic sources live behind the YouTube Analytics API, which needs an OAuth client and quota; videoQ stays keyless on purpose.</p>
    </section>

    <section class="card" style="margin-bottom:16px">
      <div class="card-head"><div><h2 class="card-title">Chrome extension</h2><p class="card-sub">The overlay that puts videoQ numbers on youtube.com itself.</p></div></div>
      <ol class="list-plain" style="counter-reset:step">
        <li><span class="dim mono">1.</span><span>Open <code class="mono">chrome://extensions</code> and enable <strong>Developer mode</strong>.</span></li>
        <li><span class="dim mono">2.</span><span>Click <strong>Load unpacked</strong> and pick the <code class="mono">extension</code> folder inside videoQ.</span></li>
        <li><span class="dim mono">3.</span><span>Open any YouTube video. The videoQ panel appears under the video; search results get score badges.</span></li>
      </ol>
      <p class="tiny dim" style="margin:12px 0 0">The extension talks to this local dashboard (<span class="mono">http://localhost:4321</span>), so keep the server running while you browse.</p>
    </section>

    <section class="card">
      <div class="card-head"><div><h2 class="card-title">Local data</h2><p class="card-sub">Stored in <span class="mono">data/store.json</span> — settings, watchlist, snapshots, keyword history.</p></div></div>
      <div class="row">
        <button class="btn ghost" id="clearCache">Clear response cache</button>
        <button class="btn ghost" id="clearWatchlist">Clear watchlist</button>
      </div>
    </section>
  `;

  document.getElementById('myChannelSettingsForm').addEventListener('submit', async (event) => {
    event.preventDefault();
    const input = event.target.input.value.trim();
    if (!input) return;
    try {
      const saved = await api('/api/my-channel', { method: 'POST', body: { input } });
      toast(`Connected ${saved.channel.title}`);
      renderSettings();
    } catch (err) { toast(err.message, 'bad'); }
  });

  document.getElementById('myChannelSettingsClear')?.addEventListener('click', async () => {
    await api('/api/my-channel', { method: 'DELETE' });
    toast('Channel disconnected');
    renderSettings();
  });

  document.getElementById('regionForm').addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.target;
    try {
      state.settings = await api('/api/settings', { method: 'PUT', body: { region: form.region.value, language: form.language.value } });
      toast('Region saved');
      updateEngineBadge();
    } catch (err) { toast(err.message, 'bad'); }
  });

  const llmForm = document.getElementById('llmForm');
  const llmModel = document.getElementById('llmModel');
  const llmStatus = document.getElementById('llmStatus');

  const setLlmStatus = (text, tone = '') => {
    if (!llmStatus) return;
    llmStatus.className = `tiny ${tone}`;
    llmStatus.textContent = text;
  };

  async function loadModels(preferred) {
    setLlmStatus('Checking the endpoint for local models…');
    try {
      const data = await api(`/api/llm/models?baseUrl=${encodeURIComponent(llmForm.baseUrl.value.trim())}`);
      const names = (data.models || []).map((m) => m.name);
      const current = preferred || llmModel.value || names[0] || '';
      const merged = [...new Set([...names, current].filter(Boolean))];
      llmModel.innerHTML = merged.map((name) => `<option value="${esc(name)}" ${name === current ? 'selected' : ''}>${esc(name)}</option>`).join('') || '<option value="">—</option>';
      if (!names.length) {
        setLlmStatus(`Endpoint did not answer with a model list: ${data.error || 'no models found'}`, 'bad');
        return;
      }
      const detail = (data.models || []).find((m) => m.name === current);
      setLlmStatus(
        `${names.length} model${names.length === 1 ? '' : 's'} via ${data.provider}${detail?.parameters ? ` · ${detail.parameters}${detail.quantization ? ` ${detail.quantization}` : ''}` : ''}`,
        'good',
      );
    } catch (err) {
      setLlmStatus(err.message, 'bad');
    }
  }

  llmForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const body = {
      llm: {
        baseUrl: llmForm.baseUrl.value,
        model: llmModel.value || llmForm.model.value,
        temperature: Number(llmForm.temperature.value),
        maxTokens: Number(llmForm.maxTokens.value),
        timeoutMs: Number(llmForm.timeoutMs.value),
        enabled: llmForm.enabled.checked,
      },
    };
    if (llmForm.apiKey.value.trim()) body.llm.apiKey = llmForm.apiKey.value.trim();
    try {
      state.settings = await api('/api/settings', { method: 'PUT', body });
      toast(state.settings.llmConfigured ? 'AI engine saved' : 'LLM turned off — heuristics answer');
      updateEngineBadge();
      renderSettings();
    } catch (err) { toast(err.message, 'bad'); }
  });

  document.getElementById('llmTest').addEventListener('click', async (event) => {
    const button = event.currentTarget;
    button.disabled = true;
    setLlmStatus('Testing — a big local model can take 30–60s the first time…');
    try {
      const result = await api('/api/llm/test', {
        method: 'POST',
        body: { llm: { baseUrl: llmForm.baseUrl.value.trim(), model: llmModel.value, temperature: 0, maxTokens: 32 } },
      });
      if (result.ok) setLlmStatus(`Connected to ${result.model} in ${(result.latencyMs / 1000).toFixed(1)}s — “${String(result.reply || '').slice(0, 60)}”`, 'good');
      else setLlmStatus(result.error || 'Test failed', 'bad');
    } catch (err) {
      setLlmStatus(err.message, 'bad');
    }
    button.disabled = false;
  });

  document.getElementById('llmRefresh').addEventListener('click', () => loadModels(llmModel.value));

  const presets = {
    ollama: ['http://127.0.0.1:11434/v1', 'qwen3.8:27b-Q3'],
    openai: ['https://api.openai.com/v1', 'gpt-4o-mini'],
    openrouter: ['https://openrouter.ai/api/v1', 'openai/gpt-4o-mini'],
  };
  document.querySelectorAll('[data-preset]').forEach((button) => {
    button.addEventListener('click', () => {
      const preset = presets[button.dataset.preset];
      if (!preset) return;
      llmForm.baseUrl.value = preset[0];
      loadModels(preset[1]);
    });
  });

  loadModels(settings.llm?.model);

  document.getElementById('clearCache').addEventListener('click', async () => {
    await api('/api/cache', { method: 'DELETE' });
    toast('Cache cleared');
  });

  document.getElementById('clearWatchlist').addEventListener('click', async () => {
    const { channels } = await api('/api/track/channels');
    await Promise.all(channels.map((c) => api(`/api/track/channels/${encodeURIComponent(c.id)}`, { method: 'DELETE' })));
    toast('Watchlist cleared');
  });
}

/* ------------------------------------------------------------------ */
/* router                                                              */
/* ------------------------------------------------------------------ */

const ROUTES = {
  dashboard: renderDashboard,
  discover: renderDiscover,
  mychannel: renderMyChannel,
  keyword: renderKeyword,
  video: renderVideo,
  channel: renderChannel,
  competitors: renderCompetitors,
  ai: renderAI,
  trending: renderTrending,
  settings: renderSettings,
};

function parseRoute() {
  const raw = location.hash.replace(/^#\/?/, '') || 'dashboard';
  const [name, query = ''] = raw.split('?');
  return { name: ROUTES[name] ? name : 'dashboard', params: new URLSearchParams(query) };
}

function updateNav(name) {
  document.querySelectorAll('[data-nav]').forEach((link) => {
    link.classList.toggle('active', link.dataset.nav === name);
  });
}

function updateEngineBadge() {
  const badge = document.getElementById('engineBadge');
  if (!badge) return;
  badge.textContent = state.settings?.llmConfigured ? `LLM: ${state.settings.llm.model}` : 'heuristic engine';
}

/* Views are stateless: their content lives in the hash query (#/video?id=…).
   Sidebar links are bare hashes, so leaving a view and coming back used to
   reopen an empty form and throw the analysis away. Remember the last query per
   view (session-scoped, so a new tab still starts clean) and restore it when a
   link arrives without one. */
const LAST_QUERY_KEY = 'vq:lastQuery';
// Params that describe an action rather than a subject — restoring ?edit=1 would
// reopen the "switch channel" form every time you click My Channel.
const EPHEMERAL_PARAMS = new Set(['edit']);

function lastQueries() {
  try {
    return JSON.parse(sessionStorage.getItem(LAST_QUERY_KEY) || '{}') || {};
  } catch {
    return {};
  }
}

function rememberQuery(name, params) {
  const keep = new URLSearchParams();
  for (const [key, value] of params) {
    if (!EPHEMERAL_PARAMS.has(key) && value) keep.set(key, value);
  }
  const query = keep.toString();
  if (!query) return;
  try {
    const all = lastQueries();
    all[name] = query;
    sessionStorage.setItem(LAST_QUERY_KEY, JSON.stringify(all));
  } catch {
    /* storage blocked (private mode, quota) — the view just reopens empty */
  }
}

let currentRender = 0;

async function route() {
  const parsed = parseRoute();
  const name = parsed.name;
  let params = parsed.params;

  // A query with real values is the user asking for something new — record it.
  if ([...params.keys()].some((key) => params.get(key))) {
    rememberQuery(name, params);
  } else {
    const saved = lastQueries()[name];
    if (saved) {
      params = new URLSearchParams(saved);
      // Reflect the restored state in the URL so a reload lands on it too.
      history.replaceState(null, '', `#/${name}?${saved}`);
    }
  }

  updateNav(name);
  document.querySelector('.sidebar')?.classList.remove('open');
  const token = ++currentRender;
  // Close the mobile sidebar before the async view renders.
  await ROUTES[name](params).catch((err) => {
    if (token === currentRender) {
      view.innerHTML = emptyState('Something went wrong', err.message);
    }
  });
  if (token !== currentRender) return;
  window.scrollTo({ top: 0, behavior: 'instant' in window ? 'instant' : 'auto' });
}

/* omnibox: decide whether the query is a keyword, channel or video */

function submitOmni(raw, mode) {
  const value = String(raw || '').trim();
  if (!value) return;
  const chosen =
    mode && mode !== 'auto'
      ? mode
      : /^UC[\w-]{22}$/.test(value) || value.includes('/@') || value.startsWith('@') || /youtube\.com\/(channel|c)\//.test(value)
        ? 'channel'
        : videoIdOf(value) && /youtu\.?be|youtube\.com/.test(value)
          ? 'video'
          : 'keyword';

  if (chosen === 'channel') location.hash = `#/channel?input=${encodeURIComponent(value)}`;
  else if (chosen === 'video') location.hash = `#/video?id=${encodeURIComponent(videoIdOf(value) || value)}`;
  else location.hash = `#/keyword?q=${encodeURIComponent(value)}`;
}

document.getElementById('omniForm').addEventListener('submit', (event) => {
  event.preventDefault();
  submitOmni(document.getElementById('omniInput').value, document.getElementById('omniMode').value);
});

document.getElementById('menuBtn').addEventListener('click', (event) => {
  // Keep the click from reaching the outside-click closer below, which would
  // otherwise close the drawer in the same tick it opened.
  event.stopPropagation();
  document.querySelector('.sidebar')?.classList.toggle('open');
});

// The mobile drawer has no scrim, so a keyboard user or a click on the page had no
// way out except picking a nav link. Escape and any outside click now close it.
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') document.querySelector('.sidebar')?.classList.remove('open');
});
document.addEventListener('click', (event) => {
  const sidebar = document.querySelector('.sidebar');
  if (!sidebar || !sidebar.classList.contains('open')) return;
  if (!sidebar.contains(event.target)) sidebar.classList.remove('open');
});

// A link to the page you are already on fires no hashchange, so clicking the brand or
// the active nav item looked dead. Re-run the view instead.
document.querySelectorAll('.sidebar a[href^="#/"]').forEach((link) => {
  link.addEventListener('click', () => {
    if (link.getAttribute('href') === location.hash) route();
  });
});

window.addEventListener('hashchange', route);

/* boot */

function setStatus(cls, text) {
  const status = document.getElementById('serverStatus');
  if (!status) return;
  status.classList.remove('ok', 'bad');
  if (cls) status.classList.add(cls);
  status.innerHTML = `<span class="dot"></span>${text}`;
}

async function checkHealth() {
  try {
    const health = await api('/api/health');
    setStatus('ok', `server up · ${health.dataSource}`);
    document.getElementById('footerMeta').textContent = `v${health.version} · uptime ${health.uptime}s`;
    return true;
  } catch {
    setStatus('bad', 'server unreachable');
    return false;
  }
}

async function boot() {
  await checkHealth();
  // The dot keeps saying "server up" long after the process died if this is a one-shot
  // check, so poll — and recheck as soon as the tab is visible again.
  setInterval(checkHealth, 30_000);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) checkHealth();
  });
  try {
    state.settings = await api('/api/settings');
  } catch {
    state.settings = null;
  }
  updateEngineBadge();
  route();
}

boot();
