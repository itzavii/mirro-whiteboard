import assert from 'assert';
import http from 'http';
import { AddressInfo } from 'net';
import { randomUUID } from 'crypto';
import Redis from 'ioredis';
import * as decoding from 'lib0/decoding';
import * as encoding from 'lib0/encoding';
import WebSocket from 'ws';
import * as awarenessProtocol from 'y-protocols/awareness';
import * as syncProtocol from 'y-protocols/sync';
import * as Y from 'yjs';
import { createApp } from '../app.js';
import { config } from '../config.js';
import { runMigrations } from '../db/migrate.js';
import { pool } from '../db/pool.js';
import { syncChannelFor } from '../realtime/redisPubSub.js';
import { setupRealtimeServer } from '../realtime/wsServer.js';

const MESSAGE_SYNC = 0;
const MESSAGE_AWARENESS = 1;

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
    await new Promise((r) => setTimeout(r, 40));
  }
  throw new Error(`Timed out waiting for: ${label}`);
}

class TestYjsWsClient {
  readonly doc = new Y.Doc();
  readonly awareness = new awarenessProtocol.Awareness(this.doc);
  ws: WebSocket | null = null;
  private synced = false;
  private updateHandler: (update: Uint8Array, origin: unknown) => void;

  constructor(
    private wsUrl: string,
    readonly name: string,
  ) {
    this.updateHandler = (update: Uint8Array, origin: unknown) => {
      if (origin === 'remote-ws' || !this.ws || this.ws.readyState !== WebSocket.OPEN) {
        return;
      }
      const encoder = encoding.createEncoder();
      encoding.writeVarUint(encoder, MESSAGE_SYNC);
      syncProtocol.writeUpdate(encoder, update);
      this.ws.send(encoding.toUint8Array(encoder));
    };
    this.doc.on('update', this.updateHandler);
  }

