import { Queue } from 'bullmq';
import { Response } from 'express';
import Redis from 'ioredis';
import {
  AI_APPLY_CHANNEL,
  AI_EVENTS_CHANNEL,
  AI_QUEUE_NAME,
  AI_SYSTEM_USER_EMAIL,
  AI_SYSTEM_USER_NAME,
  AiApplyMessage,
  AiApplyMessageSchema,
  AiJobResult,
  AiProgressEvent,
  BoardObjectTypeSchema,
  CreateAiJobInput,
} from '@mirro/shared';
import { config } from '../config.js';
import { docManager } from '../crdt/docManager.js';
import { pool } from '../db/pool.js';

class AiServerBridge {
  private queue: Queue | null = null;
  private bullConnection: Redis | null = null;
  private redisSub: Redis | null = null;
  private redisPub: Redis | null = null;
  private sseClients = new Map<string, Set<Response>>();
  private keepAliveTimer: NodeJS.Timeout | null = null;
  private started = false;

  async start(redisUrl = config.redisUrl): Promise<void> {
    if (this.started) return;

    this.bullConnection = new Redis(redisUrl, { maxRetriesPerRequest: null });
    this.queue = new Queue(AI_QUEUE_NAME, { connection: this.bullConnection });

    this.redisSub = new Redis(redisUrl, { maxRetriesPerRequest: null });
    this.redisPub = new Redis(redisUrl, { maxRetriesPerRequest: null });

    this.redisSub.on('message', (channel, raw) => {
      if (channel === AI_APPLY_CHANNEL) {
        void this.handleApplyMessage(raw);
      } else if (channel === AI_EVENTS_CHANNEL) {
        this.handleProgressMessage(raw);
      }
    });

    await this.redisSub.subscribe(AI_APPLY_CHANNEL, AI_EVENTS_CHANNEL);

    this.keepAliveTimer = setInterval(() => {
      for (const clients of this.sseClients.values()) {
        for (const res of clients) {
          res.write(': keepalive\n\n');
        }
      }
    }, 15_000);

    this.started = true;
  }

  private async getOrCreateAiSystemUserId(): Promise<string> {
    const existing = await pool.query<{ id: string }>(
      'SELECT id FROM users WHERE email = $1',
      [AI_SYSTEM_USER_EMAIL],
    );
    if (existing.rowCount && existing.rowCount > 0) {
      return existing.rows[0].id;
    }
    const inserted = await pool.query<{ id: string }>(
      `INSERT INTO users (email, name, password_hash)
       VALUES ($1, $2, 'system-account-locked')
       ON CONFLICT (email) DO UPDATE SET name = EXCLUDED.name
       RETURNING id`,
      [AI_SYSTEM_USER_EMAIL, AI_SYSTEM_USER_NAME],
    );
    return inserted.rows[0].id;
  }

  private async handleApplyMessage(raw: string): Promise<void> {
    let rawJson: unknown;
    try {
      rawJson = JSON.parse(raw);
    } catch {
      return;
    }

    const parsedMsg = AiApplyMessageSchema.safeParse(rawJson);
    if (!parsedMsg.success) {
      const maybeId =
        typeof rawJson === 'object' &&
        rawJson !== null &&
        'jobId' in rawJson &&
        typeof (rawJson as { jobId?: unknown }).jobId === 'string'
          ? (rawJson as { jobId: string }).jobId
          : null;
      const maybeBoardId =
        typeof rawJson === 'object' &&
        rawJson !== null &&
        'boardId' in rawJson &&
        typeof (rawJson as { boardId?: unknown }).boardId === 'string'
          ? (rawJson as { boardId: string }).boardId
          : null;
      console.error('[aiBridge] rejected malformed AI apply payload:', parsedMsg.error.flatten());
      if (maybeId) {
        await pool.query(
          `UPDATE ai_jobs SET status = 'failed', progress = 100, error = $1, updated_at = NOW() WHERE id = $2`,
          ['Malformed AI operation payload', maybeId],
        );
        if (maybeBoardId) {
          await this.publishEvent({
            boardId: maybeBoardId,
            jobId: maybeId,
            type: 'diagram',
            status: 'failed',
            progress: 100,
            error: 'Malformed AI operation payload',
          });
        }
      }
      return;
    }

    const msg: AiApplyMessage = parsedMsg.data;

    try {
      // Validate every created object has valid board object type and finite coordinates before mutating Y.Doc
      for (const op of msg.operations) {
        if (op.op === 'create') {
          const typeCheck = BoardObjectTypeSchema.safeParse(op.object.type);
          if (
            !typeCheck.success ||
            typeof op.object.x !== 'number' ||
            !Number.isFinite(op.object.x) ||
            typeof op.object.y !== 'number' ||
            !Number.isFinite(op.object.y)
          ) {
            throw new Error(`Malformed AI create object for id ${op.id}`);
          }
        }
      }

      const undoOps = await docManager.applyAiOperations(
        msg.boardId,
        msg.operations,
      );

      let commentsCreated = 0;
      if (msg.comments && msg.comments.length > 0) {
        const aiUserId = await this.getOrCreateAiSystemUserId();
        for (const c of msg.comments) {
          await pool.query(
            `INSERT INTO comments (board_id, object_id, author_id, body, mentions)
             VALUES ($1, $2, $3, $4, '[]'::jsonb)`,
            [msg.boardId, c.object_id ?? null, aiUserId, c.body],
          );
          commentsCreated += 1;
        }
      }

      const result: AiJobResult = {
        provider: msg.provider,
        fallback_reason: msg.fallback_reason ?? null,
        summary: msg.summary,
        commentsCreated,
        clustersCount: msg.clustersCount,
        nodesCreated: msg.nodesCreated,
        undoOps,
        operations: msg.operations,
        undone: false,
      };

      await pool.query(
        `UPDATE ai_jobs
         SET status = 'completed', progress = 100, result = $1::jsonb, updated_at = NOW()
         WHERE id = $2`,
        [JSON.stringify(result), msg.jobId],
      );

      const completedEvent: AiProgressEvent = {
        boardId: msg.boardId,
        jobId: msg.jobId,
        type: msg.type,
        status: 'completed',
        progress: 100,
        provider: msg.provider,
        fallback_reason: msg.fallback_reason ?? null,
        result,
        commentsAdded: commentsCreated > 0,
      };
      await this.publishEvent(completedEvent);
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'Failed to apply AI operations';
      console.error('[aiBridge] apply failed:', err);
      await pool.query(
        `UPDATE ai_jobs
         SET status = 'failed', progress = 100, error = $1, updated_at = NOW()
         WHERE id = $2`,
        [message, msg.jobId],
      );
      await this.publishEvent({
        boardId: msg.boardId,
        jobId: msg.jobId,
        type: msg.type,
        status: 'failed',
        progress: 100,
        error: message,
      });
    }
  }

