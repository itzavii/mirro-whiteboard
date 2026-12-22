import { Router } from 'express';
import {
  AiJobRecord,
  AiJobResult,
  CreateAiJobSchema,
} from '@mirro/shared';
import { aiBridge } from '../ai/aiBridge';
import { docManager } from '../crdt/docManager';
import { pool } from '../db/pool';
import {
  authenticate,
  authenticateSse,
  requireBoardRole,
} from '../middleware/auth';
import { isValidUuid, parseBody } from '../utils/validation';

export const aiRouter = Router();

aiRouter.get(
  '/:board_id/ai/stream',
  authenticateSse,
  requireBoardRole(['owner', 'editor', 'commenter', 'viewer']),
  (req, res) => {
    const boardId = req.params.board_id;
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders();
    res.write(': connected\n\n');

    aiBridge.addSseClient(boardId, res);
    req.on('close', () => {
      aiBridge.removeSseClient(boardId, res);
    });
  },
);

aiRouter.use(authenticate);

aiRouter.post(
  '/:board_id/ai/jobs',
  requireBoardRole(['owner', 'editor']),
  async (req, res, next) => {
    try {
      const body = parseBody(CreateAiJobSchema, req.body, res);
      if (!body) return;

      const queued = await aiBridge.enqueueJob(
        req.params.board_id,
        req.user!.id,
        body,
      );
      res.status(202).json(queued);
    } catch (err) {
      next(err);
    }
  },
);

aiRouter.get(
  '/:board_id/ai/jobs',
  requireBoardRole(['owner', 'editor', 'commenter', 'viewer']),
  async (req, res, next) => {
    try {
      const result = await pool.query<AiJobRecord>(
        `SELECT id, board_id, user_id, type, status, progress, payload, result, error, created_at, updated_at
         FROM ai_jobs
         WHERE board_id = $1
         ORDER BY created_at DESC
         LIMIT 30`,
        [req.params.board_id],
      );
      res.json({ jobs: result.rows });
    } catch (err) {
      next(err);
    }
  },
);

aiRouter.get(
  '/:board_id/ai/jobs/:job_id',
  requireBoardRole(['owner', 'editor', 'commenter', 'viewer']),
  async (req, res, next) => {
    try {
      const jobId = req.params.job_id;
      if (!isValidUuid(jobId)) {
        res.status(400).json({ error: 'Invalid job_id' });
        return;
      }
      const result = await pool.query<AiJobRecord>(
        `SELECT id, board_id, user_id, type, status, progress, payload, result, error, created_at, updated_at
         FROM ai_jobs
         WHERE id = $1 AND board_id = $2`,
        [jobId, req.params.board_id],
      );
      if (result.rowCount === 0) {
        res.status(404).json({ error: 'AI job not found' });
        return;
      }
      res.json({ job: result.rows[0] });
    } catch (err) {
      next(err);
    }
  },
);

aiRouter.post(
  '/:board_id/ai/jobs/:job_id/undo',
  requireBoardRole(['owner', 'editor']),
  async (req, res, next) => {
    try {
      const jobId = req.params.job_id;
      const boardId = req.params.board_id;
      if (!isValidUuid(jobId)) {
        res.status(400).json({ error: 'Invalid job_id' });
        return;
      }

      const rowRes = await pool.query<AiJobRecord>(
        `SELECT id, board_id, type, status, result
         FROM ai_jobs
         WHERE id = $1 AND board_id = $2`,
        [jobId, boardId],
      );
      if (rowRes.rowCount === 0) {
        res.status(404).json({ error: 'AI job not found' });
        return;
      }

      const job = rowRes.rows[0];
      const result = job.result as AiJobResult | null;
      if (!result || !result.undoOps) {
        res.status(400).json({ error: 'AI job has no undoable canvas operations' });
        return;
      }
      if (result.undone) {
        res.json({ job_id: jobId, undone: true });
        return;
      }

      await docManager.undoAiOperations(boardId, result.undoOps);

      const updatedResult: AiJobResult = { ...result, undone: true };
      await pool.query(
        `UPDATE ai_jobs
         SET result = $1::jsonb, updated_at = NOW()
         WHERE id = $2`,
        [JSON.stringify(updatedResult), jobId],
      );

      await aiBridge.publishEvent({
        boardId,
        jobId,
        type: job.type,
        status: 'completed',
        progress: 100,
        result: updatedResult,
      });

      res.json({ job_id: jobId, undone: true });
    } catch (err) {
      next(err);
    }
  },
);

aiRouter.post(
  '/:board_id/ai/jobs/:job_id/redo',
  requireBoardRole(['owner', 'editor']),
  async (req, res, next) => {
    try {
      const jobId = req.params.job_id;
      const boardId = req.params.board_id;
      if (!isValidUuid(jobId)) {
        res.status(400).json({ error: 'Invalid job_id' });
        return;
      }

      const rowRes = await pool.query<AiJobRecord>(
        `SELECT id, board_id, type, status, result
         FROM ai_jobs
         WHERE id = $1 AND board_id = $2`,
        [jobId, boardId],
      );
      if (rowRes.rowCount === 0) {
        res.status(404).json({ error: 'AI job not found' });
        return;
      }

      const job = rowRes.rows[0];
      const result = job.result as AiJobResult | null;
      if (!result || !result.operations) {
        res.status(400).json({ error: 'AI job has no redoable operations' });
        return;
      }
      if (!result.undone) {
        res.json({ job_id: jobId, undone: false });
        return;
      }

      const nextUndoOps = await docManager.applyAiOperations(
        boardId,
        result.operations,
      );

      const updatedResult: AiJobResult = {
        ...result,
        undoOps: nextUndoOps,
        undone: false,
      };
      await pool.query(
        `UPDATE ai_jobs
         SET result = $1::jsonb, updated_at = NOW()
         WHERE id = $2`,
        [JSON.stringify(updatedResult), jobId],
      );

      await aiBridge.publishEvent({
        boardId,
        jobId,
        type: job.type,
        status: 'completed',
        progress: 100,
        result: updatedResult,
      });

      res.json({ job_id: jobId, undone: false });
    } catch (err) {
      next(err);
    }
  },
);
