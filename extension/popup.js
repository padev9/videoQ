/*
 * videoQ popup.
 *
 * Layout mirrors a creator dashboard: a channel strip, three tabs (Channel,
 * This page, Keyword) and a footer of destinations. Every number comes from the
 * local videoQ server through the background service worker.
 */

const DEFAULTS = { videoqBase: 'http://localhost:4321', videoqRegion: 'US' };
const $ = (id) => document.getElementById(id);

const esc = (value) =>
  String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

const fmt = (n) => {
  if (n == null || Number.isNaN(n)) return '—';
  if (n >= 1e9) return `${(n / 1e9).toFixed(1).replace(/\.0$/, '')}B`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(1).replace(/\.0$/, '')}M`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(1).replace(/\.0$/, '')}K`;
  return String(Math.round(n));
};
const vph = (v) => (v == null ? '—' : v >= 1000 ? fmt(v) : String(Math.round(v)));
const cls = (v) => (v >= 70 ? 'good' : v >= 45 ? 'warn' : 'bad');
const outlier = (v) => (v == null ? '—' : v > 99 ? '99×+' : `${v}×`);

let base = DEFAULTS.videoqBase;

function request(path, options) {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage({ type: 'videoq:request', path, options }, (reply) => {
      if (chrome.runtime.lastError) return resolve({ ok: false, error: chrome.runtime.lastError.message });
      resolve(reply || { ok: false, error: 'No response from the extension worker' });
    });
  });
}

const openTab = (url) => chrome.tabs.create({ url });

/* ---------------- tabs ---------------- */

document.querySelectorAll('nav button').forEach((button) => {
  button.addEventListener('click', () => {
    document.querySelectorAll('nav button').forEach((b) => b.classList.toggle('active', b === button));
    document.querySelectorAll('.pane').forEach((pane) => pane.classList.toggle('active', pane.id === `pane-${button.dataset.pane}`));
  });
});

const showPane = (name) => document.querySelector(`nav button[data-pane="${name}"]`)?.click();

/* ---------------- channel ---------------- */

async function renderChannel() {
  const body = $('chanBody');
  const reply = await request('/api/my-channel/overview');

  if (!reply.ok) {
    $('chanName').textContent = 'Connect your channel';
    $('chanMeta').textContent = reply.error || 'open the dashboard to pick one';
    body.innerHTML = `
      <div class="empty">
        <b>No channel connected yet</b>
        videoQ can show one channel as <em>yours</em>: latest-upload scorecard, best upload day and keyword gaps.
        <div class="row" style="justify-content:center;margin-top:12px">
          <button class="primary" id="connectMine">Connect in dashboard</button>
        </div>
      </div>`;
    $('connectMine').addEventListener('click', () => openTab(`${base}/#/mychannel`));
    return;
  }

  const { channel, audit, latest, videos, stats, keywordIdeas } = reply.data;
  $('chanAvatar').src = channel.avatar || '';
  $('chanName').textContent = channel.title;
  $('chanMeta').textContent = `${channel.subscribersText || fmt(channel.subscribers)} subscribers${channel.handle ? ` · ${channel.handle}` : ''}`;

  body.innerHTML = `
    <div class="card">
      <div class="grid">
        <div class="tile"><span>Audit</span><strong class="${cls(audit.score)}">${audit.score}</strong><em>grade ${esc(audit.grade)} · ${videos.length} uploads</em></div>
        <div class="tile"><span>Median views</span><strong>${fmt(stats.medianViews)}</strong><em>recent uploads</em></div>
        <div class="tile"><span>Uploads / week</span><strong>${audit.videosPerWeek ?? '—'}</strong><em>${audit.videosPerWeek >= 1 ? 'on pace' : 'slow down and focus'}</em></div>
        <div class="tile"><span>Shorts</span><strong>${stats.shorts}</strong><em>of last ${videos.length}</em></div>
      </div>
    </div>

    ${latest ? `
      <div class="card">
        <div class="card-head"><span class="card-title">Latest upload</span><span class="pill ${cls(latest.titleScore)}">title ${latest.titleScore}</span></div>
        <div class="vid">
          <img src="${esc(latest.thumbnail || `https://i.ytimg.com/vi/${latest.id}/mqdefault.jpg`)}" alt="" />
          <div style="min-width:0">
            <div class="t">${esc(latest.title)}</div>
            <div class="m">${fmt(latest.views)} views · ${vph(latest.vph)}/hr${latest.vphLifetime ? ' lifetime' : ''}${latest.outlier ? ` · ${outlier(latest.outlier)} median` : ''}</div>
          </div>
        </div>
        ${audit.topFixes?.[0] ? `<div class="fix"><b>Next fix:</b> ${esc(audit.topFixes[0].fix)}</div>` : ''}
        <div class="row" style="margin-top:9px">
          <button class="ghost" id="openLatest">Analyse this video</button>
        </div>
      </div>` : ''}

    ${keywordIdeas?.length ? `
      <div class="card">
        <div class="card-head"><span class="card-title">Keyword gaps</span></div>
        <div class="chips">
          ${keywordIdeas.slice(0, 6).map((k) => `<button class="chip" data-kw="${esc(k.keyword)}">${esc(k.keyword)}</button>`).join('')}
        </div>
      </div>` : ''}
  `;

  $('openLatest')?.addEventListener('click', () => openTab(`${base}/#/video?id=${latest.id}`));
  body.querySelectorAll('[data-kw]').forEach((chip) => chip.addEventListener('click', () => {
    $('kw').value = chip.dataset.kw;
    showPane('keyword');
    scoreKeyword(chip.dataset.kw);
  }));
}

