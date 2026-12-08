/**
 * videoQ upload optimizer for studio.youtube.com.
 *
 * Watches the upload / edit form, reads the title, description and tags as you
 * type, and shows a live 0–100 optimize score with the same engine the
 * dashboard uses (POST /api/score). It also shows the channel's best-performing
 * weekday, read from public upload history via GET /api/best-time.
 */
(() => {
  if (window.__videoqStudioLoaded) return;
  window.__videoqStudioLoaded = true;

  const DEFAULTS = { videoqBase: 'http://localhost:4321', showStudio: true, videoqRegion: 'US' };
  let settings = { ...DEFAULTS };
  let panel = null;
  let titleChip = null;
  let scoreTimer = null;
  let pollTimer = null;
  let lastPayload = '';
  let bestTime = null;
  let collapsed = false;

  try {
    chrome.storage.local.get(Object.keys(DEFAULTS)).then((stored) => {
      settings = { ...settings, ...stored };
      if (!settings.showStudio) document.getElementById('videoq-studio')?.remove();
    });
    chrome.storage.onChanged.addListener((changes) => {
      for (const [key, { newValue }] of Object.entries(changes)) {
        if (key in settings) settings[key] = newValue;
      }
    });
  } catch {
    /* no extension context */
  }

  const BASE = () => (settings.videoqBase || DEFAULTS.videoqBase).replace(/\/+$/, '');

  function request(path, options) {
    return new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage({ type: 'videoq:request', path, options }, (reply) => {
          if (chrome.runtime.lastError) return resolve({ ok: false, error: chrome.runtime.lastError.message });
          resolve(reply || { ok: false, error: 'No response' });
        });
      } catch (err) {
        resolve({ ok: false, error: String(err) });
      }
    });
  }

  const cls = (v) => (v >= 70 ? 'vq-good' : v >= 45 ? 'vq-warn' : 'vq-bad');
  const color = (v) => (v >= 70 ? '#2ee6a8' : v >= 45 ? '#ffc857' : '#ff5470');

  /* ---------------- form reading ---------------- */

  const readText = (node) => (node ? (node.innerText || node.textContent || '').trim() : '');

  function findField(matchers) {
    for (const selector of matchers) {
      const node = document.querySelector(selector);
      if (node) return node;
    }
    return null;
  }

  function findTitle() {
    return findField([
      'ytcp-video-title #textbox',
      'ytcp-video-title [contenteditable="true"]',
      '#textbox[aria-label*="title" i]',
      'div[contenteditable="true"][aria-label*="title" i]',
    ]);
  }

  function findDescription() {
    return findField([
      'ytcp-social-suggestions-textbox #textbox',
      'ytcp-social-suggestions-textbox [contenteditable="true"]',
      '#textbox[aria-label*="description" i]',
      'div[contenteditable="true"][aria-label*="description" i]',
    ]);
  }

  function findTags() {
    const direct = findField([
      '#textbox[aria-label*="tag" i]',
      'div[contenteditable="true"][aria-label*="tag" i]',
    ]);
    if (direct) return direct;

    // Tags live inside a form container whose label says "Tags".
    const labels = [...document.querySelectorAll('ytcp-form-input-container, ytcp-video-metadata-editor-sidepanel div, label')];
    for (const label of labels) {
      if (/^\s*tags\s*$/i.test(readText(label)) || /tags \(optional\)/i.test(readText(label))) {
        const scope = label.closest('ytcp-form-input-container') || label.parentElement?.parentElement;
        const box = scope?.querySelector('#textbox, [contenteditable="true"], textarea');
        if (box) return box;
      }
    }
    return null;
  }

  function readForm() {
    const titleEl = findTitle();
    const descriptionEl = findDescription();
    const tagsEl = findTags();
    const tagsRaw = tagsEl ? readText(tagsEl) : '';
    return {
      titleEl,
      descriptionEl,
      tagsEl,
      title: readText(titleEl),
      description: readText(descriptionEl),
      tags: tagsRaw,
      tagsList: tagsRaw.split(/[,\n]/).map((t) => t.trim()).filter(Boolean),
    };
  }

  function deriveKeyword(title) {
    const stop = new Set(['the', 'and', 'for', 'with', 'how', 'to', 'my', 'your', 'a', 'an', 'of', 'in', 'on', 'is', 'it', 'this', 'that', 'you', 'i', 'we', 'best', 'new']);
    return title
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter((w) => w.length > 2 && !stop.has(w))
      // Three words keeps the phrase contiguous often enough to be a usable
      // keyword ("ai video editing"), where four tends to invent a phrase
      // nobody would ever search.
      .slice(0, 3)
      .join(' ');
  }

  /* ---------------- panel ---------------- */

  function ensurePanel() {
    if (panel && document.body.contains(panel)) return panel;
    panel = document.createElement('div');
    panel.id = 'videoq-studio';
    panel.className = 'videoq-panel videoq-studio-panel';
    panel.innerHTML = `
      <div class="videoq-head">
        <span class="videoq-logo">video<b>Q</b></span>
        <span class="videoq-head-right">
          <span class="videoq-muted" data-role="status">waiting for the upload form…</span>
          <button class="videoq-close" data-role="collapse" title="Collapse">–</button>
        </span>
      </div>
      <div data-role="body"></div>`;
    document.body.appendChild(panel);

    panel.querySelector('[data-role="collapse"]').addEventListener('click', () => {
      collapsed = !collapsed;
      panel.classList.toggle('collapsed', collapsed);
      panel.querySelector('[data-role="collapse"]').textContent = collapsed ? '+' : '–';
    });
    return panel;
  }

  function renderScore(data, form) {
    const node = ensurePanel();
    const body = node.querySelector('[data-role="body"]');
    node.querySelector('[data-role="status"]').textContent = 'live';

    const keyword = deriveKeyword(form.title);
    body.innerHTML = `
      <div class="videoq-score-row">
        <div class="videoq-big" style="color:${color(data.seo)};border-color:${color(data.seo)}">${data.seo}</div>
        <div>
          <strong>Optimize score · ${data.grade}</strong>
          <em>Title ${data.title.score} · Description ${data.description.score} · Tags ${data.tags.score}</em>
          <em>${form.title.length}/100 title chars · ${data.tags.count} tags</em>
        </div>
      </div>

      <div class="videoq-scores">
        <div><span>Title</span><b class="${cls(data.title.score)}">${data.title.score}</b><i style="width:${data.title.score}%;background:${color(data.title.score)}"></i></div>
        <div><span>Description</span><b class="${cls(data.description.score)}">${data.description.score}</b><i style="width:${data.description.score}%;background:${color(data.description.score)}"></i></div>
        <div><span>Tags</span><b class="${cls(data.tags.score)}">${data.tags.score}</b><i style="width:${data.tags.score}%;background:${color(data.tags.score)}"></i></div>
      </div>

      ${data.suggestions.length
        ? `<ul class="videoq-suggest">${data.suggestions.slice(0, 4).map((s) => `<li><b>${s.area}</b> ${s.text}</li>`).join('')}</ul>`
        : '<div class="videoq-fix">Everything checks out — ready to publish.</div>'}

      ${bestTime?.recommended
        ? `<div class="videoq-best">Best day on this channel: <b>${bestTime.recommended.day}</b> · ${bestTime.recommended.medianViewsText} median views (${bestTime.sampleSize} uploads)</div>`
        : ''}

      <div class="videoq-foot">
        <a class="videoq-btn" href="${BASE()}/#/ai?tab=titles" target="_blank" rel="noopener">Title ideas</a>
        <a class="videoq-btn ghost" href="${BASE()}/#/keyword?q=${encodeURIComponent(keyword)}" target="_blank" rel="noopener">Keyword research</a>
        <a class="videoq-btn ghost" href="${BASE()}/#/ai?tab=tags" target="_blank" rel="noopener">Tag ideas</a>
      </div>`;
  }

  function renderTitleChip(score, chars) {
    const titleEl = findTitle();
    if (!titleEl) return;
    const host = titleEl.closest('ytcp-video-title') || titleEl.parentElement;
    if (!host) return;
    if (!titleChip || !host.contains(titleChip)) {
      titleChip = document.createElement('span');
      titleChip.id = 'videoq-title-chip';
      titleChip.className = 'videoq-title-chip';
      host.style.position = host.style.position || 'relative';
      host.appendChild(titleChip);
    }
    titleChip.className = `videoq-title-chip ${cls(score)}`;
    titleChip.textContent = `vQ ${score} · ${chars}`;
    titleChip.title = `videoQ title score ${score}/100 · ${chars} characters`;
  }

  async function scoreNow() {
    const form = readForm();
    if (!form.title) {
      ensurePanel().querySelector('[data-role="status"]').textContent = 'add a title to score';
      return;
    }
    const payload = `${form.title}|${form.description.length}|${form.tagsList.join(',')}`;
    if (payload === lastPayload) return;
    lastPayload = payload;

    const reply = await request('/api/score', {
      method: 'POST',
      body: {
        title: form.title,
        description: form.description,
        tags: form.tagsList,
        keyword: deriveKeyword(form.title),
      },
    });
    if (!reply.ok) {
      ensurePanel().querySelector('[data-role="status"]').textContent = reply.error;
      return;
    }
    renderScore(reply.data, form);
    renderTitleChip(reply.data.title.score, form.title.length);
  }

  async function loadBestTime() {
    const match = location.pathname.match(/\/channel\/(UC[\w-]{22})/);
    if (!match || bestTime) return;
    const reply = await request(`/api/best-time?id=${match[1]}`);
    if (reply.ok) {
      bestTime = reply.data;
      if (panel && lastPayload) scoreNow();
    }
  }

  /* ---------------- lifecycle ---------------- */

  function formVisible() {
    return Boolean(
      document.querySelector('ytcp-uploads-dialog') ||
        document.querySelector('ytcp-video-metadata-editor') ||
        document.querySelector('ytcp-video-title #textbox'),
    );
  }

  function tick() {
    if (!settings.showStudio) return;
    if (!formVisible()) {
      panel?.remove();
      panel = null;
      titleChip?.remove();
      titleChip = null;
      lastPayload = '';
      return;
    }
    ensurePanel();
    if (!bestTime) loadBestTime();
    clearTimeout(scoreTimer);
    scoreTimer = setTimeout(scoreNow, 650);
  }

  const observer = new MutationObserver(() => {
    if (formVisible()) tick();
  });
  observer.observe(document.documentElement, { childList: true, subtree: true });

  pollTimer = setInterval(tick, 2500);

  window.addEventListener('beforeunload', () => {
    clearInterval(pollTimer);
    observer.disconnect();
  });

  tick();
})();
