#!/usr/bin/env node
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { createKladdeApp } from '../packages/server/dist/app.js';
import { openDatabase } from '../packages/server/dist/db.js';
import { DataCipher } from '../packages/server/dist/crypto.js';
import { NoteStore } from '../packages/server/dist/NoteStore.js';
import { parseTasks } from '@kladde/shared';
import { seedBenchmark } from '../e2e/fixtures/seedBenchmark.mjs';
import { generateVault } from '../e2e/fixtures/largeVault.mjs';

const { values } = parseArgs({
  options: {
    notes: { type: 'string', default: process.env.BENCH_NOTES ?? '100000' },
    users: { type: 'string', default: process.env.BENCH_USERS ?? '10' },
    rounds: { type: 'string', default: process.env.BENCH_ROUNDS ?? '3' },
    'max-mb': { type: 'string', default: process.env.ONLINE_INDEX_MAX_MB ?? '512' },
    json: { type: 'string' },
  },
});

const NOTES = Number(values.notes);
const USERS = Number(values.users);
const ROUNDS = Number(values.rounds);
const MAX_MB = Number(values['max-mb']);
if (![NOTES, USERS, ROUNDS].every((value) => Number.isSafeInteger(value) && value > 0) || USERS > NOTES || !Number.isFinite(MAX_MB) || MAX_MB < 0) {
  throw new Error('Use positive integers for --notes, --users and --rounds, and a nonnegative --max-mb');
}

const pct = (arr, p) => {
  const sorted = [...arr].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * p) - 1)];
};