/* ---------------- this page ---------------- */

async function renderPage() {
  const body = $('pageBody');
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const url = tab?.url || '';

  if (/youtube\.com\/watch/.test(url)) {
    const id = new URL(url).searchParams.get('v');
    // The popup is opened on purpose, usually right after an edit — skip the
    // cache so the title and description are the current ones.
    const reply = await request(`/api/video?id=${encodeURIComponent(id)}&fresh=1`);
    if (!reply.ok) {
      body.innerHTML = `<div class="card muted">${esc(reply.error)}</div>`;
      return;
    }
    const { video, metrics, bestTime } = reply.data;
    body.innerHTML = `
      <div class="card">
        <div class="vid" style="margin-bottom:10px">
          <img src="${esc(video.thumbnail || `https://i.ytimg.com/vi/${video.id}/mqdefault.jpg`)}" alt="" />
          <div style="min-width:0"><div class="t">${esc(video.title)}</div><div class="m">${esc(video.channel?.name || '')}</div></div>
        </div>
        <div class="grid">
          <div class="tile"><span>Views / hour</span><strong>${esc(metrics.vphText || vph(metrics.vph))}</strong><em>${metrics.vphVsChannel ? `${metrics.vphVsChannel}× channel avg` : `${fmt(video.views)} views`}</em></div>
          <div class="tile"><span>Outlier</span><strong>${outlier(metrics.outlier)}</strong><em>${esc(metrics.outlierLabel || 'vs channel median')}</em></div>
        </div>
        <div class="scores" style="margin-top:8px">
          <div><span class="${cls(metrics.title.score)}">${metrics.title.score}</span><em>Title</em></div>
          <div><span class="${cls(metrics.description.score)}">${metrics.description.score}</span><em>Description</em></div>
          <div><span class="${cls(metrics.tags.score)}">${metrics.tags.score}</span><em>Tags</em></div>
        </div>
        <div class="row between" style="margin-top:10px">
          <span class="pill">${bestTime?.recommended ? `best day ${esc(bestTime.recommended.day.slice(0, 3))}` : 'no day data'}</span>
          <button class="primary" id="openVideo">Full analysis</button>
        </div>
      </div>`;
    $('openVideo').addEventListener('click', () => openTab(`${base}/#/video?id=${id}`));
    return;
  }

  if (/youtube\.com\/results/.test(url)) {
    const query = new URL(url).searchParams.get('search_query') || '';
    $('kw').value = query;
    if (!query) {
      body.innerHTML = '<div class="card muted">Search page detected, but there is no query in the URL.</div>';
      return;
    }
    showPane('keyword');
    scoreKeyword(query);
    return;
  }

  if (/youtube\.com\/(@|channel\/|c\/|user\/)/.test(url)) {
    const reply = await request(`/api/channel?input=${encodeURIComponent(url)}`);
    if (!reply.ok) {
      body.innerHTML = `<div class="card muted">${esc(reply.error)}</div>`;
      return;
    }
    const { channel, audit, stats } = reply.data;
    body.innerHTML = `
      <div class="card">
        <div class="vid" style="margin-bottom:10px;align-items:center">
          <img src="${esc(channel.avatar)}" alt="" style="width:34px;height:34px;border-radius:50%" />
          <div style="min-width:0"><div class="t">${esc(channel.title)}</div><div class="m">${esc(channel.subscribersText || '')}</div></div>
        </div>
        <div class="grid">
          <div class="tile"><span>Audit</span><strong class="${cls(audit.score)}">${audit.score}</strong><em>grade ${esc(audit.grade)}</em></div>
          <div class="tile"><span>Median views</span><strong>${fmt(stats.medianViews)}</strong><em>recent uploads</em></div>
          <div class="tile"><span>Uploads / wk</span><strong>${audit.videosPerWeek ?? '—'}</strong><em>${audit.videosPerWeek >= 1 ? 'on pace' : 'slow'}</em></div>
          <div class="tile"><span>Shorts</span><strong>${stats.shorts}</strong><em>of last ${reply.data.videos.length}</em></div>
        </div>
        ${audit.topFixes[0] ? `<div class="fix">${esc(audit.topFixes[0].fix)}</div>` : ''}
        <div class="row" style="margin-top:9px"><button class="primary" id="openChan">Full audit</button></div>
      </div>`;
    $('openChan').addEventListener('click', () => openTab(`${base}/#/channel?input=${encodeURIComponent(channel.id)}`));
    return;
  }

  body.innerHTML = '<div class="card muted">Open a YouTube video, search or channel page for its numbers here — or pick <b>Channel</b> to see your own.</div>';
}

