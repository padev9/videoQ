/**
 * videoQ integration smoke test.
 *
 * Boots the real server on an isolated port, calls every API route against
 * live YouTube data, and prints PASS/FAIL with timings. Exits non-zero if any
 * check fails, so it doubles as a deploy gate.
 *
 *   npm run check
 */
process.env.PORT = process.env.PORT || '4399';
process.env.VIDEOQ_LOG = 'off';
// Isolated store: checks add and remove channels, so they must not write to the
// store the running app is using (two processes flushing one file loses data).
process.env.VIDEOQ_DATA_DIR = process.env.VIDEOQ_DATA_DIR || 'data/smoke';

const PORT = Number(process.env.PORT);
const BASE = `http://localhost:${PORT}`;

const results = [];
const check = async (name, fn) => {
  const started = Date.now();
  try {
    const detail = await fn();
    results.push({ name, ok: true, ms: Date.now() - started, detail });
    console.log(`PASS  ${name}  ${Date.now() - started}ms${detail ? `  (${detail})` : ''}`);
  } catch (err) {
    results.push({ name, ok: false, ms: Date.now() - started, detail: err.message });
    console.log(`FAIL  ${name}  ${Date.now() - started}ms  → ${err.message}`);
  }
};

const assert = (condition, message) => {
  if (!condition) throw new Error(message);
};

async function call(path, options) {
  const res = await fetch(BASE + path, options);
  const text = await res.text();
  let body;
  try { body = JSON.parse(text); } catch { body = text; }
  if (!res.ok) throw new Error(`${path} → HTTP ${res.status}: ${body?.error || text.slice(0, 120)}`);
  return body;
}

