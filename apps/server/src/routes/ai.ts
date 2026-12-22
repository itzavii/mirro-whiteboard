import { Router } from 'express';
import {
  AiJobRecord,
  AiJobResult,
  AiUndoResponse,
  CreateAiJobSchema,
} from '@mirro/shared';
import { aiBridge } from '../ai/aiBridge.js';
import { docManager } from '../crdt/docManager.js';
import { pool } from '../db/pool.js';
import {
  authenticate,
  authenticateSse,
  requireBoardRole,
} from '../middleware/auth.js';
import { createRateLimiter } from '../middleware/rateLimit.js';
import { isValidUuid, parseBody } from '../utils/validation.js';

export const aiStreamRouter = Router();
export const aiRouter = Router();

const aiJobRateLimiter = createRateLimiter({
  windowMs: 60_000,
  max: Number(process.env.AI_RATE_LIMIT_MAX ?? 60) || 60,
  keyGenerator: (req) => `ai:${req.user?.id ?? req.ip ?? 'unknown'}`,
  message: 'Too many AI job requests, please wait a moment.',
});

function formatJobResponse(row: AiJobRecord) {
  const result = row.result as AiJobResult | null;
  return {
    ...row,
    provider: result?.provider ?? null,
    fallback_reason: result?.fallback_reason ?? null,
  };
}

aiStreamRouter.get(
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
  aiJobRateLimiter,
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
      res.json({ jobs: result.rows.map(formatJobResponse) });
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
      res.json({ job: formatJobResponse(result.rows[0]) });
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
        const idempotentPayload: AiUndoResponse = {
          job_id: jobId,
          undone: true,
          revertedIds: result.lastUndoResult?.revertedIds ?? [],
          conflicts: result.lastUndoResult?.conflicts ?? [],
          alreadyUndone: true,
        };
        res.json(idempotentPayload);
        return;
      }

      const { revertedIds, conflicts } = await docManager.undoAiOperations(
        boardId,
        result.undoOps,
      );

      const updatedResult: AiJobResult = {
        ...result,
        undone: true,
        lastUndoResult: { revertedIds, conflicts },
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
        provider: updatedResult.provider,
        fallback_reason: updatedResult.fallback_reason ?? null,
        result: updatedResult,
      });

      const responsePayload: AiUndoResponse = {
        job_id: jobId,
        undone: true,
        revertedIds,
        conflicts,
        alreadyUndone: false,
      };
      res.json(responsePayload);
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
