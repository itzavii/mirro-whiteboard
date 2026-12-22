import { randomUUID } from 'crypto';
import { EventEmitter } from 'events';
import * as Y from 'yjs';
import {
  BoardObject,
  CreateBoardObjectInput,
  UpdateBoardObjectInput,
} from '@mirro/shared';
import { pool } from '../db/pool';

export const HYDRATION_ORIGIN = 'hydration';
export const REDIS_SYNC_ORIGIN = 'redis-sync';

export interface BoardUpdateEvent {
  boardId: string;
  update: Uint8Array;
  origin: unknown;
}

function formatOriginLabel(origin: unknown): string {
  if (typeof origin === 'string') return origin;
  if (
    typeof origin === 'object' &&
    origin !== null &&
    'userId' in origin &&
    typeof (origin as { userId?: unknown }).userId === 'string'
  ) {
    return `ws:${(origin as { userId: string }).userId}`;
  }
  return origin != null ? String(origin) : 'unknown';
}

export class BoardDocManager extends EventEmitter {
  private docs = new Map<string, Y.Doc>();
  private loading = new Map<string, Promise<Y.Doc>>();
  private writeQueues = new Map<string, Promise<void>>();

  async getOrLoadDoc(boardId: string): Promise<Y.Doc> {
    const existing = this.docs.get(boardId);
    if (existing) {
      return existing;
    }

    const inflight = this.loading.get(boardId);
    if (inflight) {
      return inflight;
    }

    const loadPromise = this.loadFromDb(boardId);
    this.loading.set(boardId, loadPromise);
    try {
      const doc = await loadPromise;
      this.docs.set(boardId, doc);
      return doc;
    } finally {
      this.loading.delete(boardId);
    }
  }

  private async loadFromDb(boardId: string): Promise<Y.Doc> {
    const doc = new Y.Doc();
    doc.getMap<Y.Map<unknown>>('objects');

    const snapshotRes = await pool.query<{
      snapshot: Buffer;
      created_at: Date;
    }>(
      `SELECT snapshot, created_at
       FROM board_snapshots
       WHERE board_id = $1
       ORDER BY version DESC, id DESC
       LIMIT 1`,
      [boardId],
    );

    let updatesQuery = `SELECT update_blob FROM board_updates WHERE board_id = $1 ORDER BY id ASC`;
    let updatesParams: unknown[] = [boardId];

    if (snapshotRes.rowCount && snapshotRes.rowCount > 0) {
      const latestSnapshot = snapshotRes.rows[0];
      Y.applyUpdate(
        doc,
        new Uint8Array(latestSnapshot.snapshot),
        HYDRATION_ORIGIN,
      );
      updatesQuery = `SELECT update_blob FROM board_updates WHERE board_id = $1 AND created_at >= $2 ORDER BY id ASC`;
      updatesParams = [boardId, latestSnapshot.created_at];
    }

    const updatesRes = await pool.query<{ update_blob: Buffer }>(
      updatesQuery,
      updatesParams,
    );

    for (const row of updatesRes.rows) {
      Y.applyUpdate(doc, new Uint8Array(row.update_blob), HYDRATION_ORIGIN);
    }

    doc.on('update', (update: Uint8Array, origin: unknown) => {
      if (origin === HYDRATION_ORIGIN) {
        return;
      }

      if (origin !== REDIS_SYNC_ORIGIN) {
        const originLabel = formatOriginLabel(origin);
        const prevQueue = this.writeQueues.get(boardId) ?? Promise.resolve();
        const nextQueue = prevQueue
          .then(async () => {
            await pool.query(
              `INSERT INTO board_updates (board_id, update_blob, origin)
               VALUES ($1, $2, $3)`,
              [boardId, Buffer.from(update), originLabel],
            );
          })
          .catch((err) => {
            console.error(
              `[docManager] failed to persist update for board ${boardId}:`,
              err,
            );
            throw err;
          });

        this.writeQueues.set(boardId, nextQueue);
      }

      const event: BoardUpdateEvent = {
        boardId,
        update,
        origin,
      };
      this.emit('board:update', event);
    });

    return doc;
  }

