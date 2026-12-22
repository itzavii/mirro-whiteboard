import assert from 'assert';
import { ChildProcess, spawn } from 'child_process';
import http from 'http';
import { AddressInfo } from 'net';
import path from 'path';
import * as decoding from 'lib0/decoding';
import * as encoding from 'lib0/encoding';
import WebSocket from 'ws';
import * as syncProtocol from 'y-protocols/sync';
import * as Y from 'yjs';
import { aiBridge } from '../ai/aiBridge';
import { createApp } from '../app';
import { config } from '../config';
import { runMigrations } from '../db/migrate';
import { pool } from '../db/pool';
import { setupRealtimeServer } from '../realtime/wsServer';

const MESSAGE_SYNC = 0;

async function requestJson(
  baseUrl: string,
  urlPath: string,
  options: RequestInit = {},
) {
  const res = await fetch(`${baseUrl}${urlPath}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...(options.headers ?? {}),
    },
  });
  const text = await res.text();
  const data = text ? JSON.parse(text) : null;
  return { status: res.status, data };
}

async function waitFor(
  predicate: () => boolean | Promise<boolean>,
  timeoutMs = 15000,
  label = 'condition',
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise((r) => setTimeout(r, 60));
  }
  throw new Error(`Timed out waiting for: ${label}`);
}

async function waitForJobCompleted(
  baseUrl: string,
  boardId: string,
  jobId: string,
  token: string,
) {
  let latest: Record<string, unknown> | null = null;
  await waitFor(
    async () => {
      const res = await requestJson(
        baseUrl,
        `/api/boards/${boardId}/ai/jobs/${jobId}`,
        { headers: { Authorization: `Bearer ${token}` } },
      );
      if (res.status !== 200) return false;
      latest = res.data.job;
      if (latest?.status === 'failed') {
        throw new Error(`AI job ${jobId} failed: ${latest?.error}`);
      }
      return latest?.status === 'completed';
    },
    30_000,
    `AI job ${jobId} completion`,
  );
  return latest!;
}

function spawnWorkerProcess(): Promise<ChildProcess> {
  return new Promise((resolve, reject) => {
    const repoRoot = path.resolve(__dirname, '../../../..');
    const tsxCli = path.join(repoRoot, 'node_modules/tsx/dist/cli.mjs');
    const workerEntry = path.join(repoRoot, 'apps/worker/src/index.ts');

    const child = spawn(process.execPath, [tsxCli, workerEntry], {
      cwd: repoRoot,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: process.env,
    });

    const timeout = setTimeout(() => {
      reject(new Error('Timed out waiting for worker startup'));
    }, 15_000);

    child.stdout?.on('data', (chunk: Buffer) => {
      const text = chunk.toString();
      if (text.includes('[worker] ready')) {
        clearTimeout(timeout);
        resolve(child);
      }
    });

    child.stderr?.on('data', (chunk: Buffer) => {
      process.stderr.write(`[worker-err] ${chunk.toString()}`);
    });

    child.once('exit', (code) => {
      clearTimeout(timeout);
      reject(new Error(`Worker exited prematurely with code ${code}`));
    });
  });
}

function getWsObjects(doc: Y.Doc): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = [];
  doc.getMap<Y.Map<unknown>>('objects').forEach((m) => out.push(m.toJSON()));
  return out;
}

async function run() {
  await runMigrations();
  await aiBridge.start(config.redisUrl);

  const app = createApp();
  const httpServer = http.createServer(app);
  const realtime = await setupRealtimeServer(httpServer, config.redisUrl);

  await new Promise<void>((resolve) => httpServer.listen(0, resolve));
  const { port } = httpServer.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;
  const wsBase = `ws://127.0.0.1:${port}/ws`;

  let workerProc: ChildProcess | null = null;
  let wsClient: WebSocket | null = null;
  const wsDoc = new Y.Doc();

  try {
    workerProc = await spawnWorkerProcess();
    console.log('SETUP BullMQ AI worker ready');

    const s4 = await requestJson(baseUrl, '/api/eval/session', {
      method: 'POST',
    });
    assert.strictEqual(s4.status, 201);
    const {
      board_id,
      owner_token,
      editor_token,
      commenter_token,
      viewer_token,
    } = s4.data;

    // Connect live WebSocket client to observe CRDT mutations + undo
    let wsSynced = false;
    await new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(
        `${wsBase}/${board_id}?token=${encodeURIComponent(editor_token)}`,
      );
      wsClient = ws;
      ws.once('open', () => {
        const enc = encoding.createEncoder();
        encoding.writeVarUint(enc, MESSAGE_SYNC);
        syncProtocol.writeSyncStep1(enc, wsDoc);
        ws.send(encoding.toUint8Array(enc));
        resolve();
      });
      ws.once('error', reject);
      ws.on('message', (raw: Buffer) => {
        const dec = decoding.createDecoder(new Uint8Array(raw));
        const enc = encoding.createEncoder();
        const msgType = decoding.readVarUint(dec);
        if (msgType === MESSAGE_SYNC) {
          encoding.writeVarUint(enc, MESSAGE_SYNC);
          const syncType = syncProtocol.readSyncMessage(dec, enc, wsDoc, 'ws');
          if (syncType === syncProtocol.messageYjsSyncStep2) wsSynced = true;
          if (encoding.length(enc) > 1 && ws.readyState === WebSocket.OPEN) {
            ws.send(encoding.toUint8Array(enc));
          }
        }
      });
    });
    await waitFor(() => wsSynced, 5000, 'WS client initial sync');

    // --- 1. RBAC on AI endpoints ---
    for (const [role, tok] of [
      ['commenter', commenter_token],
      ['viewer', viewer_token],
    ] as const) {
      const r = await requestJson(baseUrl, `/api/boards/${board_id}/ai/jobs`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${tok}` },
        body: JSON.stringify({ type: 'summary' }),
      });
      assert.strictEqual(r.status, 403, `${role} must receive 403 on AI job POST`);
    }
    console.log('PASS [1] Commenter & viewer blocked (403) on AI job creation');

    // --- 2. M6(a) Cluster + Cross-Client Undo ---
    const stickyNotes = [
      { x: 50, y: 50, text: 'Optimize PostgreSQL query indexes for API' },
      { x: 260, y: 50, text: 'Add Redis caching layer for session lookup' },
      { x: 470, y: 50, text: 'Scale WebSocket server with Redis Pub/Sub' },
      { x: 50, y: 240, text: 'Improve canvas zoom toolbar layout and colors' },
      { x: 260, y: 240, text: 'Polish sticky note drag and resize UX' },
      { x: 470, y: 240, text: 'Show live collaborator cursors smoothly in UI' },
    ];

    const originalStickies: Array<{ id: string; x: number; y: number }> = [];
    for (const note of stickyNotes) {
      const res = await requestJson(
        baseUrl,
        `/api/boards/${board_id}/objects`,
        {
          method: 'POST',
          headers: { Authorization: `Bearer ${owner_token}` },
          body: JSON.stringify({
            type: 'sticky',
            x: note.x,
            y: note.y,
            w: 190,
            h: 140,
            text: note.text,
          }),
        },
      );
      assert.strictEqual(res.status, 201);
      originalStickies.push({ id: res.data.id, x: note.x, y: note.y });
    }

    const clusterEnqueue = await requestJson(
      baseUrl,
      `/api/boards/${board_id}/ai/jobs`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${owner_token}` },
        body: JSON.stringify({ type: 'cluster' }),
      },
    );
    assert.strictEqual(clusterEnqueue.status, 202);
    const clusterJobId: string = clusterEnqueue.data.job_id;

    const clusterJob = await waitForJobCompleted(
      baseUrl,
      board_id,
      clusterJobId,
      owner_token,
    );
    const clusterProvider = (clusterJob.result as { provider?: string })?.provider;

    const afterClusterGet = await requestJson(
      baseUrl,
      `/api/boards/${board_id}/objects`,
      { headers: { Authorization: `Bearer ${owner_token}` } },
    );
    const clusterFrames = afterClusterGet.data.objects.filter(
      (o: { type: string }) => o.type === 'frame',
    );
    assert.ok(clusterFrames.length >= 2, 'Cluster should create >= 2 frames');

    await waitFor(
      () =>
        getWsObjects(wsDoc).filter((o) => o.type === 'frame').length >= 2 &&
        getWsObjects(wsDoc).length === afterClusterGet.data.objects.length,
      5000,
      'WS client receives clustered frames & repositioned stickies',
    );

    // RBAC check on undo
    const viewerUndo = await requestJson(
      baseUrl,
      `/api/boards/${board_id}/ai/jobs/${clusterJobId}/undo`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${viewer_token}` },
      },
    );
    assert.strictEqual(viewerUndo.status, 403);

    // Undo cluster job
    const undoClusterRes = await requestJson(
      baseUrl,
      `/api/boards/${board_id}/ai/jobs/${clusterJobId}/undo`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${editor_token}` },
      },
    );
    assert.strictEqual(undoClusterRes.status, 200);
    assert.strictEqual(undoClusterRes.data.undone, true);

    await waitFor(
      () =>
        getWsObjects(wsDoc).length === 6 &&
        getWsObjects(wsDoc).every((o) => o.type === 'sticky'),
      5000,
      'WS client reverts cluster frames and sticky positions',
    );

    for (const orig of originalStickies) {
      const wsObj = getWsObjects(wsDoc).find((o) => o.id === orig.id);
      assert.strictEqual(wsObj?.x, orig.x, 'Restored sticky x must match original');
      assert.strictEqual(wsObj?.y, orig.y, 'Restored sticky y must match original');
    }
    console.log(
      `PASS [2] M6(a) cluster (provider=${clusterProvider}) created ${clusterFrames.length} frames & /undo reverted all clients identically`,
    );

    // --- 3. M6(b) Text to Diagram + Undo + Redo ---
    const diagEnqueue = await requestJson(
      baseUrl,
      `/api/boards/${board_id}/ai/jobs`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${editor_token}` },
        body: JSON.stringify({
          type: 'diagram',
          prompt: 'draw the architecture of a URL shortener',
        }),
      },
    );
    assert.strictEqual(diagEnqueue.status, 202);
    const diagJobId: string = diagEnqueue.data.job_id;
    const diagJob = await waitForJobCompleted(
      baseUrl,
      board_id,
      diagJobId,
      editor_token,
    );
    const diagProvider = (diagJob.result as { provider?: string })?.provider;

    await waitFor(
      () =>
        getWsObjects(wsDoc).some((o) => o.type === 'connector') &&
        getWsObjects(wsDoc).length > 6,
      5000,
      'WS client receives URL shortener diagram nodes + connectors',
    );

    const undoDiag = await requestJson(
      baseUrl,
      `/api/boards/${board_id}/ai/jobs/${diagJobId}/undo`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${owner_token}` },
      },
    );
    assert.strictEqual(undoDiag.status, 200);
    await waitFor(
      () => getWsObjects(wsDoc).length === 6,
      5000,
      'Diagram undo removes generated nodes and connectors',
    );

    // Redo diagram so Summary and Critique can inspect it
    const redoDiag = await requestJson(
      baseUrl,
      `/api/boards/${board_id}/ai/jobs/${diagJobId}/redo`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${owner_token}` },
      },
    );
    assert.strictEqual(redoDiag.status, 200);
    await waitFor(
      () => getWsObjects(wsDoc).some((o) => o.type === 'connector'),
      5000,
      'Diagram redo restores architecture nodes',
    );
    console.log(
      `PASS [3] M6(b) diagram (provider=${diagProvider}) synced shapes + connectors, undo/redo verified`,
    );

    // --- 4. M6(c) Summary ---
    const sumEnqueue = await requestJson(
      baseUrl,
      `/api/boards/${board_id}/ai/jobs`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${owner_token}` },
        body: JSON.stringify({ type: 'summary' }),
      },
    );
    assert.strictEqual(sumEnqueue.status, 202);
    const sumJob = await waitForJobCompleted(
      baseUrl,
      board_id,
      sumEnqueue.data.job_id,
      owner_token,
    );
    const sumResult = sumJob.result as {
      provider?: string;
      summary?: {
        keyThemes: string[];
        decisions: string[];
        actionItems: string[];
      };
    };
    assert.ok(sumResult.summary?.keyThemes?.length);
    assert.ok(sumResult.summary?.decisions?.length);
    assert.ok(sumResult.summary?.actionItems?.length);

    await waitFor(
      () =>
        getWsObjects(wsDoc).some(
          (o) => typeof o.text === 'string' && o.text.includes('Action Items'),
        ),
      5000,
      'Summary canvas card synced to WS client',
    );
    console.log(
      `PASS [4] M6(c) summary (provider=${sumResult.provider}) populated ai_jobs.result and canvas summary cards`,
    );

    // --- 5. Bonus: Critique System Design ---
    const critiqueEnqueue = await requestJson(
      baseUrl,
      `/api/boards/${board_id}/ai/jobs`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${owner_token}` },
        body: JSON.stringify({ type: 'critique' }),
      },
    );
    assert.strictEqual(critiqueEnqueue.status, 202);
    const critiqueJob = await waitForJobCompleted(
      baseUrl,
      board_id,
      critiqueEnqueue.data.job_id,
      owner_token,
    );
    const critiqueProvider = (critiqueJob.result as { provider?: string })?.provider;

    const commentsRes = await requestJson(
      baseUrl,
      `/api/boards/${board_id}/comments`,
      { headers: { Authorization: `Bearer ${viewer_token}` } },
    );
    assert.strictEqual(commentsRes.status, 200);
    assert.ok(
      commentsRes.data.comments.length >= 1,
      'Critique should create at least 1 comment thread',
    );
    console.log(
      `PASS [5] Bonus critique (provider=${critiqueProvider}) wrote ${commentsRes.data.comments.length} comment thread(s) to board`,
    );

    console.log('\nALL SPRINT 4 VERIFICATION CHECKS PASSED.');
  } finally {
    if (wsClient) {
      const sock = wsClient as WebSocket;
      if (sock.readyState !== WebSocket.CLOSED) {
        await new Promise<void>((resolve) => {
          sock.once('close', () => resolve());
          sock.close();
        });
      }
    }
    wsDoc.destroy();
    if (workerProc && !workerProc.killed) {
      workerProc.kill('SIGTERM');
    }
    await aiBridge.close();
    await realtime.close();
    await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    await pool.end();
  }
}

run().catch((err) => {
  console.error('SPRINT 4 VERIFICATION FAILED:', err);
  process.exit(1);
});
