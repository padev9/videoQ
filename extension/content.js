/**
 * videoQ content script for youtube.com.
 *
 * Overlays videoQ numbers on the pages creators actually work in:
 *   /watch     → SEO + VPH + outlier + engagement panel, keyword and tag chips,
 *                best day to publish, thumbnail readability preview
 *   /results   → keyword opportunity chip, per-result strength badges,
 *                hover-to-enlarge thumbnail comparison
 *   / (feed)   → hover stats (VPH, age, views) on any video card
 *   /@ /channel → floating audit card
 *
 * Everything is fetched from the local videoQ server through the service
 * worker, so no page CSP or CORS rules apply.
 */
(() => {
  if (window.__videoqLoaded) return;
  window.__videoqLoaded = true;

  const DEFAULTS = {
    videoqBase: 'http://localhost:4321',
    showWatch: true,
    showSearch: true,
    showBrowse: true,
    showChannel: true,
    showThumbCompare: true,
  };

  let settings = { ...DEFAULTS };
  const liteCache = new Map();

  try {
    chrome.storage.local.get(Object.keys(DEFAULTS)).then((stored) => {
      settings = { ...settings, ...stored };
    });
    chrome.storage.onChanged.addListener((changes) => {
      for (const [key, { newValue }] of Object.entries(changes)) {
        if (key in settings) settings[key] = newValue;
      }
    });
  } catch {
    /* running without extension APIs (e.g. injected manually) */
  }

  /* ---------------- plumbing ---------------- */

  function request(path, options) {
    return new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage({ type: 'videoq:request', path, options }, (reply) => {
          if (chrome.runtime.lastError) return resolve({ ok: false, error: chrome.runtime.lastError.message });
          resolve(reply || { ok: false, error: 'No response from videoQ' });
        });
      } catch (err) {
        resolve({ ok: false, error: String(err) });
      }
    });
  }

  const BASE = () => (settings.videoqBase || DEFAULTS.videoqBase).replace(/\/+$/, '');

  const fmt = (n) => {
    if (n == null || Number.isNaN(n)) return '—';
    if (n >= 1e9) return `${(n / 1e9).toFixed(1)}B`;
    if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
    if (n >= 1e3) return `${(n / 1e3).toFixed(1)}K`;
    return String(Math.round(n));
  };
  const num = (n) => (n == null ? '—' : Math.round(n).toLocaleString('en-US'));
  const cls = (v) => (v >= 70 ? 'vq-good' : v >= 45 ? 'vq-warn' : 'vq-bad');
  const color = (v) => (v >= 70 ? '#2ee6a8' : v >= 45 ? '#ffc857' : '#ff5470');
  const videoIdFrom = (href) => String(href || '').match(/[?&]v=([\w-]{11})/)?.[1] || '';
  const truncate = (text, n = 60) => (text.length > n ? `${text.slice(0, n - 1)}…` : text);

  function el(tag, className, html) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (html != null) node.innerHTML = html;
    return node;
  }

  function ring(value, size = 46) {
    const v = Math.max(0, Math.min(100, Math.round(Number(value) || 0)));
    return `<svg class="videoq-ring" width="${size}" height="${size}" viewBox="0 0 42 42" aria-hidden="true">
      <circle cx="21" cy="21" r="18" fill="none" stroke="rgba(255,255,255,.12)" stroke-width="4"></circle>
      <circle cx="21" cy="21" r="18" fill="none" stroke="${color(v)}" stroke-width="4"
        stroke-linecap="round" stroke-dasharray="${(v / 100) * 113} 113" transform="rotate(-90 21 21)"></circle>
      <text x="21" y="25" text-anchor="middle" font-size="12" font-weight="700" fill="#eef1f7">${v}</text>
    </svg>`;
  }

  /* ---------------- thumbnail comparison ---------------- */

  let preview = null;
  let previewTimer = null;

  function thumbUrl(id, size = 'maxresdefault') {
    return `https://i.ytimg.com/vi/${id}/${size}.jpg`;
  }

  function fetchImageDataUrl(url) {
    return new Promise((resolve, reject) => {
      chrome.runtime.sendMessage({ type: 'videoq:image', url }, (reply) => {
        const err = chrome.runtime.lastError;
        if (err) return reject(new Error(err.message));
        if (!reply?.ok) return reject(new Error(reply?.error || 'image fetch failed'));
        resolve(reply.dataUrl);
      });
    });
  }

  async function copyImageToClipboard(url, button) {
    const label = button.textContent;
    button.disabled = true;
    button.textContent = 'copying…';
    try {
      const dataUrl = await fetchImageDataUrl(url);
      const bitmap = await createImageBitmap(await (await fetch(dataUrl)).blob());
      const canvas = document.createElement('canvas');
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      canvas.getContext('2d').drawImage(bitmap, 0, 0);
      const png = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
      if (!png || !window.ClipboardItem) throw new Error('clipboard image unsupported');
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]);
      button.textContent = `copied ✓ ${bitmap.width}×${bitmap.height}`;
      setTimeout(() => { button.textContent = label; button.disabled = false; }, 1600);
    } catch {
      button.textContent = 'copy blocked — use Open';
      button.disabled = false;
      setTimeout(() => { button.textContent = label; }, 2200);
    }
  }

  function showThumbPreview(id, title, x, y, { pin = false } = {}) {
    if (!settings.showThumbCompare || !id) return;
    // A pinned preview is deliberate: hovering the feed must not replace it.
    if (!pin && preview?.classList.contains('pinned')) return;
    hideThumbPreview();
    const full = thumbUrl(id);
    preview = el('div', `videoq-preview${pin ? ' pinned' : ''}`);
    preview.dataset.videoId = id;
    preview.innerHTML = `
      <img src="${full}" alt="" />
      ${pin ? '<button class="videoq-preview-x" data-action="close" aria-label="Close thumbnail preview" title="Close (Esc)">✕</button>' : ''}
      <div class="videoq-preview-title"></div>
      <div class="videoq-preview-note">Rendered at 480px — check legibility at phone size</div>
      ${pin ? `<div class="videoq-preview-actions">
        <button type="button" data-action="copy-image">Copy image</button>
        <a href="${full}" target="_blank" rel="noopener">Open full size</a>
      </div>` : ''}`;
    preview.querySelector('.videoq-preview-title').textContent = title || '';

    const img = preview.querySelector('img');
    // Older uploads have no maxres thumbnail; YouTube serves 404 for those.
    img.addEventListener('error', () => {
      if (!img.src.endsWith('hqdefault.jpg')) img.src = thumbUrl(id, 'hqdefault');
    });

    document.body.appendChild(preview);
    const rect = preview.getBoundingClientRect();
    preview.style.left = `${Math.max(12, Math.min(x - rect.width / 2, window.innerWidth - rect.width - 12))}px`;
    preview.style.top = `${Math.max(12, y - rect.height - 16)}px`;

    if (pin) {
      preview.querySelector('[data-action="close"]').addEventListener('click', hideThumbPreview);
      preview.querySelector('[data-action="copy-image"]').addEventListener('click', (event) => {
        copyImageToClipboard(img.currentSrc || img.src, event.currentTarget);
      });
    }
  }

  function hideThumbPreview() {
    clearTimeout(previewTimer);
    preview?.remove();
    preview = null;
  }

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') hideThumbPreview();
  }, true);

  /* ---------------- browse / feed hover stats ---------------- */

  let hoverBox = null;
  let hoverTimer = null;
  let hoverId = '';
  const hoverCache = new Map();

  function removeHover() {
    clearTimeout(hoverTimer);
    hoverBox?.remove();
    hoverBox = null;
    hoverId = '';
  }

  function paintHover(rect, data) {
    removeHover();
    hoverBox = el('div', 'videoq-hover');
    hoverBox.innerHTML = data
      ? `<div><strong>${data.vph == null ? '—' : `${fmt(data.vph)}/hr`}</strong><span>${fmt(data.views)} views · ${data.ageHours == null ? '—' : fmt(data.ageHours) + 'h old'}</span></div>
         <div class="videoq-hover-extra">${data.isShort ? 'Short · ' : ''}${truncate(data.channelName, 26)}</div>`
      : '<div><strong>loading…</strong></div>';
    document.body.appendChild(hoverBox);
    hoverBox.style.left = `${Math.min(rect.left, window.innerWidth - 190)}px`;
    hoverBox.style.top = `${rect.bottom + window.scrollY + 6}px`;
  }

  document.addEventListener(
    'mouseover',
    (event) => {
      if (!settings.showBrowse) return;
      const target = event.target;
      if (!(target instanceof Element)) return;
      if (target.closest('#videoq-panel, #videoq-channel-card, .videoq-hover, .videoq-preview')) return;

      const card = target.closest('ytd-rich-item-renderer, ytd-compact-video-renderer, ytd-grid-video-renderer, ytd-video-renderer');
      if (!card) {
        removeHover();
        return;
      }
      const link = card.querySelector('a[href*="/watch?v="]');
      const id = videoIdFrom(link?.getAttribute('href'));
      if (!id || id === hoverId) return;

      hoverId = id;
      const rect = card.getBoundingClientRect();
      if (hoverCache.has(id)) {
        paintHover(rect, hoverCache.get(id));
        return;
      }
      clearTimeout(hoverTimer);
      hoverTimer = setTimeout(async () => {
        paintHover(rect, null);
        const reply = await request(`/api/video/lite?id=${encodeURIComponent(id)}`);
        if (hoverId !== id) return;
        if (!reply.ok) {
          removeHover();
          return;
        }
        hoverCache.set(id, reply.data);
        paintHover(rect, reply.data);
      }, 280);
    },
    { passive: true },
  );

  document.addEventListener('mouseout', (event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    if (target.closest('ytd-rich-item-renderer, ytd-compact-video-renderer, ytd-grid-video-renderer, ytd-video-renderer')) {
      removeHover();
    }
    if (target.closest('#thumbnail') || target.closest('.videoq-badge')) {
      if (!preview?.classList.contains('pinned')) hideThumbPreview();
    }
  }, { passive: true });

  /* ---------------- watch page ---------------- */

  function panelHost() {
    return (
      document.querySelector('ytd-watch-metadata') ||
      document.querySelector('#above-the-fold') ||
      document.querySelector('#primary-inner')
    );
  }

  async function renderWatch({ fresh = false } = {}) {
    const id = new URLSearchParams(location.search).get('v');
    if (!id || !settings.showWatch) return;
    document.getElementById('videoq-panel')?.remove();

    const host = panelHost();
    if (!host) return;
    const panel = el('div', 'videoq-panel');
    panel.id = 'videoq-panel';
    panel.innerHTML = `<div class="videoq-head"><span class="videoq-logo">video<b>Q</b></span><span class="videoq-muted">loading…</span></div>`;
    host.appendChild(panel);

    const reply = await request(`/api/video?id=${encodeURIComponent(id)}${fresh ? '&fresh=1' : ''}`);
    if (!reply.ok) {
      panel.querySelector('.videoq-muted').textContent = reply.error;
      panel.classList.add('videoq-error');
      return;
    }
    if (new URLSearchParams(location.search).get('v') !== id) return;

    const { video, metrics, channel, bestTime } = reply.data;
    const keyword = (video.title || '').split(/[|:\-–(#]/)[0].trim().split(/\s+/).slice(0, 5).join(' ');

    const scoreReply = await request('/api/score', {
      method: 'POST',
      body: { title: video.title, description: video.description, tags: video.tags, keyword },
    });
    const seo = scoreReply.ok ? scoreReply.data.seo : Math.round(metrics.title.score * 0.4 + metrics.description.score * 0.35 + metrics.tags.score * 0.25);
    // One computation for the whole panel: the metrics copy was scored with no
    // keyword, so showing it beside a keyword-aware SEO pill gave two answers.
    const parts = scoreReply.ok ? scoreReply.data : metrics;

    const tags = (video.tags || []).slice(0, 10);
    const vphCompare =
      metrics.vphVsChannel == null
        ? `${num(metrics.views)} views`
        : metrics.vphVsChannel >= 1
          ? `${metrics.vphVsChannel}× channel avg`
          : `${metrics.vphVsChannel}× channel avg (slower)`;

    panel.innerHTML = `
      <div class="videoq-head">
        <span class="videoq-logo">video<b>Q</b></span>
        <span class="videoq-head-right">
          <span class="videoq-muted">${metrics.outlier == null ? 'no baseline' : metrics.outlier > 99 ? 'extreme outlier' : `${metrics.outlier}× outlier`}</span>
          <span class="videoq-pill ${cls(seo)}">SEO ${seo}</span>
          <button class="videoq-close" data-action="refresh" title="Re-read title, description and tags from YouTube">↻</button>
          <button class="videoq-close" title="Hide panel">×</button>
        </span>
      </div>
      <div class="videoq-grid">
        <div class="videoq-tile"><span>Views / hour</span><strong>${metrics.vphText}</strong><em>${metrics.vphIsLifetime ? 'lifetime avg' : vphCompare}</em></div>
        <div class="videoq-tile"><span>Outlier</span><strong>${metrics.outlier == null ? '—' : metrics.outlier > 99 ? '99×+' : `${metrics.outlier}×`}</strong><em>baseline ${fmt(metrics.baselineViews)}</em></div>
        <div class="videoq-tile"><span>Engagement</span><strong>${metrics.engagementRate == null ? '—' : `${metrics.engagementRate}%`}</strong><em>${fmt(video.likes)} likes · ${fmt(video.comments)} comments</em></div>
        <div class="videoq-tile"><span>Best day</span><strong>${bestTime?.recommended?.day?.slice(0, 3) || '—'}</strong><em>${bestTime?.recommended ? `${bestTime.recommended.medianViewsText} median` : 'no history'}</em></div>
      </div>

      <div class="videoq-scores">
        <div><span>Title</span><b class="${cls(parts.title.score)}">${parts.title.score}</b><i style="width:${parts.title.score}%;background:${color(parts.title.score)}"></i></div>
        <div><span>Description</span><b class="${cls(parts.description.score)}">${parts.description.score}</b><i style="width:${parts.description.score}%;background:${color(parts.description.score)}"></i></div>
        <div><span>Tags</span><b class="${cls(parts.tags.score)}">${parts.tags.score}</b><i style="width:${parts.tags.score}%;background:${color(parts.tags.score)}"></i></div>
      </div>

      ${parts.title.issues?.[0] ? `<div class="videoq-fix"><b>${parts.title.issues[0].split('—')[0]}</b></div>` : ''}

      <div class="videoq-tags">
        ${tags.map((t) => `<button class="videoq-tag" data-copy="${t.replace(/"/g, '&quot;')}">${t}</button>`).join('')}
        <button class="videoq-tag ghost" data-action="campaign">Keyword Inspector</button>
      </div>

      <div class="videoq-foot">
        <a class="videoq-btn" href="${BASE()}/#/video?id=${encodeURIComponent(video.id)}" target="_blank" rel="noopener">Full analysis</a>
        <a class="videoq-btn ghost" href="${BASE()}/#/keyword?q=${encodeURIComponent(keyword)}" target="_blank" rel="noopener">Research “${truncate(keyword, 22)}”</a>
        <button class="videoq-btn ghost" data-action="thumb">Compare thumbnail</button>
        ${channel?.subscribersText ? `<span class="videoq-pill">${channel.subscribersText}</span>` : ''}
      </div>
    `;

    panel.querySelector('.videoq-close:not([data-action])').addEventListener('click', () => panel.remove());

    panel.querySelector('[data-action="refresh"]').addEventListener('click', (event) => {
      event.currentTarget.disabled = true;
      renderWatch({ fresh: true });
    });

    panel.querySelectorAll('[data-copy]').forEach((button) => {
      button.addEventListener('click', async () => {
        try {
          await navigator.clipboard.writeText(button.dataset.copy);
          button.classList.add('copied');
          button.textContent = 'copied ✓';
          setTimeout(() => {
            button.classList.remove('copied');
            button.textContent = button.dataset.copy;
          }, 1200);
        } catch {
          /* clipboard can be blocked; the tag text is still visible */
        }
      });
    });

    panel.querySelector('[data-action="thumb"]').addEventListener('click', () => {
      // Same button closes it again, so the preview is never stuck on screen.
      if (preview?.dataset.videoId === video.id) {
        hideThumbPreview();
        return;
      }
      const rect = panel.getBoundingClientRect();
      showThumbPreview(video.id, video.title, rect.left + rect.width / 2, rect.top, { pin: true });
    });

    panel.querySelector('[data-action="campaign"]').addEventListener('click', () => {
      window.open(`${BASE()}/#/keyword?q=${encodeURIComponent(keyword)}`, '_blank', 'noopener');
    });
  }

  /* ---------------- search page ---------------- */

  async function renderSearch() {
    const query = new URLSearchParams(location.search).get('search_query');
    if (!query || !settings.showSearch) return;
    const rows = [...document.querySelectorAll('ytd-video-renderer')].slice(0, 20);
    if (!rows.length) return;

    const reply = await request(`/api/keyword?q=${encodeURIComponent(query)}`);
    if (!reply.ok) return;
    const report = reply.data;

    document.getElementById('videoq-search-chip')?.remove();
    const chipHost = document.querySelector('#header.ytd-searchbox') || document.querySelector('ytd-searchbox') || document.querySelector('#center');
    if (chipHost) {
      const chip = el('a', `videoq-chip ${cls(report.opportunity)}`);
      chip.id = 'videoq-search-chip';
      chip.href = `${BASE()}/#/keyword?q=${encodeURIComponent(query)}`;
      chip.target = '_blank';
      chip.rel = 'noopener';
      chip.title = `videoQ · demand ${report.volume} · difficulty ${report.difficulty} · top 10 median ${fmt(report.medianViews)} views`;
      chip.innerHTML = `<span>vQ ${report.opportunity}</span><em>${report.grade}</em>`;
      chipHost.appendChild(chip);
    }

    const known = new Map(report.topResults.map((r) => [r.id, r]));
    const medianViews = [...known.values()].map((r) => r.views || 0).sort((a, b) => a - b)[Math.floor(known.size / 2)] || 0;

    for (const row of rows) {
      if (row.querySelector('.videoq-badge')) continue;
      const id = videoIdFrom(row.querySelector('a#thumbnail')?.getAttribute('href') || row.querySelector('a#video-title')?.getAttribute('href'));
      const anchor = row.querySelector('#metadata-line') || row.querySelector('#metadata');
      if (!anchor) continue;

      const views = known.get(id)?.views ?? null;
      const ratio = views && medianViews ? views / medianViews : null;
      const badge = el('span', `videoq-badge ${ratio == null ? '' : ratio >= 2 ? 'vq-bad' : ratio <= 0.5 ? 'vq-good' : 'vq-warn'}`);
      badge.textContent = ratio ? `${ratio.toFixed(1)}×` : 'vQ';
      badge.title = ratio
        ? `${ratio.toFixed(2)}× the median views of the top results — lower means an easier slot`
        : `videoQ scored this query: opportunity ${report.opportunity}`;
      badge.addEventListener('click', () => window.open(`${BASE()}/#/keyword?q=${encodeURIComponent(query)}`, '_blank', 'noopener'));
      anchor.appendChild(badge);

      if (settings.showThumbCompare && id) {
        const thumb = row.querySelector('#thumbnail');
        if (thumb && !thumb.dataset.vqBound) {
          thumb.dataset.vqBound = '1';
          thumb.addEventListener('mouseenter', () => {
            const rect = thumb.getBoundingClientRect();
            showThumbPreview(id, known.get(id)?.title || '', rect.left + rect.width / 2, rect.top);
          });
          thumb.addEventListener('mouseleave', hideThumbPreview);
        }
      }
    }
  }

  /* ---------------- channel page ---------------- */

  async function renderChannel() {
    if (!settings.showChannel) return;
    const path = location.pathname;
    const input = path.startsWith('/channel/') ? path.split('/')[2] : `https://www.youtube.com${path}`;

    document.getElementById('videoq-channel-card')?.remove();
    const reply = await request(`/api/channel?input=${encodeURIComponent(input)}`);
    if (!reply.ok || location.pathname !== path) return;
    const { channel, audit, stats, pattern } = reply.data;

    const card = el('div', 'videoq-panel videoq-floating');
    card.id = 'videoq-channel-card';
    card.innerHTML = `
      <div class="videoq-head">
        <span class="videoq-logo">video<b>Q</b></span>
        <button class="videoq-close" title="Hide">×</button>
      </div>
      <div class="videoq-score-row">
        ${ring(audit.score)}
        <div>
          <strong>Audit ${audit.grade} · ${audit.score}/100</strong>
          <em>${channel.subscribersText || fmt(channel.subscribers)} · ${stats.medianViews ? `${fmt(stats.medianViews)} median views` : 'no view data'}</em>
          <em>${audit.videosPerWeek != null ? `${audit.videosPerWeek} uploads/week` : 'cadence unknown'}${pattern.bestDay ? ` · ${pattern.bestDay}` : ''}</em>
        </div>
      </div>
      ${audit.topFixes[0] ? `<div class="videoq-fix">${audit.topFixes[0].fix}</div>` : ''}
      <div class="videoq-foot">
        <a class="videoq-btn" href="${BASE()}/#/channel?input=${encodeURIComponent(channel.id)}" target="_blank" rel="noopener">Full audit</a>
        <button class="videoq-btn ghost" data-track="${channel.id}">Track</button>
      </div>
    `;
    card.querySelector('.videoq-close').addEventListener('click', () => card.remove());
    card.querySelector('[data-track]')?.addEventListener('click', async (event) => {
      const button = event.currentTarget;
      button.disabled = true;
      button.textContent = 'saving…';
      const tracked = await request('/api/track/channels', { method: 'POST', body: { id: channel.id } });
      button.textContent = tracked.ok ? 'tracked ✓' : 'failed';
    });
    document.body.appendChild(card);
  }

  /* ---------------- routing ---------------- */

  let scheduled = null;

  function cleanup() {
    removeHover();
    hideThumbPreview();
    document.getElementById('videoq-channel-card')?.remove();
    document.getElementById('videoq-search-chip')?.remove();
  }

  function run() {
    clearTimeout(scheduled);
    scheduled = setTimeout(() => {
      const path = location.pathname;
      if (path === '/watch') {
        renderWatch();
      } else if (path === '/results') {
        renderSearch();
      } else if (/^\/(@|channel\/|c\/|user\/)/.test(path)) {
        renderChannel();
      }
    }, 450);
  }

  document.addEventListener('yt-navigate-finish', () => {
    cleanup();
    run();
  });
  window.addEventListener('popstate', () => {
    cleanup();
    run();
  });

  const observer = new MutationObserver(() => {
    if (location.pathname === '/watch' && !document.getElementById('videoq-panel')) run();
    if (location.pathname === '/results' && !document.querySelector('.videoq-badge')) run();
  });
  observer.observe(document.documentElement, { childList: true, subtree: true });

  run();
})();