  applyRemoteUpdate(
    boardId: string,
    update: Uint8Array,
    origin: string = REDIS_SYNC_ORIGIN,
  ): boolean {
    const doc = this.docs.get(boardId);
    if (!doc) {
      return false;
    }
    Y.applyUpdate(doc, update, origin);
    return true;
  }

  async waitForWrites(boardId: string): Promise<void> {
    const queue = this.writeQueues.get(boardId);
    if (queue) {
      await queue;
    }
  }

  async evictDoc(boardId: string): Promise<void> {
    await this.waitForWrites(boardId);
    const doc = this.docs.get(boardId);
    if (doc) {
      doc.destroy();
      this.docs.delete(boardId);
    }
    this.writeQueues.delete(boardId);
  }

  isLoaded(boardId: string): boolean {
    return this.docs.has(boardId);
  }

  async getObjects(boardId: string): Promise<BoardObject[]> {
    const doc = await this.getOrLoadDoc(boardId);
    const objectsMap = doc.getMap<Y.Map<unknown>>('objects');
    const objects: BoardObject[] = [];
    objectsMap.forEach((objMap) => {
      objects.push(objMap.toJSON() as BoardObject);
    });
    return objects;
  }

  async createObject(
    boardId: string,
    input: CreateBoardObjectInput,
    userId: string,
  ): Promise<BoardObject> {
    const doc = await this.getOrLoadDoc(boardId);
    const objectsMap = doc.getMap<Y.Map<unknown>>('objects');
    const id = randomUUID();
    const now = new Date().toISOString();

    let created!: BoardObject;

    doc.transact(() => {
      const objMap = new Y.Map<unknown>();
      objMap.set('id', id);
      for (const [key, value] of Object.entries(input)) {
        if (key === 'id' || value === undefined) continue;
        objMap.set(key, value);
      }
      objMap.set('createdBy', userId);
      objMap.set('createdAt', now);
      objMap.set('updatedAt', now);

      objectsMap.set(id, objMap);
      created = objMap.toJSON() as BoardObject;
    }, `rest:${userId}`);

    await this.waitForWrites(boardId);
    return created;
  }

  async updateObject(
    boardId: string,
    objectId: string,
    patch: UpdateBoardObjectInput,
    userId: string,
  ): Promise<BoardObject | null> {
    const doc = await this.getOrLoadDoc(boardId);
    const objectsMap = doc.getMap<Y.Map<unknown>>('objects');
    const objMap = objectsMap.get(objectId);
    if (!objMap) {
      return null;
    }

    const now = new Date().toISOString();
    let updated!: BoardObject;

    doc.transact(() => {
      for (const [key, value] of Object.entries(patch)) {
        if (
          key === 'id' ||
          key === 'createdBy' ||
          key === 'createdAt' ||
          value === undefined
        ) {
          continue;
        }
        objMap.set(key, value);
      }
      objMap.set('updatedAt', now);
      updated = objMap.toJSON() as BoardObject;
    }, `rest:${userId}`);

    await this.waitForWrites(boardId);
    return updated;
  }

  async saveSnapshot(boardId: string): Promise<number> {
    const doc = await this.getOrLoadDoc(boardId);
    await this.waitForWrites(boardId);

    const stateVector = Buffer.from(Y.encodeStateVector(doc));
    const snapshot = Buffer.from(Y.encodeStateAsUpdate(doc));

    const versionRes = await pool.query<{ next_version: number }>(
      `SELECT COALESCE(MAX(version), 0) + 1 AS next_version
       FROM board_snapshots
       WHERE board_id = $1`,
      [boardId],
    );
    const nextVersion = versionRes.rows[0].next_version;

    await pool.query(
      `INSERT INTO board_snapshots (board_id, version, state_vector, snapshot)
       VALUES ($1, $2, $3, $4)`,
      [boardId, nextVersion, stateVector, snapshot],
    );

    return nextVersion;
  }
}

export const docManager = new BoardDocManager();
