import { Router } from 'express';
import { CreateVersionSchema } from '@mirro/shared';
import { docManager } from '../crdt/docManager.js';
import { pool } from '../db/pool.js';
import { authenticate, requireBoardRole } from '../middleware/auth.js';
import { parseBody } from '../utils/validation.js';

export const versionsRouter = Router();

versionsRouter.use(authenticate);

versionsRouter.get(
  '/:board_id/versions',
  requireBoardRole(['owner', 'editor', 'commenter', 'viewer']),
  async (req, res, next) => {
    try {
      const result = await pool.query<{
        id: string;
        version: number;
        label: string | null;
        created_at: Date;
      }>(
        `SELECT id, version, label, created_at
         FROM board_snapshots
         WHERE board_id = $1
         ORDER BY version DESC, id DESC`,
        [req.params.board_id],
      );

      res.json({
        versions: result.rows.map((r) => ({
          id: Number(r.id),
          version: r.version,
          label: r.label,
          created_at: r.created_at.toISOString(),
        })),
      });
    } catch (err) {
      next(err);
    }
  },
);

versionsRouter.post(
  '/:board_id/versions',
  requireBoardRole(['owner', 'editor']),
  async (req, res, next) => {
    try {
      const body = parseBody(CreateVersionSchema, req.body ?? {}, res);
      if (!body) return;

      const label = body.label ?? `Checkpoint by ${req.user!.name}`;
      const version = await docManager.saveSnapshot(
        req.params.board_id,
        label,
        false,
      );
      res.status(201).json({ version });
    } catch (err) {
      next(err);
    }
  },
);

versionsRouter.post(
  '/:board_id/versions/:version_id/restore',
  requireBoardRole(['owner', 'editor']),
  async (req, res, next) => {
    try {
      const versionParam = Number(req.params.version_id);
      if (!Number.isInteger(versionParam) || versionParam <= 0) {
        res.status(400).json({ error: 'Invalid version_id' });
        return;
      }

      const restored = await docManager.restoreVersion(
        req.params.board_id,
        versionParam,
      );
      if (!restored) {
        res.status(404).json({ error: 'Version snapshot not found' });
        return;
      }

      res.json({
        restored_version: restored.version,
        label: restored.label,
        objects_count: restored.objectsCount,
      });
    } catch (err) {
      next(err);
    }
  },
);
