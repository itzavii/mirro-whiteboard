import { randomUUID } from 'crypto';
import { Router } from 'express';
import bcrypt from 'bcryptjs';
import {
  BOARD_ROLES,
  BoardRole,
  CreateBoardObjectSchema,
  EvalSessionResponse,
  UpdateBoardObjectSchema,
} from '@mirro/shared';
import { docManager } from '../crdt/docManager.js';
import { pool } from '../db/pool.js';
import { authenticate, requireBoardRole } from '../middleware/auth.js';
import { signAuthToken } from '../utils/jwt.js';
import { parseBody } from '../utils/validation.js';

export const evalRouter = Router();

evalRouter.post('/eval/session', async (_req, res, next) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const batchId = randomUUID().slice(0, 8);
    const passwordHash = await bcrypt.hash('eval-session-pass', 4);
    const tokens = {} as Record<BoardRole, string>;
    const userIds = {} as Record<BoardRole, string>;

    for (const role of BOARD_ROLES) {
      const email = `eval-${role}-${batchId}@mirro.local`;
      const name = `Eval ${role}`;
      const userRes = await client.query<{ id: string }>(
        `INSERT INTO users (email, name, password_hash)
         VALUES ($1, $2, $3)
         RETURNING id`,
        [email, name, passwordHash],
      );
      const userId = userRes.rows[0].id;
      userIds[role] = userId;
      tokens[role] = signAuthToken({ id: userId, email, name });
    }

    const wsRes = await client.query<{ id: string }>(
      `INSERT INTO workspaces (name, owner_id)
       VALUES ($1, $2)
       RETURNING id`,
      [`Eval Workspace ${batchId}`, userIds.owner],
    );
    const workspaceId = wsRes.rows[0].id;

    const boardRes = await client.query<{ id: string }>(
      `INSERT INTO boards (workspace_id, title, created_by)
       VALUES ($1, $2, $3)
       RETURNING id`,
      [workspaceId, `Eval Board ${batchId}`, userIds.owner],
    );
    const boardId = boardRes.rows[0].id;

    for (const role of BOARD_ROLES) {
      await client.query(
        `INSERT INTO board_members (board_id, user_id, role)
         VALUES ($1, $2, $3)`,
        [boardId, userIds[role], role],
      );
    }

    await client.query('COMMIT');

    const response: EvalSessionResponse = {
      board_id: boardId,
      owner_token: tokens.owner,
      editor_token: tokens.editor,
      commenter_token: tokens.commenter,
      viewer_token: tokens.viewer,
    };

    res.status(201).json(response);
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    next(err);
  } finally {
    client.release();
  }
});

evalRouter.get(
  '/boards/:board_id/objects',
  authenticate,
  requireBoardRole(['owner', 'editor', 'commenter', 'viewer']),
  async (req, res, next) => {
    try {
      const objects = await docManager.getObjects(req.params.board_id);
      res.json({ objects });
    } catch (err) {
      next(err);
    }
  },
);

evalRouter.post(
  '/boards/:board_id/objects',
  authenticate,
  requireBoardRole(['owner', 'editor']),
  async (req, res, next) => {
    try {
      const body = parseBody(CreateBoardObjectSchema, req.body, res);
      if (!body) return;

      const created = await docManager.createObject(
        req.params.board_id,
        body,
        req.user!.id,
      );
      res.status(201).json({ id: created.id });
    } catch (err) {
      next(err);
    }
  },
);

evalRouter.patch(
  '/boards/:board_id/objects/:id',
  authenticate,
  requireBoardRole(['owner', 'editor']),
  async (req, res, next) => {
    try {
      const body = parseBody(UpdateBoardObjectSchema, req.body, res);
      if (!body) return;

      const updated = await docManager.updateObject(
        req.params.board_id,
        req.params.id,
        body,
        req.user!.id,
      );
      if (!updated) {
        res.status(404).json({ error: 'Object not found' });
        return;
      }
      res.json(updated);
    } catch (err) {
      next(err);
    }
  },
);