async function waitForServer(timeoutMs = 15000) {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    try {
      const res = await fetch(`${BASE}/api/health`);
      if (res.ok) return true;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error('server did not become ready');
}

async function main() {
  await import('../server/index.js');
  await waitForServer();
  console.log(`\nvideoQ smoke test against ${BASE}\n`);

  let videoId;
  let channelId;

  await check('GET /api/health', async () => {
    const body = await call('/api/health');
    assert(body.ok === true, 'health flag missing');
    assert(body.keyRequired === false, 'should not require a key');
    return body.dataSource;
  });

  await check('static dashboard served', async () => {
    const res = await fetch(BASE + '/');
    const html = await res.text();
    assert(res.status === 200, `status ${res.status}`);
    assert(html.includes('videoQ'), 'index.html not served');
    return `${html.length} bytes`;
  });

  await check('GET /api/settings', async () => {
    const body = await call('/api/settings');
    assert(typeof body.region === 'string', 'region missing');
    assert(typeof body.llm?.baseUrl === 'string', 'llm.baseUrl missing');
    assert(body.llm.baseUrl.includes('11434'), `Ollama should be the default endpoint, got ${body.llm.baseUrl}`);
    assert(body.llm.model, 'default model missing');
    assert(!('apiKey' in body.llm), 'the API key must not be returned to clients');
    return `${body.region}/${body.language} · ${body.llm.model}`;
  });

  await check('GET /api/llm/models (local discovery)', async () => {
    const body = await call('/api/llm/models');
    assert(Array.isArray(body.models), 'models must be an array');
    assert(typeof body.reachable === 'boolean', 'reachable flag missing');
    // Never fails the suite when Ollama is stopped: the UI needs the error text.
    return body.reachable ? `${body.models.length} models via ${body.provider}` : `offline: ${body.error}`;
  });

  await check('PUT /api/settings round-trip', async () => {
    const saved = await call('/api/settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ region: 'GB', language: 'en' }),
    });
    assert(saved.region === 'GB', 'region not saved');
    await call('/api/settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ region: 'US' }),
    });
    return 'US restored';
  });

  await check('GET /api/autocomplete', async () => {
    const body = await call('/api/autocomplete?q=ai%20video');
    assert(Array.isArray(body.suggestions), 'suggestions must be an array');
    assert(body.suggestions.length > 0, 'no suggestions returned');
    return `${body.suggestions.length} suggestions`;
  });

  await check('GET /api/search', async () => {
    const body = await call('/api/search?q=ai%20video%20editing&limit=5');
    assert(body.results.length >= 3, `only ${body.results.length} results`);
    const first = body.results[0];
    assert(/^[\w-]{11}$/.test(first.id), 'invalid video id');
    assert(first.views > 0, 'views missing on search result');
    videoId = first.id;
    return `${body.results.length} videos`;
  });

  await check('GET /api/video (player + next parsing)', async () => {
    const body = await call('/api/video?id=dQw4w9WgXcQ');
    assert(body.video.views > 1_000_000, 'views not parsed');
    assert(body.video.likes > 0, 'likes not parsed');
    assert(body.video.publishedAt, 'publish date not parsed');
    assert(body.metrics.vph > 0, 'views/hour not computed');
    assert(body.metrics.title.score > 0, 'title score not computed');
    channelId = body.video.channel.id;
    return `${body.video.views.toLocaleString('en-US')} views, ${body.metrics.vphText}`;
  });

  await check('GET /api/video/lite (single-request badge data)', async () => {
    const body = await call('/api/video/lite?id=dQw4w9WgXcQ');
    assert(body.views > 1_000_000, 'views not parsed');
    assert(body.vph > 0, 'vph not computed');
    assert(body.publishedAt, 'publish date missing');
    assert(body.channelId.startsWith('UC'), 'channel id missing');
    return `${body.vph}/hr`;
  });

  await check('POST /api/score (upload optimizer)', async () => {
    const body = await call('/api/score', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'AI Video Editing Tutorial for Beginners 2027',
        description: 'Learn AI video editing step by step.\n\n00:00 Intro\n01:20 Setup\nhttps://example.com\n#ai #editing',
        tags: ['ai video editing', 'ai editing tutorial', 'video editing'],
        keyword: 'ai video editing',
      }),
    });
    assert(body.seo >= 0 && body.seo <= 100, `seo out of range: ${body.seo}`);
    assert(['A', 'B', 'C', 'D', 'F'].includes(body.grade), 'grade missing');
    assert(body.title.score > 0 && body.tags.count === 3, 'section scores missing');
    return `seo ${body.seo} (${body.grade})`;
  });

  await check('GET /api/best-time', async () => {
    const body = await call('/api/best-time?id=%40MrBeast');
    assert(body.days.length === 7, 'weekday buckets missing');
    assert(body.videosAnalyzed > 0, 'no videos analyzed');
    return body.recommended ? `best ${body.recommended.day} (${body.recommended.medianViewsText})` : 'no performance data';
  });

  await check('GET /api/channel (resolve + videos + audit)', async () => {
    const body = await call('/api/channel?input=%40MrBeast');
    assert(body.channel.id.startsWith('UC'), 'channel id not resolved');
    assert(body.channel.subscribers > 1_000_000, 'subscribers not parsed');
    assert(body.videos.length > 0, 'channel videos not parsed');
    assert(body.videos.some((v) => v.views > 0), 'video views not parsed from lockup renderer');
    assert(body.audit.checks.length === 7, `expected 7 audit checks, got ${body.audit.checks.length}`);
    assert(body.audit.score >= 0 && body.audit.score <= 100, 'audit score out of range');
    return `${body.channel.title}: ${body.audit.score}/100 (${body.audit.grade})`;
  });

  await check('GET /api/keyword (scoring)', async () => {
    const body = await call('/api/keyword?q=ai%20video%20editing');
    for (const field of ['volume', 'difficulty', 'opportunity']) {
      assert(typeof body[field] === 'number' && body[field] >= 0 && body[field] <= 100, `${field} invalid: ${body[field]}`);
    }
    assert(body.topResults.length > 0, 'no top results');
    assert(body.related.length > 0, 'no related keywords');
    return `v${body.volume}/d${body.difficulty}/o${body.opportunity} (${body.grade})`;
  });

  await check('POST /api/keywords (bulk)', async () => {
    const body = await call('/api/keywords', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ keywords: ['ai video editing', 'youtube growth'] }),
    });
    assert(body.results.length === 2, 'bulk results missing');
    assert(body.results[0].opportunity >= body.results[1].opportunity, 'not sorted by opportunity');
    return `${body.results.length} scored`;
  });

  await check('GET /api/trending', async () => {
    const body = await call('/api/trending?topic=gaming&upload=week');
    assert(body.results.length > 0, 'no trending results');
    return `${body.results.length} uploads`;
  });

  await check('AI studio (heuristic engine)', async () => {
    const save = (llm) => call('/api/settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ llm }),
    });
    // Pin the offline engine so this check stays fast and deterministic even
    // though a local Ollama model is configured by default.
    await save({ enabled: false });
    try {
    const titles = await call('/api/ai/titles', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ keyword: 'ai video editing' }),
    });
    assert(titles.engine === 'heuristics', `unexpected engine ${titles.engine}`);
    assert(titles.items.length >= 10, 'not enough titles');
    assert(titles.items.every((t) => t.score >= 0 && t.score <= 100), 'title score out of range');

    const tags = await call('/api/ai/tags', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ keyword: 'ai video editing' }),
    });
    assert(tags.totalChars <= 500, `tags exceed 500 chars (${tags.totalChars})`);

    const ideas = await call('/api/ai/ideas', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ keyword: 'ai video editing' }),
    });
    assert(ideas.items.length >= 10, 'not enough ideas');

    const desc = await call('/api/ai/description', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ keyword: 'ai video editing' }),
    });
    assert(desc.description.length > 300, 'description too short');
    return `${titles.items.length} titles, ${tags.count} tags, ${ideas.items.length} ideas`;
    } finally {
      await save({ enabled: true });
    }
  });

  await check('POST /api/ai/chat (coach fallback)', async () => {
    const body = await call('/api/ai/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ question: 'how do I improve retention on a 6 minute video', keyword: 'ai video editing' }),
    });
    assert(typeof body.reply === 'string' && body.reply.length > 40, 'coach reply too short');
    assert(['llm', 'heuristics'].includes(body.engine), `unexpected engine ${body.engine}`);
    return `${body.engine} · ${body.reply.length} chars`;
  });

  await check('watchlist add/list/remove', async () => {
    const added = await call('/api/track/channels', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: channelId }),
    });
    assert(added.channel.id === channelId, 'channel not tracked');
    const list = await call('/api/track/channels');
    assert(list.channels.some((c) => c.id === channelId), 'tracked channel missing from list');
    const removed = await call(`/api/track/channels/${encodeURIComponent(channelId)}`, { method: 'DELETE' });
    assert(removed.removed === true, 'channel not removed');
    return 'add → list → remove';
  });

  await check('GET /api/competitors', async () => {
    const body = await call('/api/competitors');
    assert(Array.isArray(body.competitors), 'competitors must be an array');
    return `${body.competitors.length} tracked`;
  });

  await check('my channel connect → overview → remove', async () => {
    const previous = await call('/api/my-channel');
    const connected = await call('/api/my-channels', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ input: '@MrBeast' }),
    });
    assert(connected.channel.id.startsWith('UC'), 'channel id not resolved from handle');
    const overview = await call(
      `/api/my-channel/overview?channelId=${encodeURIComponent(connected.channel.id)}`,
    );
    assert(overview.channel.id === connected.channel.id, 'overview returned a different channel');
    assert(overview.audit.checks.length === 7, 'overview audit incomplete');
    assert(overview.videos.length > 0, 'overview has no uploads');
    assert(overview.bestTime.days.length === 7, 'overview missing best-day buckets');
    assert(Array.isArray(overview.keywordIdeas), 'overview missing keyword ideas');
    assert(typeof overview.accuracy?.note === 'string', 'overview missing the precision note');

    // Remove only the channel this test added. A full disconnect would wipe a
    // real user's roster mid-run.
    const removed = await call(`/api/my-channels/${encodeURIComponent(connected.channel.id)}`, {
      method: 'DELETE',
    });
    assert(removed.removed === true, 'channel not removed from roster');
    if (previous.channel?.id) {
      try {
        await call(`/api/my-channels/${encodeURIComponent(previous.channel.id)}/primary`, { method: 'POST' });
      } catch {
        /* the roster changed under us — nothing to restore */
      }
    }
    return `${connected.channel.title}: audit ${overview.audit.score}, ${overview.keywordIdeas.length} gaps`;
  });

  await check('GET /api/my-channels (roster)', async () => {
    const body = await call('/api/my-channels');
    assert(Array.isArray(body.channels), 'channels must be an array');
    assert('primaryId' in body, 'primaryId missing');
    for (const c of body.channels) assert(c.id.startsWith('UC'), `bad channel id ${c.id}`);
    return `${body.channels.length} channel(s), primary ${body.primaryId || 'none'}`;
  });

  await check('POST /api/my-channels/reorder', async () => {
    // The isolated test store starts empty, so seed two real channels first and
    // remove exactly those afterwards.
    const seeded = [];
    const add = (input) => call('/api/my-channels', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ input }),
    });
    const post = (order) => call('/api/my-channels/reorder', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ids: order }),
    });
    try {
      for (const handle of ['@MrBeast', '@PewDiePie']) seeded.push((await add(handle)).channel.id);
      const before = await call('/api/my-channels');
      const ids = before.channels.map((c) => c.id);
      assert(ids.length === 2, `expected 2 seeded channels, got ${ids.length}`);

      const reversed = [...ids].reverse();
      const saved = await post(reversed);
      assert(saved.channels.join(',') === reversed.join(','), 'server did not keep the dragged order');
      // Re-read: the order must be persisted, not merely echoed back.
      const persisted = await call('/api/my-channels');
      assert(persisted.channels.map((c) => c.id).join(',') === reversed.join(','), 'order was not persisted');

      // Ids the client did not mention (a stale tab, or a channel added elsewhere)
      // must survive at the end instead of being dropped.
      const partial = await post([reversed[0], 'UC-not-in-roster']);
      assert(partial.channels.length === 2, 'a partial order dropped a channel');
      assert(partial.channels[0] === reversed[0], 'unnamed channels did not keep their order at the end');

      const restored = await post(ids);
      assert(restored.channels.join(',') === ids.join(','), 'order was not restored');
      // Reordering is presentation only — it must never move the primary channel.
      assert(restored.primaryId === before.primaryId, 'reordering changed the primary channel');
      return `${ids.length} channels reordered, persisted and restored`;
    } finally {
      for (const id of seeded) {
        try { await call(`/api/my-channels/${encodeURIComponent(id)}`, { method: 'DELETE' }); } catch { /* already gone */ }
      }
    }
  });

  await check('GET /api/diag', async () => {
    const body = await call('/api/diag');
    assert(body.cache && 'hitRate' in body.cache, 'cache stats missing');
    assert(typeof body.store?.myChannels === 'number', 'store summary missing');
    return `cache ${body.cache.entries} entries, hit rate ${body.cache.hitRate ?? 'n/a'}%`;
  });

  await check('GET /api/discover', async () => {
    const body = await call('/api/discover?q=gaming&upload=month');
    assert(Array.isArray(body.rising), 'rising must be an array');
    assert(Array.isArray(body.outliers), 'outliers must be an array');
    assert(Array.isArray(body.breakouts), 'breakouts must be an array');
    // A multiple is either absent or a real ratio — never a fabricated number.
    for (const o of body.outliers) {
      assert(o.multiple == null || o.multiple >= 1, `impossible multiple ${o.multiple}`);
    }
    for (const r of body.rising) {
      assert(r.momentum == null || r.momentum <= 20, `momentum out of range ${r.momentum}`);
    }
    return `${body.rising.length} rising, ${body.outliers.length} outliers, ${body.breakouts.length} breakouts`;
  });

  await check('404 handling', async () => {
    const res = await fetch(`${BASE}/api/nope`);
    assert(res.status === 404, `expected 404, got ${res.status}`);
    return 'ok';
  });

  const failed = results.filter((r) => !r.ok);
  const total = results.reduce((sum, r) => sum + r.ms, 0);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed in ${(total / 1000).toFixed(1)}s`);
  if (failed.length) {
    console.log('\nFailures:');
    for (const f of failed) console.log(`  - ${f.name}: ${f.detail}`);
    process.exit(1);
  }
  process.exit(0);
}

main().catch((err) => {
  console.error('\nSmoke test crashed:', err);
  process.exit(1);
});
