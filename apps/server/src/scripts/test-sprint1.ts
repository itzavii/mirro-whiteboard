import assert from 'assert';
import { AddressInfo } from 'net';
import { createApp } from '../app.js';
import { docManager } from '../crdt/docManager.js';
import { runMigrations } from '../db/migrate.js';
import { pool } from '../db/pool.js';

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

async function run() {
  await runMigrations();

  const app = createApp();
  const server = app.listen(0);
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // 1. Create eval session and verify exact 5 keys
    const sessionRes = await requestJson(baseUrl, '/api/eval/session', {
      method: 'POST',
    });
    assert.strictEqual(sessionRes.status, 201, 'POST /api/eval/session should return 201');
    const keys = Object.keys(sessionRes.data).sort();
    assert.deepStrictEqual(
      keys,
      ['board_id', 'commenter_token', 'editor_token', 'owner_token', 'viewer_token'],
      'Session response must have exact 5 keys',
    );
    const {
      board_id,
      owner_token,
      editor_token,
      commenter_token,
      viewer_token,
    } = sessionRes.data;
    console.log('PASS [1] /api/eval/session returned exact 5 keys for board:', board_id);

    // 2. Unauthenticated request returns 401
    const unauthRes = await requestJson(baseUrl, `/api/boards/${board_id}/objects`);
    assert.strictEqual(unauthRes.status, 401, 'Unauthenticated GET must return 401');
    console.log('PASS [2] Unauthenticated request returned 401');

    // 3. Owner creates sticky object
    const ownerCreateRes = await requestJson(
      baseUrl,
      `/api/boards/${board_id}/objects`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${owner_token}` },
        body: JSON.stringify({
          type: 'sticky',
          x: 100,
          y: 200,
          w: 220,
          h: 160,
          text: 'Initial sticky by owner',
          color: '#fef08a',
        }),
      },
    );
    assert.strictEqual(ownerCreateRes.status, 201, 'Owner POST should return 201');
    assert.ok(ownerCreateRes.data.id, 'Owner POST should return object id');
    const stickyId = ownerCreateRes.data.id;
    console.log('PASS [3] Owner created sticky object:', stickyId);

    // 4. Editor creates rect object & patches owner's sticky
    const editorCreateRes = await requestJson(
      baseUrl,
      `/api/boards/${board_id}/objects`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${editor_token}` },
        body: JSON.stringify({
          type: 'rect',
          x: 400,
          y: 250,
          w: 180,
          h: 120,
          text: 'Architecture Box',
        }),
      },
    );
    assert.strictEqual(editorCreateRes.status, 201, 'Editor POST should return 201');
    const rectId = editorCreateRes.data.id;

    const editorPatchRes = await requestJson(
      baseUrl,
      `/api/boards/${board_id}/objects/${stickyId}`,
      {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${editor_token}` },
        body: JSON.stringify({
          x: 140,
          text: 'Updated by editor',
        }),
      },
    );
    assert.strictEqual(editorPatchRes.status, 200, 'Editor PATCH should return 200');
    assert.strictEqual(editorPatchRes.data.x, 140);
    assert.strictEqual(editorPatchRes.data.text, 'Updated by editor');
    console.log('PASS [4] Editor created rect and patched sticky object');

    // 5. Commenter & viewer get 403 on POST and PATCH, 200 on GET
    for (const [role, token] of [
      ['commenter', commenter_token],
      ['viewer', viewer_token],
    ] as const) {
      const postRes = await requestJson(
        baseUrl,
        `/api/boards/${board_id}/objects`,
        {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}` },
          body: JSON.stringify({
            type: 'text',
            x: 10,
            y: 10,
            w: 100,
            h: 40,
            text: 'Unauthorized',
          }),
        },
      );
      assert.strictEqual(postRes.status, 403, `${role} POST must return 403`);

      const patchRes = await requestJson(
        baseUrl,
        `/api/boards/${board_id}/objects/${stickyId}`,
        {
          method: 'PATCH',
          headers: { Authorization: `Bearer ${token}` },
          body: JSON.stringify({ text: 'Hack' }),
        },
      );
      assert.strictEqual(patchRes.status, 403, `${role} PATCH must return 403`);

      const getRes = await requestJson(
        baseUrl,
        `/api/boards/${board_id}/objects`,
        {
          headers: { Authorization: `Bearer ${token}` },
        },
      );
      assert.strictEqual(getRes.status, 200, `${role} GET must return 200`);
      assert.strictEqual(getRes.data.objects.length, 2, `${role} GET should see 2 objects`);
    }
    console.log('PASS [5] Commenter & viewer blocked (403) on POST/PATCH and allowed (200) on GET');

    // 6. Verify GET objects before eviction, then evict in-memory Y.Doc & reload from Postgres
    const beforeEvict = await requestJson(
      baseUrl,
      `/api/boards/${board_id}/objects`,
      { headers: { Authorization: `Bearer ${owner_token}` } },
    );
    assert.strictEqual(beforeEvict.status, 200);
    assert.strictEqual(beforeEvict.data.objects.length, 2);

    await docManager.evictDoc(board_id);
    assert.strictEqual(docManager.isLoaded(board_id), false, 'Doc must be evicted from memory');

    const afterReload = await requestJson(
      baseUrl,
      `/api/boards/${board_id}/objects`,
      { headers: { Authorization: `Bearer ${owner_token}` } },
    );
    assert.strictEqual(afterReload.status, 200);
    assert.strictEqual(docManager.isLoaded(board_id), true, 'Doc must be reloaded into memory');

    const sortById = (arr: Array<{ id: string }>) =>
      [...arr].sort((a, b) => a.id.localeCompare(b.id));
    assert.deepStrictEqual(
      sortById(afterReload.data.objects),
      sortById(beforeEvict.data.objects),
      'Reloaded Y.Doc from Postgres must match pre-eviction objects identically',
    );
    const reloadedSticky = afterReload.data.objects.find(
      (o: { id: string }) => o.id === stickyId,
    );
    const reloadedRect = afterReload.data.objects.find(
      (o: { id: string }) => o.id === rectId,
    );
    assert.strictEqual(reloadedSticky.text, 'Updated by editor');
    assert.strictEqual(reloadedSticky.x, 140);
    assert.strictEqual(reloadedRect.text, 'Architecture Box');
    console.log('PASS [6] Evicted Y.Doc and reloaded identical state from PostgreSQL');

    console.log('\nALL SPRINT 1 VERIFICATION CHECKS PASSED.');
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await pool.end();
  }
}

run().catch((err) => {
  console.error('SPRINT 1 VERIFICATION FAILED:', err);
  process.exit(1);
});