async function startServer(dataDir, dbPath, dataKey) {
  const db = openDatabase(dbPath);
  const ctx = createKladdeApp({
    db,
    dataDir,
    dbPath,
    env: {
      DATA_KEY: dataKey,
      KLADDE_MODE: 'online',
      ONLINE_INDEX_MAX_MB: String(MAX_MB),
    },
    standalone: false,
    isProduction: true,
    publicUrl: null,
    trustProxy: false,
  });
  const srv = ctx.app.listen(0, '127.0.0.1');
  srv.requestTimeout = 0;
  srv.headersTimeout = 0;
  srv.keepAliveTimeout = 60_000;
  await new Promise((r) => srv.once('listening', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  return {
    ctx,
    db,
    base,
    async stop() {
      await ctx.spaces?.close();
      srv.closeAllConnections?.();
      await new Promise((r) => srv.close(r));
      db.close();
    },
  };
}

async function reqJson(base, cookie, urlPath, opts = {}) {
  const t0 = performance.now();
  const res = await fetch(`${base}${urlPath}`, {
    method: opts.method ?? 'GET',
    signal: AbortSignal.timeout(600_000),
    headers: {
      Cookie: cookie,
      ...(opts.body ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(opts.body ? { body: JSON.stringify(opts.body) } : {}),
  });
  const text = await res.text();
  const ms = performance.now() - t0;
  if (res.status >= 400) throw new Error(`${opts.method ?? 'GET'} ${urlPath}: HTTP ${res.status}`);
  return { status: res.status, ms, bytes: Buffer.byteLength(text), json: text ? JSON.parse(text) : null };
}

async function indexedRequest(base, cookie, url, options) {
  const started = performance.now();
  for (;;) {
    const response = await reqJson(base, cookie, url, options);
    if (response.status !== 202) return { ...response, ms: performance.now() - started };
    if (performance.now() - started > 120_000) throw new Error(`Timed out waiting for the index at ${url}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

async function main() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kladde-online-load-'));
  const dbPath = path.join(dataDir, 'kladde.sqlite');
  console.log(`\nOnline multi-user load benchmark: ${NOTES} notes, ${USERS} concurrent users, ${ROUNDS} rounds, max ${MAX_MB} MB`);

  const dataKey = crypto.randomBytes(32).toString('base64');
  let app = await startServer(dataDir, dbPath, dataKey);
  try {
    // Create users + shared group
    const users = [];
    for (let i = 0; i < USERS; i++) {
      const u = app.ctx.users.createUser(`loaduser${i}`);
      const cookie = `kladde_session=${app.ctx.users.createSession(u.id)}`;
      users.push({ id: u.id, username: u.username, cookie });
    }
    const grpRes = await reqJson(app.base, users[0].cookie, '/api/groups', { method: 'POST', body: { name: 'LoadTeam' } });
    if (grpRes.status !== 200) throw new Error(`Failed to create group: ${grpRes.status}`);
    const groupId = grpRes.json.id;
    for (let i = 1; i < USERS; i++) {
      await reqJson(app.base, users[0].cookie, `/api/groups/${groupId}/members`, {
        method: 'PUT',
        body: { username: users[i].username, role: 'editor' },
      });
    }

    // Seed group notes
    const tSeed = performance.now();
    const generated = generateVault({ notes: NOTES, links: NOTES * 4, tasks: NOTES * 2 });
    seedBenchmark(app.db, dataKey, groupId, generated);
    const sampleIds = generated.slice(0, 50).map((note) => note.id);
    const taskSamples = generated.slice(0, USERS).map((note) => ({ id: note.id, task: parseTasks(note.content)[0] }));
    generated.length = 0;
    if (taskSamples.length !== USERS || taskSamples.some(({ task }) => !task)) {
      throw new Error('The benchmark requires one task note per user');
    }
    const seedMs = Math.round(performance.now() - tSeed);
    console.log(`  Seeded ${NOTES} group notes in ${seedMs} ms`);

    // 1. Cold worker build + event loop responsiveness check
    const healthLags = [];
    let building = true;
    const healthLoop = (async () => {
      while (building) {
        try {
          const r = await reqJson(app.base, users[0].cookie, '/health');
          healthLags.push(r.ms);
        } catch {
          // ignore transient socket close
        }
        await new Promise((r2) => setTimeout(r2, 25));
      }
    })();

    const tBuild = performance.now();
    const buildCpu0 = process.cpuUsage();
    try {
      for (;;) {
        const r = await reqJson(app.base, users[0].cookie, '/api/online/search?q=garten');
        if (r.status === 200) break;
        if (r.status !== 202) throw new Error(`Unexpected search status ${r.status}: ${JSON.stringify(r.json)}`);
        if (performance.now() - tBuild > 120_000) throw new Error('Timed out waiting for cold worker build');
        await new Promise((resolve) => setTimeout(resolve, 40));
      }
    } finally {
      building = false;
      await healthLoop;
    }
    const buildCpu = process.cpuUsage(buildCpu0);
    const coldBuildMs = Math.round(performance.now() - tBuild);
    console.log(`  Cold worker build finished in ${coldBuildMs} ms`);

    const snapshotDir = path.join(dataDir, 'online-index');
    const snapshotBytes = fs.readdirSync(snapshotDir)
      .filter((name) => name.endsWith('.bin'))
      .reduce((bytes, name) => bytes + fs.statSync(path.join(snapshotDir, name)).size, 0);
    if (!snapshotBytes) throw new Error('No encrypted snapshot was saved');
    const [replayNote] = app.ctx.notes.fetchNotes(users[0].id, [sampleIds[0]]);
    console.log('  Stopping server for snapshot restore...');

    // 2. Restart and measure encrypted snapshot restore + replay
    await app.stop();
    const replayDb = openDatabase(dbPath);
    try {
      const store = new NoteStore(replayDb, new DataCipher(Buffer.from(dataKey, 'base64')));
      const [result] = store.push(users[0].id, [{
        ...replayNote,
        content: `${replayNote.content}\nsnapshotreplayfixture\n`,
        baseVersion: replayNote.version,
        updatedAt: Date.now(),
      }]);
      if (result.status !== 'ok') throw new Error('Failed to seed a post-snapshot edit');
    } finally {
      replayDb.close();
    }
    console.log('  Restarting server...');
    app = await startServer(dataDir, dbPath, dataKey);
    const tSnap = performance.now();
    for (;;) {
      const r = await reqJson(app.base, users[0].cookie, '/api/online/search?q=snapshotreplayfixture');
      if (r.status === 200) {
        if (!r.json.hits.some((hit) => hit.id === replayNote.id)) throw new Error('Snapshot replay missed the post-snapshot edit');
        break;
      }
      if (r.status !== 202) throw new Error(`Unexpected search status on restore ${r.status}: ${JSON.stringify(r.json)}`);
      if (performance.now() - tSnap > 120_000) throw new Error('Timed out waiting for snapshot restore');
      await new Promise((r2) => setTimeout(r2, 20));
    }
    const snapshotRestoreMs = Math.round(performance.now() - tSnap);
    console.log(`  Snapshot restore finished in ${snapshotRestoreMs} ms`);

    // 3. Multi-user concurrent load
    const timings = {
      syncLight: [],
      fetchNote: [],
      search: [],
      backlinks: [],
      tasks: [],
      opToggle: [],
      query: [],
    };
    const cpu0 = process.cpuUsage();
    const tLoad = performance.now();
    await Promise.all(
      users.map(async (u, uidx) => {
        let syncCursor = 0;
        let taskCursor = 0;
        let taskSig = '';
        for (let r = 0; r < ROUNDS; r++) {
          const sync = await reqJson(app.base, u.cookie, `/api/sync?since=${syncCursor}&light=1&compact=1&perSpace=1`);
          if (sync.json?.cursor !== undefined) syncCursor = sync.json.cursor;
          timings.syncLight.push(sync.ms);

          const nid = sampleIds[(uidx * ROUNDS + r) % sampleIds.length];
          const fetchN = await reqJson(app.base, u.cookie, '/api/sync/notes?links=1', { method: 'POST', body: { ids: [nid] } });
          timings.fetchNote.push(fetchN.ms);

          const srch = await indexedRequest(app.base, u.cookie, '/api/online/search?q=garten+budget');
          timings.search.push(srch.ms);

          const bl = await indexedRequest(app.base, u.cookie, `/api/online/backlinks/${nid}`);
          timings.backlinks.push(bl.ms);

          const tsk = await indexedRequest(app.base, u.cookie, `/api/online/tasks?since=${taskCursor}&sig=${encodeURIComponent(taskSig)}`);
          taskCursor = tsk.json.cursor;
          taskSig = tsk.json.sig;
          timings.tasks.push(tsk.ms);

          const qry = await indexedRequest(app.base, u.cookie, '/api/online/query', {
            method: 'POST',
            body: { src: 'TABLE title FROM "1 Projects" LIMIT 100', limit: 100 },
          });
          timings.query.push(qry.ms);

          const { id, task } = taskSamples[uidx];
          const op = await reqJson(app.base, u.cookie, '/api/online/ops', {
            method: 'POST',
            body: { kind: 'task.toggle', noteId: id, line: task.line, text: task.text, status: r % 2 ? 'open' : 'done' },
          });
          if (op.json.status !== 'ok') throw new Error(`Task operation failed: ${JSON.stringify(op.json)}`);
          timings.opToggle.push(op.ms);
        }
      })
    );
    const loadWallMs = Math.round(performance.now() - tLoad);
    const loadCpu = process.cpuUsage(cpu0);
    const memFinal = process.memoryUsage();

    const per10k = NOTES / 10_000;
    const rssMb = memFinal.rss / (1024 * 1024);
    const heapMb = memFinal.heapUsed / (1024 * 1024);
    const buildCpuMs = (buildCpu.user + buildCpu.system) / 1000;
    const loadCpuMs = (loadCpu.user + loadCpu.system) / 1000;

    const summary = {
      notes: NOTES,
      users: USERS,
      rounds: ROUNDS,
      coldBuildMs,
      maxHealthLagDuringBuildMs: Math.round(Math.max(0, ...healthLags)),
      snapshotRestoreMs,
      snapshotBytes,
      healthTargetMet: healthLags.length > 0 && Math.max(...healthLags) < 50,
      indexBytes: app.ctx.spaces.stats().spaceBytes,
      loadWallMs,
      rssMb: Math.round(rssMb),
      heapUsedMb: Math.round(heapMb),
      rssMbPer10kNotes: Number((rssMb / per10k).toFixed(1)),
      heapMbPer10kNotes: Number((heapMb / per10k).toFixed(1)),
      buildCpuMsPer10kNotes: Math.round(buildCpuMs / per10k),
      loadCpuMsTotal: Math.round(loadCpuMs),
      loadCpuMsPer10kNotes: Math.round(loadCpuMs / per10k),
      latenciesMs: Object.fromEntries(
        Object.entries(timings).map(([k, arr]) => [
          k,
          { p50: Math.round(pct(arr, 0.5)), p95: Math.round(pct(arr, 0.95)), max: Math.round(Math.max(0, ...arr)) },
        ])
      ),
    };

    console.log('\nResults:');
    console.log(`  Cold worker build:       ${summary.coldBuildMs} ms (max /health latency: ${summary.maxHealthLagDuringBuildMs} ms)`);
    console.log(`  Snapshot restore:        ${summary.snapshotRestoreMs} ms`);
    console.log(`  Memory:                  RSS ${summary.rssMb} MB (${summary.rssMbPer10kNotes} MB / 10k notes), Heap ${summary.heapUsedMb} MB (${summary.heapMbPer10kNotes} MB / 10k notes)`);
    console.log(`  CPU / 10k notes:         ${summary.buildCpuMsPer10kNotes} ms build, ${summary.loadCpuMsPer10kNotes} ms load`);
    console.log(`  Concurrent load (${USERS}x${ROUNDS}): ${summary.loadWallMs} ms wall, ${summary.loadCpuMsTotal} ms CPU`);
    for (const [k, v] of Object.entries(summary.latenciesMs)) {
      console.log(`    ${k.padEnd(14)} p50=${String(v.p50).padStart(4)} ms  p95=${String(v.p95).padStart(4)} ms  max=${String(v.max).padStart(4)} ms`);
    }
    if (values.json) fs.writeFileSync(values.json, JSON.stringify(summary, null, 2));
  } finally {
    await app.stop();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
