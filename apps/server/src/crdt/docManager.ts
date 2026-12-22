import { randomUUID } from 'crypto';
import { EventEmitter } from 'events';
import * as Y from 'yjs';
import {
  AiObjectOperation,
  AiUndoConflict,
  AiUndoOps,
  BoardObject,
  BoardVersionSummary,
  CreateBoardObjectInput,
  UpdateBoardObjectInput,
} from '@mirro/shared';
import { config } from '../config.js';
import { pool } from '../db/pool.js';

export const HYDRATION_ORIGIN = 'hydration';
export const REDIS_SYNC_ORIGIN = 'redis-sync';
export const VERSION_RESTORE_ORIGIN = 'version-restore';
export const AI_FACILITATOR_ORIGIN = 'ai-facilitator';
export const AI_FACILITATOR_UNDO_ORIGIN = 'ai-facilitator-undo';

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

function valuesEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (
    a === null ||
    b === null ||
    typeof a !== 'object' ||
    typeof b !== 'object'
  ) {
    return false;
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) {
      return false;
    }
    for (let i = 0; i < a.length; i += 1) {
      if (!valuesEqual(a[i], b[i])) return false;
    }
    return true;
  }
  const objA = a as Record<string, unknown>;
  const objB = b as Record<string, unknown>;
  const keysA = Object.keys(objA).filter((k) => objA[k] !== undefined);
  const keysB = Object.keys(objB).filter((k) => objB[k] !== undefined);
  if (keysA.length !== keysB.length) return false;
  for (const k of keysA) {
    if (
      !Object.prototype.hasOwnProperty.call(objB, k) ||
      !valuesEqual(objA[k], objB[k])
    ) {
      return false;
    }
  }
  return true;
}

export class BoardDocManager extends EventEmitter {
  private docs = new Map<string, Y.Doc>();
  private loading = new Map<string, Promise<Y.Doc>>();
  private writeQueues = new Map<string, Promise<void>>();
  private updateCounts = new Map<string, number>();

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
    this.updateCounts.set(boardId, updatesRes.rowCount ?? 0);

