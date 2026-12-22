import { Router } from 'express';
import { CreateWorkspaceSchema, UpdateWorkspaceSchema } from '@mirro/shared';
import { pool } from '../db/pool.js';
import { authenticate } from '../middleware/auth.js';
import { isValidUuid, parseBody } from '../utils/validation.js';

export const workspacesRouter = Router();

workspacesRouter.use(authenticate);

workspacesRouter.post('/', async (req, res, next) => {
  try {
    const body = parseBody(CreateWorkspaceSchema, req.body, res);
    if (!body) return;

    const result = await pool.query(
      `INSERT INTO workspaces (name, owner_id)
       VALUES ($1, $2)
       RETURNING id, name, owner_id, created_at`,
      [body.name.trim(), req.user!.id],
    );

    res.status(201).json({ workspace: result.rows[0] });
  } catch (err) {
    next(err);
  }
});

workspacesRouter.get('/', async (req, res, next) => {
  try {
    const result = await pool.query(
      `SELECT DISTINCT w.id, w.name, w.owner_id, w.created_at
       FROM workspaces w
       LEFT JOIN boards b ON b.workspace_id = w.id
       LEFT JOIN board_members bm ON bm.board_id = b.id
       WHERE w.owner_id = $1 OR bm.user_id = $1
       ORDER BY w.created_at DESC`,
      [req.user!.id],
    );

    res.json({ workspaces: result.rows });
  } catch (err) {
    next(err);
  }
});

workspacesRouter.get('/:workspace_id', async (req, res, next) => {
  try {
    const workspaceId = req.params.workspace_id;
    if (!isValidUuid(workspaceId)) {
      res.status(400).json({ error: 'Invalid workspace_id' });
      return;
    }

    const result = await pool.query(
      `SELECT w.id, w.name, w.owner_id, w.created_at
       FROM workspaces w
       WHERE w.id = $1`,
      [workspaceId],
    );

    if (result.rowCount === 0) {
      res.status(404).json({ error: 'Workspace not found' });
      return;
    }

    const workspace = result.rows[0];
    if (workspace.owner_id !== req.user!.id) {
      const memberCheck = await pool.query(
        `SELECT 1 FROM boards b
         JOIN board_members bm ON bm.board_id = b.id
         WHERE b.workspace_id = $1 AND bm.user_id = $2
         LIMIT 1`,
        [workspaceId, req.user!.id],
      );
      if (memberCheck.rowCount === 0) {
        res.status(403).json({ error: 'Forbidden' });
        return;
      }
    }

    res.json({ workspace });
  } catch (err) {
    next(err);
  }
});

workspacesRouter.patch('/:workspace_id', async (req, res, next) => {
  try {
    const workspaceId = req.params.workspace_id;
    if (!isValidUuid(workspaceId)) {
      res.status(400).json({ error: 'Invalid workspace_id' });
      return;
    }

    const body = parseBody(UpdateWorkspaceSchema, req.body, res);
    if (!body) return;

    const existing = await pool.query<{ owner_id: string }>(
      'SELECT owner_id FROM workspaces WHERE id = $1',
      [workspaceId],
    );
    if (existing.rowCount === 0) {
      res.status(404).json({ error: 'Workspace not found' });
      return;
    }
    if (existing.rows[0].owner_id !== req.user!.id) {
      res.status(403).json({ error: 'Forbidden: workspace owner only' });
      return;
    }

    const updated = await pool.query(
      `UPDATE workspaces SET name = $1 WHERE id = $2
       RETURNING id, name, owner_id, created_at`,
      [body.name.trim(), workspaceId],
    );

    res.json({ workspace: updated.rows[0] });
  } catch (err) {
    next(err);
  }
});

workspacesRouter.delete('/:workspace_id', async (req, res, next) => {
  try {
    const workspaceId = req.params.workspace_id;
    if (!isValidUuid(workspaceId)) {
      res.status(400).json({ error: 'Invalid workspace_id' });
      return;
    }

    const existing = await pool.query<{ owner_id: string }>(
      'SELECT owner_id FROM workspaces WHERE id = $1',
      [workspaceId],
    );
    if (existing.rowCount === 0) {
      res.status(404).json({ error: 'Workspace not found' });
      return;
    }
    if (existing.rows[0].owner_id !== req.user!.id) {
      res.status(403).json({ error: 'Forbidden: workspace owner only' });
      return;
    }

    await pool.query('DELETE FROM workspaces WHERE id = $1', [workspaceId]);
    res.status(204).send();
  } catch (err) {
    next(err);
  }
});
