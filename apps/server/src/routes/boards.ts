import crypto from 'crypto';
import { Router } from 'express';
import {
  CreateBoardSchema,
  CreateShareLinkSchema,
  UpdateBoardSchema,
} from '@mirro/shared';
import { pool } from '../db/pool.js';
import { authenticate, requireBoardRole } from '../middleware/auth.js';
import { parseBody } from '../utils/validation.js';

export const boardsRouter = Router();
export const shareRouter = Router();

boardsRouter.use(authenticate);

boardsRouter.post('/', async (req, res, next) => {
  const client = await pool.connect();
  try {
    const body = parseBody(CreateBoardSchema, req.body, res);
    if (!body) return;

    const workspaceId = body.workspaceId ?? body.workspace_id;
    if (!workspaceId) {
      res.status(400).json({ error: 'workspaceId is required' });
      return;
    }

    const ws = await client.query<{ owner_id: string }>(
      'SELECT owner_id FROM workspaces WHERE id = $1',
      [workspaceId],
    );
    if (ws.rowCount === 0) {
      res.status(404).json({ error: 'Workspace not found' });
      return;
    }
    if (ws.rows[0].owner_id !== req.user!.id) {
      res.status(403).json({ error: 'Forbidden: workspace owner only' });
      return;
    }

    await client.query('BEGIN');
    const boardResult = await client.query(
      `INSERT INTO boards (workspace_id, title, created_by)
       VALUES ($1, $2, $3)
       RETURNING id, workspace_id, title, created_by, created_at, updated_at`,
      [workspaceId, body.title.trim(), req.user!.id],
    );
    const board = boardResult.rows[0];

    await client.query(
      `INSERT INTO board_members (board_id, user_id, role)
       VALUES ($1, $2, 'owner')`,
      [board.id, req.user!.id],
    );
    await client.query('COMMIT');

    res.status(201).json({ board, role: 'owner' });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    next(err);
  } finally {
    client.release();
  }
});

boardsRouter.get('/', async (req, res, next) => {
  try {
    const result = await pool.query(
      `SELECT b.id, b.workspace_id, b.title, b.created_by, b.created_at, b.updated_at, bm.role
       FROM boards b
       JOIN board_members bm ON bm.board_id = b.id
       WHERE bm.user_id = $1
       ORDER BY b.updated_at DESC`,
      [req.user!.id],
    );
    res.json({ boards: result.rows });
  } catch (err) {
    next(err);
  }
});

boardsRouter.get(
  '/:board_id/members',
  requireBoardRole(['owner', 'editor', 'commenter', 'viewer']),
  async (req, res, next) => {
    try {
      const result = await pool.query(
        `SELECT bm.user_id, u.name, u.email, bm.role
         FROM board_members bm
         JOIN users u ON u.id = bm.user_id
         WHERE bm.board_id = $1
         ORDER BY u.name ASC`,
        [req.params.board_id],
      );
      res.json({ members: result.rows });
    } catch (err) {
      next(err);
    }
  },
);

boardsRouter.get(
  '/:board_id',
  requireBoardRole(['owner', 'editor', 'commenter', 'viewer']),
  async (req, res, next) => {
    try {
      const result = await pool.query(
        `SELECT id, workspace_id, title, created_by, created_at, updated_at
         FROM boards WHERE id = $1`,
        [req.params.board_id],
      );
      if (result.rowCount === 0) {
        res.status(404).json({ error: 'Board not found' });
        return;
      }
      res.json({ board: result.rows[0], role: req.boardRole });
    } catch (err) {
      next(err);
    }
  },
);

boardsRouter.patch(
  '/:board_id',
  requireBoardRole(['owner', 'editor']),
  async (req, res, next) => {
    try {
      const body = parseBody(UpdateBoardSchema, req.body, res);
      if (!body) return;

      const result = await pool.query(
        `UPDATE boards
         SET title = $1, updated_at = NOW()
         WHERE id = $2
         RETURNING id, workspace_id, title, created_by, created_at, updated_at`,
        [body.title.trim(), req.params.board_id],
      );
      if (result.rowCount === 0) {
        res.status(404).json({ error: 'Board not found' });
        return;
      }
      res.json({ board: result.rows[0] });
    } catch (err) {
      next(err);
    }
  },
);

boardsRouter.delete(
  '/:board_id',
  requireBoardRole(['owner']),
  async (req, res, next) => {
    try {
      const result = await pool.query('DELETE FROM boards WHERE id = $1', [
        req.params.board_id,
      ]);
      if (result.rowCount === 0) {
        res.status(404).json({ error: 'Board not found' });
        return;
      }
      res.status(204).send();
    } catch (err) {
      next(err);
    }
  },
);

boardsRouter.post(
  '/:board_id/share',
  requireBoardRole(['owner']),
  async (req, res, next) => {
    try {
      const body = parseBody(CreateShareLinkSchema, req.body, res);
      if (!body) return;

      const token = crypto.randomBytes(24).toString('hex');
      const expiresAt = body.expiresInHours
        ? new Date(Date.now() + body.expiresInHours * 3600 * 1000)
        : null;

      const result = await pool.query(
        `INSERT INTO share_links (board_id, token, role, expires_at)
         VALUES ($1, $2, $3, $4)
         RETURNING id, board_id, token, role, expires_at, created_at`,
        [req.params.board_id, token, body.role, expiresAt],
      );

      res.status(201).json({ share_link: result.rows[0] });
    } catch (err) {
      next(err);
    }
  },
);

shareRouter.post('/:token/join', authenticate, async (req, res, next) => {
  try {
    const token = req.params.token;
    const linkResult = await pool.query<{
      board_id: string;
      role: string;
      expires_at: Date | null;
    }>(
      `SELECT board_id, role, expires_at
       FROM share_links
       WHERE token = $1`,
      [token],
    );

    if (linkResult.rowCount === 0) {
      res.status(404).json({ error: 'Share link not found' });
      return;
    }

    const link = linkResult.rows[0];
    if (link.expires_at && link.expires_at.getTime() < Date.now()) {
      res.status(410).json({ error: 'Share link has expired' });
      return;
    }

    const memberResult = await pool.query<{ role: string }>(
      `INSERT INTO board_members (board_id, user_id, role)
       VALUES ($1, $2, $3)
       ON CONFLICT (board_id, user_id)
       DO UPDATE SET role = CASE
         WHEN board_members.role = 'owner' THEN 'owner'
         ELSE EXCLUDED.role
       END
       RETURNING role`,
      [link.board_id, req.user!.id, link.role],
    );

    res.json({
      board_id: link.board_id,
      role: memberResult.rows[0].role,
    });
  } catch (err) {
    next(err);
  }
});
