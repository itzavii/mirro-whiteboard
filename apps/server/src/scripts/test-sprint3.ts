import assert from 'assert';
import http from 'http';
import { AddressInfo } from 'net';
import { randomUUID } from 'crypto';
import * as decoding from 'lib0/decoding';
import * as encoding from 'lib0/encoding';
import WebSocket from 'ws';
import * as syncProtocol from 'y-protocols/sync';
import * as Y from 'yjs';
import { BOARD_OBJECT_TYPES } from '@mirro/shared';
import { createApp } from '../app.js';
import { config } from '../config.js';
import { docManager } from '../crdt/docManager.js';
import { runMigrations } from '../db/migrate.js';
import { pool } from '../db/pool.js';
import { setupRealtimeServer } from '../realtime/wsServer.js';

const MESSAGE_SYNC = 0;

async function requestJson(
  baseUrl: string,
  path: string,
  options: RequestInit = {},
) {
  const res = await fetch(`${baseUrl}${path}`, {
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
  timeoutMs = 8000,
  label = 'condition',
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise((r) => setTimeout(r, 30));
  }
  throw new Error(`Timed out waiting for: ${label}`);
}

async function run() {
  await runMigrations();

  const app = createApp();
  const httpServer = http.createServer(app);
  const realtime = await setupRealtimeServer(httpServer, config.redisUrl);

  await new Promise<void>((resolve) => httpServer.listen(0, resolve));
  const { port } = httpServer.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;
  const wsBase = `ws://127.0.0.1:${port}/ws`;

  let wsClient: WebSocket | null = null;
  const wsDoc = new Y.Doc();

  try {
    // --- 1. 2,000-Object Performance Benchmark (< 2,000 ms) ---
    const perfSession = await requestJson(baseUrl, '/api/eval/session', {
      method: 'POST',
    });
    assert.strictEqual(perfSession.status, 201);
    const perfBoardId: string = perfSession.data.board_id;
    const perfOwnerToken: string = perfSession.data.owner_token;

    const perfDoc = await docManager.getOrLoadDoc(perfBoardId);
    const perfObjects = perfDoc.getMap<Y.Map<unknown>>('objects');
    const now = new Date().toISOString();

    perfDoc.transact(() => {
      for (let i = 0; i < 2000; i += 1) {
        const id = randomUUID();
        const type = BOARD_OBJECT_TYPES[i % BOARD_OBJECT_TYPES.length];
        const m = new Y.Map<unknown>();
        m.set('id', id);
        m.set('type', type);
        m.set('x', (i % 50) * 240);
        m.set('y', Math.floor(i / 50) * 200);
        m.set('w', 180);
        m.set('h', 120);
        m.set('text', `Object #${i}`);
        m.set('createdAt', now);
        m.set('updatedAt', now);
        perfObjects.set(id, m);
      }
    }, 'perf-seed');

    await docManager.saveSnapshot(perfBoardId, '2k benchmark', true);
    await docManager.evictDoc(perfBoardId);
    assert.strictEqual(docManager.isLoaded(perfBoardId), false);

    const t0 = performance.now();
    const perfGet = await requestJson(
      baseUrl,
      `/api/boards/${perfBoardId}/objects`,
      { headers: { Authorization: `Bearer ${perfOwnerToken}` } },
    );
    const loadTimeMs = Math.round((performance.now() - t0) * 100) / 100;

    assert.strictEqual(perfGet.status, 200);
    assert.strictEqual(perfGet.data.objects.length, 2000);
    assert.ok(
      loadTimeMs < 2000,
      `2,000-object cold hydration + GET took ${loadTimeMs}ms (expected < 2000ms)`,
    );
    console.log(
      `PASS [1] 2,000-object cold load from PostgreSQL + GET served in ${loadTimeMs} ms (< 2000 ms)`,
    );

    // --- 2. Auto-Compaction, Version History & Live Restore ---
    const s2 = await requestJson(baseUrl, '/api/eval/session', {
      method: 'POST',
    });
    assert.strictEqual(s2.status, 201);
    const {
      board_id,
      owner_token,
      editor_token,
      commenter_token,
      viewer_token,
    } = s2.data;

    // Seed 5 initial objects
    const v1Ids: string[] = [];
    for (let i = 0; i < 5; i += 1) {
      const created = await requestJson(
        baseUrl,
        `/api/boards/${board_id}/objects`,
        {
          method: 'POST',
          headers: { Authorization: `Bearer ${owner_token}` },
          body: JSON.stringify({
            type: 'sticky',
            x: i * 200,
            y: 100,
            w: 180,
            h: 140,
            text: `Checkpoint v1 item ${i}`,
          }),
        },
      );
      assert.strictEqual(created.status, 201);
      v1Ids.push(created.data.id);
    }

    const cpRes = await requestJson(
      baseUrl,
      `/api/boards/${board_id}/versions`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${owner_token}` },
        body: JSON.stringify({ label: 'Checkpoint v1' }),
      },
    );
    assert.strictEqual(cpRes.status, 201);
    const v1SnapshotId: number = cpRes.data.version.id;

    // Trigger 52 more updates to exceed COMPACT_THRESHOLD=50
    for (let i = 0; i < 52; i += 1) {
      const res = await requestJson(
        baseUrl,
        `/api/boards/${board_id}/objects`,
        {
          method: 'POST',
          headers: { Authorization: `Bearer ${editor_token}` },
          body: JSON.stringify({
            type: 'rect',
            x: i * 20,
            y: 400,
            w: 100,
            h: 80,
            text: `Post-v1 ${i}`,
          }),
        },
      );
      assert.strictEqual(res.status, 201);
    }
    await docManager.waitForWrites(board_id);

    const versionsRes = await requestJson(
      baseUrl,
      `/api/boards/${board_id}/versions`,
      { headers: { Authorization: `Bearer ${viewer_token}` } },
    );
    assert.strictEqual(versionsRes.status, 200);
    assert.ok(
      versionsRes.data.versions.some(
        (v: { label: string | null }) => v.label === 'Auto-compaction',
      ),
      'Auto-compaction snapshot should be created after 50 updates',
    );

    const remainingUpdatesRes = await pool.query<{ cnt: string }>(
      'SELECT COUNT(*)::text AS cnt FROM board_updates WHERE board_id = $1',
      [board_id],
    );
    const remainingUpdates = Number(remainingUpdatesRes.rows[0].cnt);
    assert.ok(
      remainingUpdates < 57,
      `Expected old board_updates to be pruned by compaction (remaining=${remainingUpdates})`,
    );

    // Connect a live WebSocket client before restore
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
    await waitFor(() => wsSynced, 5000, 'WS client synced 57 objects');
    assert.strictEqual(wsDoc.getMap('objects').size, 57);

    // Viewer cannot create or restore versions
    const viewerRestore = await requestJson(
      baseUrl,
      `/api/boards/${board_id}/versions/${v1SnapshotId}/restore`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${viewer_token}` },
      },
    );
    assert.strictEqual(viewerRestore.status, 403);

    // Restore Checkpoint v1 as owner
    const restoreRes = await requestJson(
      baseUrl,
      `/api/boards/${board_id}/versions/${v1SnapshotId}/restore`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${owner_token}` },
      },
    );
    assert.strictEqual(restoreRes.status, 200);
    assert.strictEqual(restoreRes.data.objects_count, 5);

    const afterRestoreGet = await requestJson(
      baseUrl,
      `/api/boards/${board_id}/objects`,
      { headers: { Authorization: `Bearer ${owner_token}` } },
    );
    assert.strictEqual(afterRestoreGet.data.objects.length, 5);
    assert.deepStrictEqual(
      afterRestoreGet.data.objects.map((o: { id: string }) => o.id).sort(),
      [...v1Ids].sort(),
    );

    await waitFor(
      () => wsDoc.getMap('objects').size === 5,
      5000,
      'Live WS client converged to 5 restored objects',
    );
    console.log(
      `PASS [2] Auto-compaction pruned updates (remaining=${remainingUpdates}), Checkpoint v1 restored live to 5 objects`,
    );

    // --- 3. Comments, @Mentions, Notifications & RBAC ---
    const viewerComment = await requestJson(
      baseUrl,
      `/api/boards/${board_id}/comments`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${viewer_token}` },
        body: JSON.stringify({
          object_id: v1Ids[0],
          body: 'Viewer trying to comment',
        }),
      },
    );
    assert.strictEqual(
      viewerComment.status,
      403,
      'Viewer must receive 403 Forbidden on POST /comments',
    );

    const commenterPost = await requestJson(
      baseUrl,
      `/api/boards/${board_id}/comments`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${commenter_token}` },
        body: JSON.stringify({
          object_id: v1Ids[0],
          body: 'Hey @owner please review this sticky note!',
        }),
      },
    );
    assert.strictEqual(commenterPost.status, 201);
    assert.strictEqual(commenterPost.data.comment.mentions.length, 1);
    const commentId: string = commenterPost.data.comment.id;

    const ownerNotifs = await requestJson(baseUrl, '/api/notifications', {
      headers: { Authorization: `Bearer ${owner_token}` },
    });
    assert.strictEqual(ownerNotifs.status, 200);
    assert.ok(ownerNotifs.data.unread_count >= 1);
    const notif = ownerNotifs.data.notifications.find(
      (n: { comment_id: string }) => n.comment_id === commentId,
    );
    assert.ok(notif, 'Owner must receive mention notification');

    const markRead = await requestJson(
      baseUrl,
      `/api/notifications/${notif.id}/read`,
      {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${owner_token}` },
      },
    );
    assert.strictEqual(markRead.status, 200);
    assert.strictEqual(markRead.data.notification.read, true);

    const resolveRes = await requestJson(
      baseUrl,
      `/api/boards/${board_id}/comments/${commentId}`,
      {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${commenter_token}` },
        body: JSON.stringify({ resolved: true }),
      },
    );
    assert.strictEqual(resolveRes.status, 200);
    assert.strictEqual(resolveRes.data.comment.resolved, true);

    console.log(
      'PASS [3] Comments, @owner mention notifications, read toggle, resolve, and viewer 403 verified',
    );
    console.log('\nALL SPRINT 3 VERIFICATION CHECKS PASSED.');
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
    await realtime.close();
    await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    await pool.end();
  }
}

run().catch((err) => {
  console.error('SPRINT 3 VERIFICATION FAILED:', err);
  process.exit(1);
});
