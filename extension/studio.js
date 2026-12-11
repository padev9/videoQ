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

  const readText = (node) => {
    if (!node) return '';
    if (typeof node.value === 'string' && node.value.trim()) return node.value.trim(); // textarea/input
    return (node.innerText || node.textContent || '').trim();
  };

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
    const direct = findField([
      'ytcp-video-description #textbox',
      'ytcp-video-description [contenteditable="true"]',
      'ytcp-social-suggestions-textbox #textbox',
      'ytcp-social-suggestions-textbox [contenteditable="true"]',
      '#textbox[aria-label*="description" i]',
      '#textbox[aria-label*="describe" i]',
      'div[contenteditable="true"][aria-label*="description" i]',
    ]);
    if (readText(direct).length > 130) return direct;

    // Studio changes its editor markup often, and a wrong match silently reads
    // an empty box. Fall back to the biggest free-text field in the form: the
    // description is always the longest one.
    const candidates = [
      ...document.querySelectorAll(
        'ytcp-video-metadata-editor [contenteditable="true"], ytcp-uploads-dialog [contenteditable="true"], #textbox[contenteditable="true"]',
      ),
    ].filter((node) => node !== findTitle() && readText(node).length > 130);
    candidates.sort((a, b) => readText(b).length - readText(a).length);
    return candidates[0] || direct;
  }

  function tagScope() {
    return findField([
      'ytcp-free-text-chip-bar',
      'ytcp-chip-bar',
      '#tags-container',
      'ytcp-form-input-container[form-input-name="tags"]',
    ]);
  }

  function showMoreButton() {
    return [...document.querySelectorAll('ytcp-button, button, tp-yt-paper-button')].find(
      (b) => /^\s*show more\s*$/i.test(readText(b)),
    );
  }

  /** Tags come back as an array: Studio stores them as chips, not one string. */
  function findTags() {
    const scope = tagScope();
    if (scope) {
      const chips = [...scope.querySelectorAll('ytcp-chip')];
      const texts = (chips.length
        ? chips.map((c) => readText(c.querySelector('.chip-text') || c.querySelector('.text') || c))
        : [...scope.querySelectorAll('.chip-text')].map(readText)
      )
        .map((t) => t.replace(/[\u00d7\u2715\u2716]+$/g, '').trim())
        .filter((t) => t && t.length < 60 && !t.includes('\n'));
      if (texts.length) return [...new Set(texts)];
    }

    // Fallback for older layouts that use a plain text box.
    const direct = findField([
      '#textbox[aria-label*="tag" i]',
      'div[contenteditable="true"][aria-label*="tag" i]',
      'input[aria-label*="tag" i]',
    ]);
    const text = readText(direct);
    return text ? text.split(/[,\n]/).map((t) => t.trim()).filter(Boolean) : [];
  }

  function readForm() {
    const titleEl = findTitle();
    const descriptionEl = findDescription();
    const tagsList = findTags();
    return {
      titleEl,
      descriptionEl,
      tagsEl: tagScope(),
      title: readText(titleEl),
      description: readText(descriptionEl),
      tags: tagsList.join(', '),
      tagsList,
    };
  }

  /**
   * Keyword the panel scores against. It has to be a phrase that can actually
   * appear in the title, so the words are only trimmed from the ends — never
   * from the middle. Dropping a short word like "al" used to turn
   * "Memorize Surah Al Baqarah" into "memorize surah baqarah", which then
   * failed its own "keyword in title" check.
   */
  function deriveKeyword(title) {
    const stop = new Set(['the', 'and', 'for', 'with', 'how', 'to', 'my', 'your', 'a', 'an', 'of', 'in', 'on', 'is', 'it', 'this', 'that', 'you', 'i', 'we', 'best', 'new']);
    const head = String(title || '').split(/[|:—–(#]/)[0].trim();
    const tokens = head.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter(Boolean);
    while (tokens.length && stop.has(tokens[0])) tokens.shift();
    const phrase = tokens.slice(0, 4);
    while (phrase.length && stop.has(phrase[phrase.length - 1])) phrase.pop();
    return phrase.join(' ');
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
          <em>${form.title.length}/100 title chars · tags read: ${form.tagsList.length}</em>
          <em>desc read: ${data.description.chars} chars · ${data.description.hashtags ?? 0} # · ${data.description.links ?? 0} links</em>
          <em>keyword checked: <b>${keyword || '— (no title yet)'}</b> · derived from the title</em>
          ${!form.tagsList.length && showMoreButton()
            ? '<em>tags field is collapsed in Studio — click "Show more" so they can be scored</em>'
            : ''}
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
    // Fingerprint the whole text: comparing only the description's length
    // meant an edit that kept the character count (rewording, replacing a
    // sentence) never triggered a rescore.
    const payload = `${form.title}|${form.description}|${form.tagsList.join(',')}`;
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
      lastPayload = ''; // let the next tick retry the same text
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
