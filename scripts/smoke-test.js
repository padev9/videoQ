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

  await check('POST /api/studio/import parses a Studio export', async () => {
    const csv = [
      'Video,Video title,Video publish time,Impressions,Impressions click-through rate (%),Views,Watch time (hours),Average view duration,Average percentage viewed (%)',
      'aaaaaaaaaaa,"Al-Baqarah, the longest surah",2026-11-01,12000,6.4,768,410,4:12,28.4',
      'bbbbbbbbbbb,Maher recitation,2026-11-08,9000,5.1,459,220,3:50,31.2',
      'ccccccccccc,Saad Al-Ghamdi,2026-11-15,7000,2.2,154,60,2:05,41.8',
      'ddddddddddd,Al-Fatiha for beginners,2026-11-22,6000,1.9,114,22,1:40,44.1',
      'Total,,,,,,,,,',
    ].join('\n');
    const body = await call('/api/studio/import', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ csv, source: 'smoke.csv' }),
    });
    assert(body.imported === true, 'import flag missing');
    assert(body.sample === 4, `expected 4 videos, got ${body.sample}`);
    // A quoted title with a comma must survive the parse, and the totals row must not.
    assert(body.top.some((row) => row.title === 'Al-Baqarah, the longest surah'), 'quoted title mangled');
    // Weighted, not averaged: 1495 views / 34000 impressions.
    assert(Math.abs(body.weightedCtr - 4.4) < 0.05, `weighted CTR should be ~4.4, got ${body.weightedCtr}`);
    assert(Array.isArray(body.quadrants) && body.quadrants.length === 4, 'quadrants missing');
    assert(body.quadrants.reduce((n, q) => n + q.count, 0) === 4, 'quadrants must cover every video');
    assert(body.quadrants.some((q) => q.key === 'underpackaged' && q.count === 2), 'under-packaged split is wrong');
    return `${body.sample} videos, CTR ${body.weightedCtr}%`;
  });

  await check('GET /api/studio reads the import back', async () => {
    const body = await call('/api/studio');
    assert(body.imported === true, 'import should persist in the store');
    assert(body.sample === 4, 'row count lost');
    assert(body.top[0].impressions === 12000, 'highest-impression row should sort first');
    return `${body.impressionsText} impressions, ${body.sample} videos`;
  });

  await check('DELETE /api/studio clears it', async () => {
    const body = await call('/api/studio', { method: 'DELETE' });
    assert(body.cleared === true, 'clear flag missing');
    const after = await call('/api/studio');
    assert(after.imported === false, 'import should be gone');
    return 'cleared';
  });

  let experimentId;

  await check('POST /api/experiments plans a test', async () => {
    const body = await call('/api/experiments', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        video: 'https://www.youtube.com/watch?v=aaaaaaaaaaa',
        videoTitle: 'Al-Baqarah, part 1',
        kind: 'title',
        variants: [
          { title: 'Al-Baqarah — the longest surah, recited slowly' },
          { title: 'Al-Baqarah — the longest surah, recited slowly' },
          { title: 'Al-Baqarah for sleep and memorisation' },
        ],
      }),
    });
    experimentId = body.experiment.id;
    assert(experimentId, 'experiment id missing');
    assert(body.experiment.videoId === 'aaaaaaaaaaa', 'video id not extracted from the URL');
    assert(body.experiment.variants.length === 3, 'variants lost');
    assert(body.experiment.status === 'planned', 'a new test starts planned');
    // Two identical options can never resolve, so the plan must say so.
    assert(body.review.warnings.some((w) => w.includes('identical')), 'identical options should warn');
    return `${body.experiment.variants.length} options, ${body.review.warnings.length} warning(s)`;
  });

  await check('PATCH /api/experiments records launch and verdict', async () => {
    const launched = await call(`/api/experiments/${experimentId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'running' }),
    });
    assert(launched.experiment.launchedAt, 'launch date not stamped');
    const finished = await call(`/api/experiments/${experimentId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ winner: 'C', result: 'winner' }),
    });
    assert(finished.experiment.status === 'done', 'a result should close the test');
    assert(finished.experiment.winner === 'C', 'winner not stored');
    // The launch stamp must survive closing the test.
    assert(finished.experiment.launchedAt, 'launch date lost on update');
    let rejected = false;
    try {
      await call(`/api/experiments/${experimentId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ winner: 'Z' }),
      });
    } catch { rejected = true; }
    assert(rejected, 'an option that does not exist should be refused');
    return 'launched → winner C → done';
  });

  await check('DELETE /api/experiments removes it', async () => {
    const body = await call(`/api/experiments/${experimentId}`, { method: 'DELETE' });
    assert(body.removed === true, 'remove flag missing');
    const after = await call('/api/experiments');
    assert(!after.experiments.some((entry) => entry.id === experimentId), 'test still listed');
    return 'removed';
  });

  await check('insights analysis (pure)', async () => {
    const { mineComments, packagingLines, shortsLift, velocityReport, descriptionLines } = await import(
      '../server/insights.js'
    );

    // Repeating a word in one comment is not a demand; two comments saying it is.
    const mined = mineComments([
      { id: '1', text: 'please upload surah baqarah with saad', likes: 5 },
      { id: '2', text: 'please upload surah baqarah again', likes: 2 },
      { id: '3', text: 'surah baqarah surah baqarah surah baqarah', likes: 0 },
    ]);
    const phrase = mined.repeated.find((entry) => entry.phrase === 'surah baqarah');
    assert(phrase && phrase.count === 3, `expected 3 comments for "surah baqarah", got ${phrase?.count}`);
    assert(mined.requests.length === 2, `request detection found ${mined.requests.length}`);

    const lines = descriptionLines('0:00 Why nobody memorises\nhttps://example.com\n1:20 The three-minute method');
    assert(lines.length === 2, `URLs should be dropped, got ${lines.length} lines`);
    assert(lines[0].at === 0 && lines[1].at === 80, `chapter timestamps parsed as ${JSON.stringify(lines.map((l) => l.at))}`);
    const packed = packagingLines([
      { at: 0, text: 'Why nobody memorises the first page of Al-Baqarah in 30 days' },
      { at: 30, text: 'The three-minute method that fixes it' },
      { at: 90, text: 'ok' },
    ]);
    assert(packed.hook && packed.hook.text.includes('Why nobody'), 'the opening line should be the hook');

    const day = 86_400_000;
    const now = Date.parse('2026-12-10T00:00:00Z');
    const lift = shortsLift({
      shorts: [{ publishedAt: new Date(now - 2 * day).toISOString(), views: 500 }],
      longs: [
        { publishedAt: new Date(now - 1 * day).toISOString(), views: 100 },
        { publishedAt: new Date(now - 1 * day).toISOString(), views: 120 },
        { publishedAt: new Date(now - 1 * day).toISOString(), views: 110 },
        { publishedAt: new Date(now - 20 * day).toISOString(), views: 10 },
        { publishedAt: new Date(now - 22 * day).toISOString(), views: 20 },
        { publishedAt: new Date(now - 24 * day).toISOString(), views: 15 },
      ],
    });
    assert(lift.withShort.uploads === 3 && lift.without.uploads === 3, 'Shorts pairing is wrong');
    assert(Math.abs(lift.lift - 7.33) < 0.02, `expected 7.33× (110 vs 15), got ${lift.lift}`);

    const started = now - 10 * 3_600_000;
    const report = velocityReport(
      { v1: { samples: [{ at: started, views: 100 }, { at: started + 5 * 3_600_000, views: 400 }] } },
      [{ id: 'v1', title: 'x', publishedAt: new Date(started).toISOString(), views: 400 }],
      { now },
    );
    assert(report.items[0].recentVph === 60, `recent views/hour should be 60, got ${report.items[0].recentVph}`);
    const single = velocityReport(
      { v2: { samples: [{ at: started, views: 5 }] } },
      [{ id: 'v2', publishedAt: new Date(started).toISOString(), views: 5 }],
      { now },
    );
    assert(single.items[0].direction === null, 'one sample must never be reported as a trend');
    return 'comments, description, pairing, velocity';
  });

  await check('GET /api/insights without a channel → 400', async () => {
    const res = await fetch(`${BASE}/api/insights/comments`);
    const body = await res.json();
    assert(res.status === 400, `expected 400, got ${res.status}`);
    assert(/Add one of your channels/.test(body.error || ''), `unhelpful error: ${body.error}`);
    return 'helpful 400';
  });

  await check('growth radar gap scan (pure)', async () => {
    const { scanGaps } = await import('../server/radar.js');
    const gaps = scanGaps({
      channel: { subscribers: 120, videosCount: 30 },
      stats: { shorts: 0, uploadsPerWeek: 0.4, medianViews: 30 },
      videos: Array.from({ length: 24 }, (_, i) => ({ id: `v${i}` })),
      audit: { score: 40, topFixes: [{ fix: 'Add chapters' }] },
      latest: { ageDays: 20 },
      topVideo: { outlier: 4 },
      hasStudio: false,
    });
    const ids = gaps.map((gap) => gap.id);
    for (const id of ['no-shorts', 'cadence', 'no-studio', 'one-hit']) {
      assert(ids.includes(id), `missing ${id} — got ${ids.join(', ')}`);
    }
    assert(gaps[0].severity === 'high', `most urgent gap should be first, got ${gaps[0].severity}`);
    assert(gaps.every((gap) => gap.evidence && gap.action), 'every gap needs evidence and an action');
    assert(gaps.length <= 6, `gap list should stay short, got ${gaps.length}`);
    return ids.join(', ');
  });

  await check('growth radar page reader guard (pure)', async () => {
    const { checkFetchUrl, extractReadable } = await import('../server/radar.js');
    const rejects = ['http://127.0.0.1:11434', 'http://localhost:3000/x', 'http://192.168.1.4', 'file:///etc/passwd', 'not a url'];
    for (const bad of rejects) {
      let threw = false;
      try { checkFetchUrl(bad); } catch { threw = true; }
      assert(threw, `${bad} should not be fetched`);
    }
    assert(checkFetchUrl('https://support.google.com/youtube/answer/16391400').hostname === 'support.google.com', 'public https page should pass');
    const text = extractReadable('<html><head><title>T</title><style>x{}</style></head><body><h1>Hi</h1><script>evil()</script><p>Use three thumbnails &amp; test.</p></body></html>');
    assert(text.includes('Use three thumbnails & test.'), `readable text wrong: ${text}`);
    assert(!text.includes('evil'), 'scripts must be stripped');
    return 'guard + strip';
  });

  await check('GET /api/radar without a channel → 400', async () => {
    const res = await fetch(`${BASE}/api/radar`);
    const body = await res.json();
    assert(res.status === 400, `expected 400, got ${res.status}`);
    assert(/Connect your channel first/.test(body.error || ''), `unhelpful error: ${body.error}`);
    return 'helpful 400';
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