  async connect(): Promise<void> {
    this.synced = false;
    await new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(this.wsUrl);
      this.ws = ws;

      ws.once('open', () => {
        const encoder = encoding.createEncoder();
        encoding.writeVarUint(encoder, MESSAGE_SYNC);
        syncProtocol.writeSyncStep1(encoder, this.doc);
        ws.send(encoding.toUint8Array(encoder));
        resolve();
      });

      ws.once('error', (err) => reject(err));

      ws.on('message', (raw: Buffer | ArrayBuffer | Buffer[]) => {
        const bytes = Array.isArray(raw)
          ? new Uint8Array(Buffer.concat(raw))
          : raw instanceof ArrayBuffer
            ? new Uint8Array(raw)
            : new Uint8Array(raw);

        const decoder = decoding.createDecoder(bytes);
        const encoder = encoding.createEncoder();
        const messageType = decoding.readVarUint(decoder);

        if (messageType === MESSAGE_SYNC) {
          encoding.writeVarUint(encoder, MESSAGE_SYNC);
          const syncType = syncProtocol.readSyncMessage(
            decoder,
            encoder,
            this.doc,
            'remote-ws',
          );
          if (syncType === syncProtocol.messageYjsSyncStep2) {
            this.synced = true;
          }
          if (encoding.length(encoder) > 1 && ws.readyState === WebSocket.OPEN) {
            ws.send(encoding.toUint8Array(encoder));
          }
        } else if (messageType === MESSAGE_AWARENESS) {
          awarenessProtocol.applyAwarenessUpdate(
            this.awareness,
            decoding.readVarUint8Array(decoder),
            'remote-ws',
          );
        }
      });
    });

    await waitFor(() => this.synced, 5000, `${this.name} initial sync`);
  }

  createObject(id: string, fields: Record<string, unknown>): void {
    const objectsMap = this.doc.getMap<Y.Map<unknown>>('objects');
    this.doc.transact(() => {
      const yObj = new Y.Map<unknown>();
      yObj.set('id', id);
      for (const [k, v] of Object.entries(fields)) {
        yObj.set(k, v);
      }
      objectsMap.set(id, yObj);
    }, 'local-test');
  }

  patchObject(id: string, fields: Record<string, unknown>): void {
    const objectsMap = this.doc.getMap<Y.Map<unknown>>('objects');
    const yObj = objectsMap.get(id);
    if (!yObj) throw new Error(`${this.name}: missing object ${id}`);
    this.doc.transact(() => {
      for (const [k, v] of Object.entries(fields)) {
        yObj.set(k, v);
      }
    }, 'local-test');
  }

  getObjects(): Array<Record<string, unknown>> {
    const objectsMap = this.doc.getMap<Y.Map<unknown>>('objects');
    const out: Array<Record<string, unknown>> = [];
    objectsMap.forEach((m) => out.push(m.toJSON()));
    return out;
  }

  async disconnect(): Promise<void> {
    if (!this.ws) return;
    const ws = this.ws;
    this.ws = null;
    if (ws.readyState === WebSocket.CLOSED) return;
    await new Promise<void>((resolve) => {
      ws.once('close', () => resolve());
      ws.close();
    });
  }

  async destroy(): Promise<void> {
    await this.disconnect();
    this.doc.off('update', this.updateHandler);
    this.awareness.destroy();
    this.doc.destroy();
  }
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

  const clients: TestYjsWsClient[] = [];
  const extraRedisPub = new Redis(config.redisUrl);

  try {
    // 0. Create eval session
    const sessionRes = await requestJson(baseUrl, '/api/eval/session', {
      method: 'POST',
    });
    assert.strictEqual(sessionRes.status, 201);
    const { board_id, owner_token, editor_token, viewer_token } =
      sessionRes.data;
    console.log('SETUP Eval board created:', board_id);

    // 1. Concurrent multi-client sync: 6 WS clients + 1 REST eval client
    const tokens = [
      owner_token,
      editor_token,
      owner_token,
      editor_token,
      owner_token,
      editor_token,
    ];
    for (let i = 0; i < 6; i += 1) {
      const c = new TestYjsWsClient(
        `${wsBase}/${board_id}?token=${encodeURIComponent(tokens[i])}`,
        `ws-client-${i + 1}`,
      );
      clients.push(c);
      await c.connect();
    }

    const wsCreatedIds: string[] = [];
    await Promise.all([
      ...clients.map(async (client, idx) => {
        const id1 = randomUUID();
        const id2 = randomUUID();
        wsCreatedIds.push(id1, id2);
        client.createObject(id1, {
          type: 'sticky',
          x: idx * 120,
          y: 50,
          w: 180,
          h: 140,
          text: `Sticky ${idx}-1`,
        });
        await new Promise((r) => setTimeout(r, 15));
        client.createObject(id2, {
          type: 'rect',
          x: idx * 120,
          y: 260,
          w: 160,
          h: 100,
          text: `Rect ${idx}-2`,
        });
        client.patchObject(id1, { text: `Patched Sticky ${idx}-1` });
      }),
      (async () => {
        const rest1 = await requestJson(
          baseUrl,
          `/api/boards/${board_id}/objects`,
          {
            method: 'POST',
            headers: { Authorization: `Bearer ${owner_token}` },
            body: JSON.stringify({
              type: 'ellipse',
              x: 900,
              y: 100,
              w: 150,
              h: 150,
              text: 'REST Ellipse',
            }),
          },
        );
        assert.strictEqual(rest1.status, 201);
        const rest2 = await requestJson(
          baseUrl,
          `/api/boards/${board_id}/objects`,
          {
            method: 'POST',
            headers: { Authorization: `Bearer ${editor_token}` },
            body: JSON.stringify({
              type: 'text',
              x: 900,
              y: 300,
              w: 200,
              h: 50,
              text: 'REST Text',
            }),
          },
        );
        assert.strictEqual(rest2.status, 201);
        const restPatch = await requestJson(
          baseUrl,
          `/api/boards/${board_id}/objects/${rest1.data.id}`,
          {
            method: 'PATCH',
            headers: { Authorization: `Bearer ${editor_token}` },
            body: JSON.stringify({ text: 'REST Ellipse Patched' }),
          },
        );
        assert.strictEqual(restPatch.status, 200);
      })(),
    ]);

    const expectedTotal = 14;
    await waitFor(
      () => clients.every((c) => c.getObjects().length === expectedTotal),
      8000,
      'all 6 WS clients converge to 14 objects',
    );

    const restAfterSync = await requestJson(
      baseUrl,
      `/api/boards/${board_id}/objects`,
      { headers: { Authorization: `Bearer ${owner_token}` } },
    );
    assert.strictEqual(restAfterSync.status, 200);
    assert.strictEqual(restAfterSync.data.objects.length, expectedTotal);

    const canonicalSort = (arr: Array<Record<string, unknown>>) =>
      [...arr]
        .map((o) => ({ id: o.id, type: o.type, x: o.x, y: o.y, text: o.text }))
        .sort((a, b) => String(a.id).localeCompare(String(b.id)));

    const canonicalRest = canonicalSort(restAfterSync.data.objects);
    for (const c of clients) {
      assert.deepStrictEqual(
        canonicalSort(c.getObjects()),
        canonicalRest,
        `${c.name} state must match REST state identically`,
      );
    }
    console.log(
      'PASS [1] 6 WS clients + REST client converged identically to 14 objects',
    );

    // 2. WebSocket RBAC: unauth rejected (401) & viewer mutation dropped
    const unauthWsFailed = await new Promise<boolean>((resolve) => {
      const ws = new WebSocket(`${wsBase}/${board_id}`);
      ws.once('unexpected-response', (_req, res) => {
        resolve(res.statusCode === 401);
      });
      ws.once('open', () => {
        ws.close();
        resolve(false);
      });
      ws.once('error', () => resolve(true));
    });
    assert.strictEqual(unauthWsFailed, true, 'Unauth WS must be rejected');

    const viewerClient = new TestYjsWsClient(
      `${wsBase}/${board_id}?token=${encodeURIComponent(viewer_token)}`,
      'viewer-client',
    );
    clients.push(viewerClient);
    await viewerClient.connect();
    assert.strictEqual(viewerClient.getObjects().length, expectedTotal);

    const prevRejected = realtime.rejectedMutations;
    const hackId = randomUUID();
    viewerClient.createObject(hackId, {
      type: 'sticky',
      x: 0,
      y: 0,
      w: 100,
      h: 100,
      text: 'Hacked by viewer',
    });

    await waitFor(
      () => realtime.rejectedMutations > prevRejected,
      3000,
      'server rejects viewer Yjs mutation frame',
    );

    const restAfterViewerHack = await requestJson(
      baseUrl,
      `/api/boards/${board_id}/objects`,
      { headers: { Authorization: `Bearer ${owner_token}` } },
    );
    assert.strictEqual(restAfterViewerHack.data.objects.length, expectedTotal);
    assert.strictEqual(
      restAfterViewerHack.data.objects.some(
        (o: { id: string }) => o.id === hackId,
      ),
      false,
      'Viewer mutation must never enter server Y.Doc',
    );
    console.log(
      'PASS [2] Unauthenticated WS rejected & viewer mutation frame dropped by server RBAC',
    );

    // 3. Offline edit & merge
    const offlineClient = clients[0];
    const onlineClient = clients[1];
    await offlineClient.disconnect();

    const offlineObjId = randomUUID();
    offlineClient.createObject(offlineObjId, {
      type: 'sticky',
      x: -200,
      y: -150,
      w: 200,
      h: 150,
      text: 'Created offline',
    });
    offlineClient.patchObject(wsCreatedIds[0], {
      text: 'Edited while offline',
    });

    const onlineObjId = randomUUID();
    onlineClient.createObject(onlineObjId, {
      type: 'frame',
      x: 500,
      y: 500,
      w: 400,
      h: 300,
      title: 'Created online',
      text: 'Created online',
    });

    // Wait briefly for online edit to hit server before reconnect
    await waitFor(
      () =>
        clients[2]
          .getObjects()
          .some((o) => o.id === onlineObjId),
      3000,
      'online edit synced to peers',
    );

    await offlineClient.connect();

    await waitFor(
      () =>
        offlineClient.getObjects().length === 16 &&
        onlineClient.getObjects().length === 16 &&
        viewerClient.getObjects().some((o) => o.id === offlineObjId) &&
        viewerClient.getObjects().some((o) => o.id === onlineObjId),
      5000,
      'offline + online edits merge cleanly to 16 objects',
    );

    const restAfterMerge = await requestJson(
      baseUrl,
      `/api/boards/${board_id}/objects`,
      { headers: { Authorization: `Bearer ${owner_token}` } },
    );
    assert.strictEqual(restAfterMerge.data.objects.length, 16);

    const offlinePatched = onlineClient
      .getObjects()
      .find((o) => o.id === wsCreatedIds[0]);
    assert.strictEqual(offlinePatched?.text, 'Edited while offline');
    console.log(
      'PASS [3] Offline edits merged cleanly with concurrent online edits (16 objects)',
    );

    // 4. Redis Pub/Sub multi-instance simulation
    const simDoc = new Y.Doc();
    const simMap = simDoc.getMap<Y.Map<unknown>>('objects');
    const redisObjId = randomUUID();
    let capturedUpdate: Uint8Array | null = null;
    simDoc.on('update', (u: Uint8Array) => {
      capturedUpdate = u;
    });
    simDoc.transact(() => {
      const m = new Y.Map<unknown>();
      m.set('id', redisObjId);
      m.set('type', 'connector');
      m.set('x', 10);
      m.set('y', 10);
      m.set('w', 200);
      m.set('h', 80);
      m.set('text', 'From Instance 2');
      simMap.set(redisObjId, m);
    });
    simDoc.destroy();

    assert.ok(capturedUpdate, 'Expected captured Yjs update for Redis test');
    await extraRedisPub.publish(
      syncChannelFor(board_id),
      JSON.stringify({
        instanceId: 'simulated-instance-2',
        data: Buffer.from(capturedUpdate!).toString('base64'),
      }),
    );

    await waitFor(
      () =>
        onlineClient.getObjects().some((o) => o.id === redisObjId) &&
        viewerClient.getObjects().some((o) => o.id === redisObjId),
      5000,
      'Redis Pub/Sub update applied and broadcast to WS clients',
    );
    console.log(
      'PASS [4] Redis Pub/Sub cross-instance update applied and broadcast to live WS clients',
    );

    console.log('\nALL SPRINT 2 VERIFICATION CHECKS PASSED.');
  } finally {
    await Promise.allSettled(clients.map((c) => c.destroy()));
    await extraRedisPub.quit();
    await realtime.close();
    await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    await pool.end();
  }
}

run().catch((err) => {
  console.error('SPRINT 2 VERIFICATION FAILED:', err);
  process.exit(1);
});