  private handleProgressMessage(raw: string): void {
    let event: AiProgressEvent;
    try {
      event = JSON.parse(raw) as AiProgressEvent;
    } catch {
      return;
    }
    const clients = this.sseClients.get(event.boardId);
    if (!clients || clients.size === 0) return;

    const frame = `event: ai_progress\ndata: ${JSON.stringify(event)}\n\n`;
    for (const res of clients) {
      res.write(frame);
    }
  }

  async publishEvent(event: AiProgressEvent): Promise<void> {
    if (!this.redisPub) return;
    await this.redisPub.publish(AI_EVENTS_CHANNEL, JSON.stringify(event));
  }

  async enqueueJob(
    boardId: string,
    userId: string,
    input: CreateAiJobInput,
  ): Promise<{ job_id: string; status: 'queued' }> {
    if (!this.started || !this.queue) {
      await this.start(config.redisUrl);
    }

    const objects = await docManager.getObjects(boardId);

    const insertRes = await pool.query<{ id: string }>(
      `INSERT INTO ai_jobs (board_id, user_id, type, status, progress, payload)
       VALUES ($1, $2, $3, 'queued', 0, $4::jsonb)
       RETURNING id`,
      [boardId, userId, input.type, JSON.stringify(input)],
    );
    const jobId = insertRes.rows[0].id;

    await this.queue!.add(
      input.type,
      {
        jobId,
        boardId,
        userId,
        type: input.type,
        prompt: input.prompt,
        selectedIds: input.selectedIds,
        originX: input.originX,
        originY: input.originY,
        objects,
      },
      {
        jobId,
        removeOnComplete: 100,
        removeOnFail: 100,
      },
    );

    await this.publishEvent({
      boardId,
      jobId,
      type: input.type,
      status: 'queued',
      progress: 0,
    });

    return { job_id: jobId, status: 'queued' };
  }

  addSseClient(boardId: string, res: Response): void {
    let set = this.sseClients.get(boardId);
    if (!set) {
      set = new Set();
      this.sseClients.set(boardId, set);
    }
    set.add(res);
  }

  removeSseClient(boardId: string, res: Response): void {
    const set = this.sseClients.get(boardId);
    if (!set) return;
    set.delete(res);
    if (set.size === 0) {
      this.sseClients.delete(boardId);
    }
  }

  async close(): Promise<void> {
    if (this.keepAliveTimer) {
      clearInterval(this.keepAliveTimer);
      this.keepAliveTimer = null;
    }
    for (const clients of this.sseClients.values()) {
      for (const res of clients) {
        res.end();
      }
    }
    this.sseClients.clear();
    await Promise.allSettled([
      this.queue?.close(),
      this.redisSub?.quit(),
      this.redisPub?.quit(),
      this.bullConnection?.quit(),
    ]);
    this.queue = null;
    this.redisSub = null;
    this.redisPub = null;
    this.bullConnection = null;
    this.started = false;
  }
}

export const aiBridge = new AiServerBridge();
