import { randomUUID } from 'crypto';
import Redis from 'ioredis';

export const BOARD_CHANNEL_PATTERN = 'mirro:board:*';

export function syncChannelFor(boardId: string): string {
  return `mirro:board:${boardId}:sync`;
}

export function awarenessChannelFor(boardId: string): string {
  return `mirro:board:${boardId}:awareness`;
}

interface RedisEnvelope {
  instanceId: string;
  data: string;
}

export interface RedisPubSubHandlers {
  onSync: (boardId: string, update: Uint8Array) => void;
  onAwareness: (boardId: string, update: Uint8Array) => void;
}

export class RedisRealtimeBus {
  readonly instanceId: string;
  private pub: Redis;
  private sub: Redis;
  private connected = false;
  private closed = false;

  constructor(
    redisUrl: string,
    private handlers: RedisPubSubHandlers,
    instanceId = randomUUID(),
  ) {
    this.instanceId = instanceId;
    this.pub = new Redis(redisUrl, {
      maxRetriesPerRequest: 3,
      enableReadyCheck: true,
    });
    this.sub = new Redis(redisUrl, {
      maxRetriesPerRequest: 3,
      enableReadyCheck: true,
    });

    this.pub.on('error', (err) => {
      if (!this.closed) {
        console.error('[redis-pub] error:', err.message);
      }
    });
    this.sub.on('error', (err) => {
      if (!this.closed) {
        console.error('[redis-sub] error:', err.message);
      }
    });
  }

  async start(): Promise<void> {
    this.sub.on('pmessage', (_pattern, channel, rawMessage) => {
      const match = /^mirro:board:([^:]+):(sync|awareness)$/.exec(channel);
      if (!match) return;

      const [, boardId, kind] = match;
      let parsed: RedisEnvelope;
      try {
        parsed = JSON.parse(rawMessage) as RedisEnvelope;
      } catch {
        return;
      }

      if (!parsed || parsed.instanceId === this.instanceId || !parsed.data) {
        return;
      }

      const bytes = new Uint8Array(Buffer.from(parsed.data, 'base64'));
      if (kind === 'sync') {
        this.handlers.onSync(boardId, bytes);
      } else if (kind === 'awareness') {
        this.handlers.onAwareness(boardId, bytes);
      }
    });

    await this.sub.psubscribe(BOARD_CHANNEL_PATTERN);
    this.connected = true;
  }

  async publishSync(boardId: string, update: Uint8Array): Promise<void> {
    if (!this.connected || this.closed) return;
    const payload: RedisEnvelope = {
      instanceId: this.instanceId,
      data: Buffer.from(update).toString('base64'),
    };
    await this.pub.publish(syncChannelFor(boardId), JSON.stringify(payload));
  }

  async publishAwareness(boardId: string, update: Uint8Array): Promise<void> {
    if (!this.connected || this.closed) return;
    const payload: RedisEnvelope = {
      instanceId: this.instanceId,
      data: Buffer.from(update).toString('base64'),
    };
    await this.pub.publish(awarenessChannelFor(boardId), JSON.stringify(payload));
  }

  async close(): Promise<void> {
    this.closed = true;
    await Promise.allSettled([this.pub.quit(), this.sub.quit()]);
  }
}
