import { Job, Worker } from 'bullmq';
import Redis from 'ioredis';
import { Pool } from 'pg';
import {
  AI_APPLY_CHANNEL,
  AI_EVENTS_CHANNEL,
  AI_QUEUE_NAME,
  AiApplyMessage,
  AiCommentOperation,
  AiJobType,
  AiObjectOperation,
  AiProgressEvent,
  AiProvider,
  AiSummaryResult,
  BoardObject,
} from '@mirro/shared';
import {
  generateClusterOps,
  generateCritiqueComments,
  generateDiagramOps,
  generateSummaryOps,
} from './aiProvider.js';
import { workerConfig } from './config.js';

export interface AiQueueJobPayload {
  jobId: string;
  boardId: string;
  userId: string;
  type: AiJobType;
  prompt?: string;
  selectedIds?: string[];
  originX?: number;
  originY?: number;
  objects: BoardObject[];
}

export async function startAiWorker(
  redisUrl = workerConfig.redisUrl,
  databaseUrl = workerConfig.databaseUrl,
) {
  const pool = new Pool({ connectionString: databaseUrl });
  const redisPub = new Redis(redisUrl, { maxRetriesPerRequest: null });
  const bullConnection = new Redis(redisUrl, { maxRetriesPerRequest: null });

  const publishEvent = async (event: AiProgressEvent) => {
    await redisPub.publish(AI_EVENTS_CHANNEL, JSON.stringify(event));
  };

  const updateJobProgress = async (
    jobId: string,
    boardId: string,
    type: AiJobType,
    status: 'running' | 'failed',
    progress: number,
    error: string | null = null,
  ) => {
    await pool.query(
      `UPDATE ai_jobs
       SET status = $1, progress = $2, error = $3, updated_at = NOW()
       WHERE id = $4`,
      [status, progress, error, jobId],
    );
    await publishEvent({
      boardId,
      jobId,
      type,
      status,
      progress,
      error,
    });
  };

  const worker = new Worker<AiQueueJobPayload>(
    AI_QUEUE_NAME,
    async (job: Job<AiQueueJobPayload>) => {
      const {
        jobId,
        boardId,
        userId,
        type,
        prompt,
        selectedIds,
        originX,
        originY,
        objects,
      } = job.data;

      try {
        await updateJobProgress(jobId, boardId, type, 'running', 10);
        await job.updateProgress(10);

        await updateJobProgress(jobId, boardId, type, 'running', 40);
        await job.updateProgress(40);

        let provider: AiProvider = 'fallback';
        let fallbackReason: string | null = null;
        let operations: AiObjectOperation[] = [];
        let comments: AiCommentOperation[] = [];
        let summary: AiSummaryResult | undefined;
        let clustersCount: number | undefined;
        let nodesCreated: number | undefined;

        if (type === 'cluster') {
          const out = await generateClusterOps(objects, selectedIds);
          provider = out.provider;
          fallbackReason = out.fallbackReason;
          operations = out.operations;
          clustersCount = out.clustersCount;
        } else if (type === 'diagram') {
          const out = await generateDiagramOps(
            objects,
            prompt ?? 'System Architecture',
            originX,
            originY,
          );
          provider = out.provider;
          fallbackReason = out.fallbackReason;
          operations = out.operations;
          nodesCreated = out.nodesCreated;
        } else if (type === 'summary') {
          const out = await generateSummaryOps(objects, originX, originY);
          provider = out.provider;
          fallbackReason = out.fallbackReason;
          operations = out.operations;
          summary = out.summary;
        } else if (type === 'critique') {
          const out = await generateCritiqueComments(objects);
          provider = out.provider;
          fallbackReason = out.fallbackReason;
          comments = out.comments;
        }

        await updateJobProgress(jobId, boardId, type, 'running', 80);
        await job.updateProgress(80);

        const applyPayload: AiApplyMessage = {
          jobId,
          boardId,
          userId,
          type,
          provider,
          fallback_reason: fallbackReason,
          operations,
          comments,
          summary,
          clustersCount,
          nodesCreated,
        };

        await redisPub.publish(AI_APPLY_CHANNEL, JSON.stringify(applyPayload));
        await job.updateProgress(100);
        return { provider, operationsCount: operations.length, commentsCount: comments.length };
      } catch (err) {
        const message = err instanceof Error ? err.message : 'AI worker failed';
        await updateJobProgress(jobId, boardId, type, 'failed', 100, message);
        throw err;
      }
    },
    {
      connection: bullConnection,
      concurrency: 4,
    },
  );

  worker.on('failed', (job, err) => {
    console.error(`[worker] job ${job?.id} failed:`, err.message);
  });

  await worker.waitUntilReady();

  return {
    worker,
    close: async () => {
      await worker.close();
      await Promise.allSettled([
        redisPub.quit(),
        bullConnection.quit(),
        pool.end(),
      ]);
    },
  };
}
