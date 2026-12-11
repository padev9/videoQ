/**
 * Tiny JSON file store for videoQ.
 * Keeps tracked channels/videos, the channels you own, keyword history
 * and settings on disk. Writes are debounced and atomic (temp file + rename).
 *
 * "My channels" is a roster, not a single channel: creators usually run more
 * than one. One of them is the primary (what the dashboard opens with), and
 * every channel keeps its own snapshot history so growth deltas stay honest
 * per channel instead of being averaged across a portfolio.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const OLLAMA_DEFAULTS = {
  baseUrl: 'http://127.0.0.1:11434/v1',
  model: 'qwen3.8:27b-Q3',
  temperature: 0.8,
  maxTokens: 900,
  timeoutMs: 240000,
  enabled: true,
};

const DEFAULTS = {
  settings: {
    region: 'US',
    language: 'en',
    llm: { ...OLLAMA_DEFAULTS, apiKey: '' },
  },
  myChannels: [],
  primaryChannelId: null,
  trackedChannels: [],
  trackedVideos: [],
  keywordHistory: [],
  // The last YouTube Studio CSV the user imported. Private numbers live here and
  // nowhere else: it is their file, kept locally, and replaceable at any time.
  studio: null,
  // A/B tests the user planned here. YouTube runs them; this is the record.
  experiments: [],
  // Views samples per video, keyed by video id: { [id]: { samples: [{at, views}] } }.
  // The only way to know whether a fresh upload is speeding up or cooling down
  // without Analytics is to remember what it looked like last time.
  velocity: {},
};

const clone = (value) => JSON.parse(JSON.stringify(value));
const MAX_SNAPSHOTS = 500;

export class Store {
  constructor(filePath) {
    this.file = filePath;
    this.data = this.#load();
    this.timer = null;
  }

  #load() {
    try {
      const raw = fs.readFileSync(this.file, 'utf8');
      const parsed = JSON.parse(raw);
      const llm = { ...DEFAULTS.settings.llm, ...(parsed.settings?.llm || {}) };
      // Migrate stores written before Ollama became the default.
      if (!String(llm.baseUrl || '').trim()) llm.baseUrl = OLLAMA_DEFAULTS.baseUrl;
      if (!String(llm.model || '').trim()) llm.model = OLLAMA_DEFAULTS.model;
      const data = {
        ...clone(DEFAULTS),
        ...parsed,
        settings: {
          ...DEFAULTS.settings,
          ...(parsed.settings || {}),
          llm,
        },
      };
      data.myChannels = Array.isArray(data.myChannels) ? data.myChannels.filter((c) => c && c.id) : [];
      if (!data.primaryChannelId || !data.myChannels.some((c) => c.id === data.primaryChannelId)) {
        data.primaryChannelId = data.myChannels[0]?.id || null;
      }
      return data;
    } catch {
      return clone(DEFAULTS);
    }
  }

  #schedule() {
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      try {
        this.flush();
      } catch (err) {
        console.error('videoQ could not save data/store.json:', err.message);
      }
    }, 150);
    this.timer.unref?.();
  }

  flush() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${process.pid}.tmp`;
    try {
      fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2), 'utf8');
      fs.renameSync(tmp, this.file);
    } catch (err) {
      try { fs.unlinkSync(tmp); } catch { /* temp file already gone */ }
      throw err;
    }
  }

  save() {
    this.#schedule();
  }

  get settings() {
    return this.data.settings;
  }

  updateSettings(patch) {
    this.data.settings = {
      ...this.data.settings,
      ...patch,
      llm: { ...this.data.settings.llm, ...(patch.llm || {}) },
    };
    this.save();
    return this.data.settings;
  }

  /* ---------------- my channels ---------------- */

  /**
   * Every channel the user calls their own, in the order they dragged them
   * into. The primary channel is flagged by id rather than hoisted to the top:
   * if it were hoisted, a manual order could never stick.
   */
  get myChannels() {
    return [...this.data.myChannels];
  }

  /** The primary channel, or null. Back-compat with the single-channel API. */
  get myChannel() {
    const primary = this.data.primaryChannelId;
    return this.data.myChannels.find((c) => c.id === primary) || this.data.myChannels[0] || null;
  }

  channel(id) {
    return this.data.myChannels.find((c) => c.id === id) || null;
  }

  /**
   * Adds or refreshes a channel in the roster. Subscriber and upload counts are
   * snapshotted whenever they change so the dashboard can show a real delta
   * instead of guessing. The first channel added becomes primary.
   */
  addMyChannel({ id, title, handle, avatar, subscribers, videos }) {
    if (!id) throw new Error('A channel id is required');
    const now = new Date().toISOString();
    let entry = this.data.myChannels.find((c) => c.id === id);
    if (!entry) {
      entry = { id, addedAt: now, snapshots: [] };
      this.data.myChannels.push(entry);
      if (!this.data.primaryChannelId) this.data.primaryChannelId = id;
    }
    if (title) entry.title = title;
    if (handle) entry.handle = handle;
    if (avatar) entry.avatar = avatar;
    // Keep the latest counts on the entry itself, not only inside snapshots, so
    // the roster and the channel switcher can render without an extra fetch.
    if (subscribers != null) entry.subscribers = subscribers;
    if (videos != null) entry.videos = videos;
    if (!Array.isArray(entry.snapshots)) entry.snapshots = [];
    entry.lastSyncAt = now;

    const last = entry.snapshots[entry.snapshots.length - 1];
    if (!last || last.subscribers !== subscribers || last.videos !== videos) {
      entry.snapshots.push({ at: now, subscribers: subscribers ?? null, videos: videos ?? null });
      if (entry.snapshots.length > MAX_SNAPSHOTS) entry.snapshots.splice(0, entry.snapshots.length - MAX_SNAPSHOTS);
    }
    this.save();
    return entry;
  }

  /** Back-compat: connecting a channel the old way also makes it primary. */
  setMyChannel(payload) {
    const entry = this.addMyChannel(payload);
    this.data.primaryChannelId = entry.id;
    this.save();
    return entry;
  }

  removeMyChannel(id) {
    const before = this.data.myChannels.length;
    this.data.myChannels = this.data.myChannels.filter((c) => c.id !== id);
    if (this.data.primaryChannelId === id) {
      this.data.primaryChannelId = this.data.myChannels[0]?.id || null;
    }
    this.save();
    return before !== this.data.myChannels.length;
  }

  setPrimaryChannel(id) {
    if (!this.data.myChannels.some((c) => c.id === id)) return null;
    this.data.primaryChannelId = id;
    this.save();
    return this.myChannel;
  }

  /**
   * Reorders the roster to match the given id list. Ids the caller does not
   * mention keep their relative order at the end, so a stale tab cannot drop a
   * channel that was added somewhere else. Unknown ids are ignored.
   */
  reorderMyChannels(ids) {
    if (!Array.isArray(ids)) throw new Error('Expected an ordered list of channel ids');
    const byId = new Map(this.data.myChannels.map((c) => [c.id, c]));
    const next = [];
    for (const raw of ids) {
      const entry = byId.get(String(raw));
      if (entry && !next.includes(entry)) next.push(entry);
    }
    for (const entry of this.data.myChannels) if (!next.includes(entry)) next.push(entry);
    this.data.myChannels = next;
    this.save();
    return this.myChannels;
  }

  clearMyChannel() {
    const had = this.data.myChannels.length > 0 || Boolean(this.data.myChannel);
    this.data.myChannels = [];
    this.data.primaryChannelId = null;
    this.save();
    return had;
  }

  /* ---------------- watchlist ---------------- */

  listChannels() {
    return this.data.trackedChannels;
  }

  /** Adds or refreshes a tracked channel, recording a snapshot for growth deltas. */
  trackChannel({ id, title, avatar, subscribers, videos }) {
    const now = new Date().toISOString();
    let entry = this.data.trackedChannels.find((c) => c.id === id);
    if (!entry) {
      entry = { id, title, avatar, addedAt: now, snapshots: [] };
      this.data.trackedChannels.push(entry);
    }
    entry.title = title || entry.title;
    entry.avatar = avatar || entry.avatar;
    const last = entry.snapshots[entry.snapshots.length - 1];
    const changed = !last || last.subscribers !== subscribers || last.videos !== videos;
    if (changed) {
      entry.snapshots.push({ at: now, subscribers: subscribers ?? null, videos: videos ?? null });
      if (entry.snapshots.length > 400) entry.snapshots.splice(0, entry.snapshots.length - 400);
    }
    this.save();
    return entry;
  }

  untrackChannel(id) {
    const before = this.data.trackedChannels.length;
    this.data.trackedChannels = this.data.trackedChannels.filter((c) => c.id !== id);
    this.save();
    return before !== this.data.trackedChannels.length;
  }

  isTracked(id) {
    return this.data.trackedChannels.some((c) => c.id === id);
  }

  /* ---------------- tracked videos ---------------- */

  listVideos() {
    return this.data.trackedVideos;
  }

  trackVideo({ id, title, thumbnail, channelTitle, views, likes, publishedAt }) {
    const now = new Date().toISOString();
    let entry = this.data.trackedVideos.find((v) => v.id === id);
    if (!entry) {
      entry = { id, title, thumbnail, channelTitle, publishedAt, addedAt: now, snapshots: [] };
      this.data.trackedVideos.push(entry);
    }
    const last = entry.snapshots[entry.snapshots.length - 1];
    if (!last || last.views !== views) {
      entry.snapshots.push({ at: now, views: views ?? null, likes: likes ?? null });
      if (entry.snapshots.length > 400) entry.snapshots.splice(0, entry.snapshots.length - 400);
    }
    this.save();
    return entry;
  }

  untrackVideo(id) {
    const before = this.data.trackedVideos.length;
    this.data.trackedVideos = this.data.trackedVideos.filter((v) => v.id !== id);
    this.save();
    return before !== this.data.trackedVideos.length;
  }

  /* ---------------- keywords ---------------- */

  rememberKeyword(keyword, score, extra = {}) {
    const now = new Date().toISOString();
    const existing = this.data.keywordHistory.find((k) => k.keyword.toLowerCase() === keyword.toLowerCase());
    if (existing) {
      existing.at = now;
      existing.score = score;
      if (extra.volume != null) existing.volume = extra.volume;
      if (extra.volumeChange != null) existing.volumeChange = extra.volumeChange;
      existing.trend = extra.trend || existing.trend || null;
    } else {
      this.data.keywordHistory.unshift({
        id: crypto.randomUUID(),
        keyword,
        score,
        volume: extra.volume ?? null,
        volumeChange: extra.volumeChange ?? null,
        trend: extra.trend || null,
        at: now,
      });
    }
    if (this.data.keywordHistory.length > 150) this.data.keywordHistory.length = 150;
    this.save();
    return this.data.keywordHistory;
  }

  keywordHistory() {
    return this.data.keywordHistory;
  }

  /* ---------------- studio export ---------------- */

  get studioImport() {
    return this.data.studio || null;
  }

  setStudioImport({ source, rows, columns }) {
    this.data.studio = {
      importedAt: new Date().toISOString(),
      source: source || 'studio-export.csv',
      columns: columns || null,
      rows: Array.isArray(rows) ? rows : [],
    };
    this.save();
    return this.data.studio;
  }

  clearStudioImport() {
    const had = Boolean(this.data.studio);
    this.data.studio = null;
    this.save();
    return had;
  }

  /* ---------------- a/b experiments ---------------- */

  /** Newest first: the test you just planned should be the one you see. */
  listExperiments() {
    return this.data.experiments;
  }

  addExperiment(plan) {
    const entry = {
      id: crypto.randomUUID(),
      createdAt: new Date().toISOString(),
      ...plan,
      status: 'planned',
      launchedAt: null,
      result: null,
      winner: null,
    };
    this.data.experiments.unshift(entry);
    // A planner, not a history archive: 200 is more than anyone re-reads.
    if (this.data.experiments.length > 200) this.data.experiments.length = 200;
    this.save();
    return entry;
  }

  experiment(id) {
    return this.data.experiments.find((entry) => entry.id === id) || null;
  }

  updateExperiment(id, patch) {
    const entry = this.experiment(id);
    if (!entry) return null;
    if (patch.status) {
      entry.status = patch.status;
      // Launched once, stamped the first time and never moved afterwards — a test
      // that was re-opened should still report when it actually started.
      if (patch.status === 'running' && !entry.launchedAt) entry.launchedAt = new Date().toISOString();
    }
    if ('result' in patch) entry.result = patch.result;
    if ('winner' in patch) entry.winner = patch.winner;
    if (typeof patch.notes === 'string') entry.notes = patch.notes.slice(0, 500);
    if (entry.result) entry.status = 'done';
    entry.updatedAt = new Date().toISOString();
    this.save();
    return entry;
  }

  removeExperiment(id) {
    const before = this.data.experiments.length;
    this.data.experiments = this.data.experiments.filter((entry) => entry.id !== id);
    this.save();
    return before !== this.data.experiments.length;
  }

  /* ---------------- velocity samples ---------------- */

  velocitySeries() {
    return this.data.velocity;
  }

  /**
   * Appends one views snapshot. Two samples inside a minute would be the same
   * reading twice, so they are collapsed — otherwise a double render would fake
   * a data point and every "views per hour" after it would be nonsense.
   */
  recordVelocity(videoId, views, at = Date.now()) {
    if (!videoId || !Number.isInteger(views)) return null;
    const entry = this.data.velocity[videoId] || { samples: [] };
    const last = entry.samples[entry.samples.length - 1];
    if (last && at - last.at < 60_000) return entry;
    entry.samples.push({ at, views });
    if (entry.samples.length > 240) entry.samples.splice(0, entry.samples.length - 240);
    this.data.velocity[videoId] = entry;
    this.save();
    return entry;
  }
}
