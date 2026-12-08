/* videoQ options page: reads/writes chrome.storage.local and tests the server. */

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

const BOOLEAN_KEYS = ['showWatch', 'showSearch', 'showBrowse', 'showChannel', 'showThumbCompare', 'showStudio'];
const $ = (id) => document.getElementById(id);

async function getSettings() {
  const stored = await chrome.storage.local.get(Object.keys(DEFAULTS));
  return { ...DEFAULTS, ...stored };
}

function paint(settings) {
  $('base').value = settings.videoqBase || DEFAULTS.videoqBase;
  $('region').value = settings.videoqRegion || 'US';
  for (const key of BOOLEAN_KEYS) {
    $(key).checked = settings[key] !== false;
  }
}

async function testServer(base) {
  const status = $('status');
  status.className = 'status';
  status.textContent = 'Checking…';
  try {
    const res = await fetch(`${String(base).replace(/\/+$/, '')}/api/health`);
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    status.className = 'status ok';
    status.textContent = `Connected — videoQ v${data.version}, data source ${data.dataSource}, no API key required.`;
    return true;
  } catch (err) {
    status.className = 'status bad';
    status.textContent = `Could not reach ${base}. Start the server with "npm start" in the videoQ folder. (${err.message})`;
    return false;
  }
}

async function boot() {
  paint(await getSettings());

  $('test').addEventListener('click', () => testServer($('base').value.trim()));

  $('save').addEventListener('click', async () => {
    const patch = {
      videoqBase: ($('base').value.trim() || DEFAULTS.videoqBase).replace(/\/+$/, ''),
      videoqRegion: $('region').value,
    };
    for (const key of BOOLEAN_KEYS) patch[key] = $(key).checked;
    await chrome.storage.local.set(patch);
    $('saved').className = 'status ok';
    $('saved').textContent = 'Saved. Reload an open YouTube tab to see changes.';
    setTimeout(() => { $('saved').textContent = ''; }, 4000);
  });

  $('open').addEventListener('click', async () => {
    const { videoqBase } = await getSettings();
    chrome.tabs.create({ url: `${videoqBase || DEFAULTS.videoqBase}/#/dashboard` });
  });
}

boot();
