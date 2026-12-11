/**
 * videoQ extension service worker.
 *
 * Owns the connection to the local dashboard so page CSP never blocks it, and
 * seeds the settings defaults the content scripts read.
 */

const DEFAULTS = {
  videoqBase: 'http://localhost:4321',
  videoqRegion: 'US',
  showWatch: true,
  showSearch: true,
  showBrowse: true,
  showChannel: true,
  showThumbCompare: true,
  showStudio: true,
};

chrome.runtime.onInstalled.addListener(async () => {
  const current = await chrome.storage.local.get(Object.keys(DEFAULTS));
  const patch = {};
  for (const [key, value] of Object.entries(DEFAULTS)) {
    if (current[key] === undefined) patch[key] = value;
  }
  if (Object.keys(patch).length) await chrome.storage.local.set(patch);
});

async function getSettings() {
  const stored = await chrome.storage.local.get(Object.keys(DEFAULTS));
  return { ...DEFAULTS, ...stored };
}

async function base() {
  const settings = await getSettings();
  return String(settings.videoqBase || DEFAULTS.videoqBase).replace(/\/+$/, '');
}

async function proxy(path, options = {}) {
  const url = (await base()) + path;
  try {
    const res = await fetch(url, {
      method: options.method || 'GET',
      headers: options.body ? { 'Content-Type': 'application/json' } : undefined,
      body: options.body ? JSON.stringify(options.body) : undefined,
    });
    const text = await res.text();
    let data;
    try { data = JSON.parse(text); } catch { data = { error: text.slice(0, 200) }; }
    if (!res.ok) return { ok: false, status: res.status, error: data?.error || `HTTP ${res.status}` };
    return { ok: true, data };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      error: `videoQ server unreachable at ${url.split('/api/')[0]} — is "npm start" running?`,
      detail: String(err),
    };
  }
}

/**
 * Fetch a thumbnail here rather than in the page: the content script is bound by
 * the page's CORS rules, so it can neither read nor canvas-copy an i.ytimg.com
 * image. The extension's host permission makes the bytes readable.
 */
async function imageData(url) {
  if (!/^https:\/\/i\.ytimg\.com\//.test(String(url))) return { ok: false, error: 'unsupported image url' };
  try {
    const res = await fetch(url, { cache: 'force-cache' });
    if (!res.ok) return { ok: false, error: `HTTP ${res.status}` };
    const bytes = new Uint8Array(await res.arrayBuffer());
    let binary = '';
    for (let i = 0; i < bytes.length; i += 0x8000) {
      binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    }
    const type = res.headers.get('content-type') || 'image/jpeg';
    return { ok: true, dataUrl: `data:${type};base64,${btoa(binary)}`, bytes: bytes.length };
  } catch (err) {
    return { ok: false, error: String(err) };
  }
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type === 'videoq:image') {
    imageData(message.url).then(sendResponse);
    return true;
  }
  if (message?.type === 'videoq:request') {
    proxy(message.path, message.options).then(sendResponse);
    return true;
  }
  if (message?.type === 'videoq:settings') {
    getSettings().then((settings) => sendResponse(settings));
    return true;
  }
  if (message?.type === 'videoq:setSettings') {
    chrome.storage.local.set(message.patch || {}).then(() => sendResponse({ ok: true }));
    return true;
  }
  if (message?.type === 'videoq:health') {
    proxy('/api/health').then(sendResponse);
    return true;
  }
  return false;
});