/* ---------------- keyword ---------------- */

async function scoreKeyword(query, target = $('kwResult')) {
  const keyword = String(query || '').trim();
  if (!keyword) return;
  target.innerHTML = '<div class="card muted">Scoring — pulling the live search results…</div>';
  const reply = await request(`/api/keyword?q=${encodeURIComponent(keyword)}`);
  if (!reply.ok) {
    target.innerHTML = `<div class="card muted">${esc(reply.error)}</div>`;
    return;
  }
  const r = reply.data;
  target.innerHTML = `
    <div class="card">
      <div class="scores">
        <div><span class="${cls(r.volume)}">${r.volume}</span><em>Demand</em></div>
        <div><span class="${cls(100 - r.difficulty)}">${r.difficulty}</span><em>Difficulty</em></div>
        <div><span class="${cls(r.opportunity)}">${r.opportunity}</span><em>Opportunity</em></div>
      </div>
      <div class="muted" style="margin-top:9px">${esc(r.grade)} · median ${fmt(r.medianViews)} views · ${r.freshShare}% uploaded in 30 days</div>
      <div style="margin-top:8px">
        ${(r.related || []).slice(0, 5).map((k) => `<div class="kwrow" data-kw="${esc(k.keyword)}"><span>${esc(k.keyword)}</span><b>${k.volume}</b></div>`).join('')}
      </div>
      <div class="row" style="margin-top:9px"><button class="primary" id="openKw">Open report</button></div>
    </div>`;
  $('openKw')?.addEventListener('click', () => openTab(`${base}/#/keyword?q=${encodeURIComponent(keyword)}`));
  target.querySelectorAll('[data-kw]').forEach((row) => row.addEventListener('click', () => {
    $('kw').value = row.dataset.kw;
    scoreKeyword(row.dataset.kw);
  }));
}

/* ---------------- boot ---------------- */

async function boot() {
  const stored = await chrome.storage.local.get(Object.keys(DEFAULTS));
  base = String(stored.videoqBase || DEFAULTS.videoqBase).replace(/\/+$/, '');

  const health = await request('/api/health');
  $('dot').className = `dot ${health.ok ? 'ok' : 'bad'}`;
  $('dot').title = health.ok ? `videoQ server v${health.data.version}` : 'videoQ server offline';

  $('chanBar').addEventListener('click', () => openTab(`${base}/#/mychannel`));
  $('openOptions').addEventListener('click', () => chrome.runtime.openOptionsPage());
  $('openDash').addEventListener('click', (event) => { event.preventDefault(); openTab(`${base}/#/dashboard`); });
  $('openMine').addEventListener('click', (event) => { event.preventDefault(); openTab(`${base}/#/mychannel`); });
  $('openSettings').addEventListener('click', (event) => { event.preventDefault(); openTab(`${base}/#/settings`); });
  $('scoreBtn').addEventListener('click', () => scoreKeyword($('kw').value));
  $('kw').addEventListener('keydown', (event) => { if (event.key === 'Enter') scoreKeyword($('kw').value); });

  if (!health.ok) {
    const message = `<div class="card"><div class="bad" style="font-weight:600;margin-bottom:4px">Server offline</div><div class="muted">${esc(health.error || 'Start it with "npm start" in the videoQ folder.')}</div></div>`;
    $('chanBody').innerHTML = message;
    $('pageBody').innerHTML = message;
    return;
  }

  await Promise.all([renderChannel(), renderPage()]);
}

boot();