    doc.on('update', (update: Uint8Array, origin: unknown) => {
      if (origin === HYDRATION_ORIGIN) {
        return;
      }

      if (origin !== REDIS_SYNC_ORIGIN) {
        const originLabel = formatOriginLabel(origin);
        const prevQueue = this.writeQueues.get(boardId) ?? Promise.resolve();
        const nextQueue = prevQueue
          .then(async () => {
            const insertRes = await pool.query<{ id: string }>(
              `INSERT INTO board_updates (board_id, update_blob, origin)
               VALUES ($1, $2, $3)
               RETURNING id`,
              [boardId, Buffer.from(update), originLabel],
            );
            const insertedId = Number(insertRes.rows[0].id);
            const nextCount = (this.updateCounts.get(boardId) ?? 0) + 1;
            if (nextCount >= config.compactThreshold) {
              this.updateCounts.set(boardId, 0);
              await this.compactBoardLocked(
                boardId,
                doc,
                insertedId,
                'Auto-compaction',
              );
            } else {
              this.updateCounts.set(boardId, nextCount);
            }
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

  private async compactBoardLocked(
    boardId: string,
    doc: Y.Doc,
    upToUpdateId: number | null,
    label: string | null,
  ): Promise<BoardVersionSummary> {
    const stateVector = Buffer.from(Y.encodeStateVector(doc));
    const snapshot = Buffer.from(Y.encodeStateAsUpdate(doc));

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const snapRes = await client.query<{
        id: string;
        version: number;
        label: string | null;
        created_at: Date;
      }>(
        `INSERT INTO board_snapshots (board_id, version, label, state_vector, snapshot)
         VALUES (
           $1,
           COALESCE((SELECT MAX(version) FROM board_snapshots WHERE board_id = $1), 0) + 1,
           $2,
           $3,
           $4
         )
         RETURNING id, version, label, created_at`,
        [boardId, label, stateVector, snapshot],
      );

      if (upToUpdateId !== null) {
        await client.query(
          `DELETE FROM board_updates WHERE board_id = $1 AND id <= $2`,
          [boardId, upToUpdateId],
        );
      } else {
        await client.query(
          `DELETE FROM board_updates WHERE board_id = $1 AND created_at <= $2`,
          [boardId, snapRes.rows[0].created_at],
        );
      }

      await client.query('COMMIT');
      const row = snapRes.rows[0];
      return {
        id: Number(row.id),
        version: row.version,
        label: row.label,
        created_at: row.created_at.toISOString(),
      };
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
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
    this.updateCounts.delete(boardId);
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

  async saveSnapshot(
    boardId: string,
    label: string | null = null,
    compactUpdates = false,
  ): Promise<BoardVersionSummary> {
    const doc = await this.getOrLoadDoc(boardId);
    await this.waitForWrites(boardId);

    if (compactUpdates) {
      this.updateCounts.set(boardId, 0);
      return this.compactBoardLocked(boardId, doc, null, label);
    }

    const stateVector = Buffer.from(Y.encodeStateVector(doc));
    const snapshot = Buffer.from(Y.encodeStateAsUpdate(doc));

    const snapRes = await pool.query<{
      id: string;
      version: number;
      label: string | null;
      created_at: Date;
    }>(
      `INSERT INTO board_snapshots (board_id, version, label, state_vector, snapshot)
       VALUES (
         $1,
         COALESCE((SELECT MAX(version) FROM board_snapshots WHERE board_id = $1), 0) + 1,
         $2,
         $3,
         $4
       )
       RETURNING id, version, label, created_at`,
      [boardId, label, stateVector, snapshot],
    );

    const row = snapRes.rows[0];
    return {
      id: Number(row.id),
      version: row.version,
      label: row.label,
      created_at: row.created_at.toISOString(),
    };
  }

  async restoreVersion(
    boardId: string,
    versionIdOrNumber: number,
  ): Promise<{ version: number; label: string | null; objectsCount: number } | null> {
    const snapRes = await pool.query<{
      id: string;
      version: number;
      label: string | null;
      snapshot: Buffer;
    }>(
      `SELECT id, version, label, snapshot
       FROM board_snapshots
       WHERE board_id = $1 AND (id = $2 OR version = $2)
       ORDER BY (id = $2) DESC, version DESC
       LIMIT 1`,
      [boardId, versionIdOrNumber],
    );

    if (snapRes.rowCount === 0) {
      return null;
    }

    const targetRow = snapRes.rows[0];
    const targetDoc = new Y.Doc();
    Y.applyUpdate(targetDoc, new Uint8Array(targetRow.snapshot));

    const liveDoc = await this.getOrLoadDoc(boardId);
    const targetObjects = targetDoc.getMap<Y.Map<unknown>>('objects');
    const liveObjects = liveDoc.getMap<Y.Map<unknown>>('objects');

    liveDoc.transact(() => {
      // Remove objects absent from target snapshot
      for (const existingKey of Array.from(liveObjects.keys())) {
        if (!targetObjects.has(existingKey)) {
          liveObjects.delete(existingKey);
        }
      }

      // Add or patch objects from target snapshot
      targetObjects.forEach((targetObjMap, objId) => {
        const targetJson = targetObjMap.toJSON();
        const liveObjMap = liveObjects.get(objId);
        if (!liveObjMap) {
          const fresh = new Y.Map<unknown>();
          for (const [k, v] of Object.entries(targetJson)) {
            fresh.set(k, v);
          }
          liveObjects.set(objId, fresh);
        } else {
          for (const k of Array.from(liveObjMap.keys())) {
            if (!(k in targetJson)) {
              liveObjMap.delete(k);
            }
          }
          for (const [k, v] of Object.entries(targetJson)) {
            if (!valuesEqual(liveObjMap.get(k), v)) {
              liveObjMap.set(k, v);
            }
          }
        }
      });
    }, VERSION_RESTORE_ORIGIN);

    const objectsCount = liveObjects.size;
    targetDoc.destroy();
    await this.waitForWrites(boardId);

    return {
      version: targetRow.version,
      label: targetRow.label,
      objectsCount,
    };
  }

  async applyAiOperations(
    boardId: string,
    operations: AiObjectOperation[],
  ): Promise<AiUndoOps> {
    const doc = await this.getOrLoadDoc(boardId);
    const objectsMap = doc.getMap<Y.Map<unknown>>('objects');

    const undoOps: AiUndoOps = {
      createdIds: [],
      updatedBefore: {},
      deletedBefore: {},
      afterSnapshots: {},
    };

    if (operations.length === 0) {
      return undoOps;
    }

    const touchedIds = new Set<string>();

    doc.transact(() => {
      const now = new Date().toISOString();
      for (const op of operations) {
        if (op.op === 'create') {
          const objMap = new Y.Map<unknown>();
          objectsMap.set(op.id, objMap);
          objMap.set('id', op.id);
          for (const [k, v] of Object.entries(op.object)) {
            if (k === 'id' || v === undefined) continue;
            objMap.set(k, v);
          }
          if (op.object.createdAt === undefined) objMap.set('createdAt', now);
          if (op.object.updatedAt === undefined) objMap.set('updatedAt', now);
          undoOps.createdIds.push(op.id);
          touchedIds.add(op.id);
        } else if (op.op === 'update') {
          const existing = objectsMap.get(op.id);
          if (!existing) continue;
          if (!(op.id in undoOps.updatedBefore)) {
            undoOps.updatedBefore[op.id] = existing.toJSON() as Record<
              string,
              unknown
            >;
          }
          for (const [k, v] of Object.entries(op.fields)) {
            if (k === 'id' || v === undefined) continue;
            existing.set(k, v);
          }
          existing.set('updatedAt', now);
          touchedIds.add(op.id);
        } else if (op.op === 'delete') {
          const existing = objectsMap.get(op.id);
          if (!existing) continue;
          undoOps.deletedBefore[op.id] = existing.toJSON() as Record<
            string,
            unknown
          >;
          objectsMap.delete(op.id);
        }
      }

      for (const id of touchedIds) {
        const liveObj = objectsMap.get(id);
        if (liveObj) {
          undoOps.afterSnapshots![id] = liveObj.toJSON() as Record<
            string,
            unknown
          >;
        }
      }
    }, AI_FACILITATOR_ORIGIN);

    await this.waitForWrites(boardId);
    return undoOps;
  }

  async undoAiOperations(
    boardId: string,
    undoOps: AiUndoOps,
  ): Promise<{ revertedIds: string[]; conflicts: AiUndoConflict[] }> {
    const doc = await this.getOrLoadDoc(boardId);
    const objectsMap = doc.getMap<Y.Map<unknown>>('objects');

    const revertedIds: string[] = [];
    const conflicts: AiUndoConflict[] = [];
    const afterSnapshots = undoOps.afterSnapshots ?? {};

    doc.transact(() => {
      for (const createdId of undoOps.createdIds) {
        const currentMap = objectsMap.get(createdId);
        if (!currentMap) {
          conflicts.push({
            id: createdId,
            reason: 'Object was already deleted by a collaborator',
          });
          continue;
        }
        const expectedAfter = afterSnapshots[createdId];
        if (
          expectedAfter &&
          !valuesEqual(currentMap.toJSON(), expectedAfter)
        ) {
          conflicts.push({
            id: createdId,
            reason: 'Object was modified by a collaborator after AI creation',
          });
          continue;
        }
        objectsMap.delete(createdId);
        revertedIds.push(createdId);
      }

      for (const [id, beforeObj] of Object.entries(undoOps.updatedBefore)) {
        const currentMap = objectsMap.get(id);
        if (!currentMap) {
          conflicts.push({
            id,
            reason: 'Object was deleted by a collaborator after AI update',
          });
          continue;
        }
        const expectedAfter = afterSnapshots[id];
        if (
          expectedAfter &&
          !valuesEqual(currentMap.toJSON(), expectedAfter)
        ) {
          conflicts.push({
            id,
            reason: 'Object was modified by a collaborator after AI update',
          });
          continue;
        }

        for (const key of Array.from(currentMap.keys())) {
          if (!(key in beforeObj)) {
            currentMap.delete(key);
          }
        }
        for (const [k, v] of Object.entries(beforeObj)) {
          if (!valuesEqual(currentMap.get(k), v)) {
            currentMap.set(k, v);
          }
        }
        revertedIds.push(id);
      }

      for (const [id, deletedObj] of Object.entries(undoOps.deletedBefore)) {
        if (objectsMap.has(id)) {
          conflicts.push({
            id,
            reason: 'Object was recreated by a collaborator after AI deletion',
          });
          continue;
        }
        const restored = new Y.Map<unknown>();
        objectsMap.set(id, restored);
        for (const [k, v] of Object.entries(deletedObj)) {
          restored.set(k, v);
        }
        revertedIds.push(id);
      }
    }, AI_FACILITATOR_UNDO_ORIGIN);

    await this.waitForWrites(boardId);
    return { revertedIds, conflicts };
  }
}

export const docManager = new BoardDocManager();
