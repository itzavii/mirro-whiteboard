import http from 'http';
import { Duplex } from 'stream';
import { BoardRole } from '@mirro/shared';
import * as decoding from 'lib0/decoding';
import * as encoding from 'lib0/encoding';
import { WebSocket, WebSocketServer } from 'ws';
import * as awarenessProtocol from 'y-protocols/awareness';
import * as syncProtocol from 'y-protocols/sync';
import * as Y from 'yjs';
import { config } from '../config.js';
import {
  BoardUpdateEvent,
  docManager,
  REDIS_SYNC_ORIGIN,
} from '../crdt/docManager.js';
import { pool } from '../db/pool.js';
import { AuthenticatedUser } from '../middleware/auth.js';
import { verifyAuthToken } from '../utils/jwt.js';
import { isValidUuid } from '../utils/validation.js';
import { RedisRealtimeBus } from './redisPubSub.js';

const MESSAGE_SYNC = 0;
const MESSAGE_AWARENESS = 1;
const REDIS_AWARENESS_ORIGIN = 'redis-awareness';

interface WsOrigin {
  ws: WebSocket;
  userId: string;
}

interface AuthedSocket extends WebSocket {
  controlledIds: Set<number>;
  boardId: string;
  user: AuthenticatedUser;
  role: BoardRole;
  isAlive: boolean;
}

interface BoardRoom {
  boardId: string;
  doc: Y.Doc;
  awareness: awarenessProtocol.Awareness;
  clients: Set<AuthedSocket>;
  destroyAwarenessListener: () => void;
}

function rejectUpgrade(
  socket: Duplex,
  statusCode: number,
  statusText: string,
  body = statusText,
): void {
  if (!socket.destroyed) {
    socket.write(
      `HTTP/1.1 ${statusCode} ${statusText}\r\n` +
        `Connection: close\r\n` +
        `Content-Type: text/plain\r\n` +
        `Content-Length: ${Buffer.byteLength(body)}\r\n\r\n` +
        body,
    );
    socket.destroy();
  }
}

function extractToken(req: http.IncomingMessage, url: URL): string | null {
  const queryToken = url.searchParams.get('token');
  if (queryToken && queryToken.trim()) {
    return queryToken.trim();
  }
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    return authHeader.slice('Bearer '.length).trim() || null;
  }
  return null;
}

function canMutateBoard(role: BoardRole): boolean {
  return role === 'owner' || role === 'editor';
}

export interface RealtimeServerHandle {
  instanceId: string;
  wss: WebSocketServer;
  redisBus: RedisRealtimeBus;
  rooms: Map<string, BoardRoom>;
  rejectedMutations: number;
  close: () => Promise<void>;
}

export async function setupRealtimeServer(
  httpServer: http.Server,
  redisUrl = config.redisUrl,
): Promise<RealtimeServerHandle> {
  const wss = new WebSocketServer({ noServer: true });
  const rooms = new Map<string, BoardRoom>();
  const roomInitPromises = new Map<string, Promise<BoardRoom>>();

  const handle: RealtimeServerHandle = {
    instanceId: '',
    wss,
    redisBus: null as unknown as RedisRealtimeBus,
    rooms,
    rejectedMutations: 0,
    close: async () => {},
  };

  const broadcastToRoom = (
    boardId: string,
    payload: Uint8Array,
    excludeWs?: WebSocket,
  ) => {
    const room = rooms.get(boardId);
    if (!room) return;
    for (const client of room.clients) {
      if (client !== excludeWs && client.readyState === WebSocket.OPEN) {
        client.send(payload);
      }
    }
  };

  const redisBus = new RedisRealtimeBus(redisUrl, {
    onSync: (boardId, update) => {
      // Only apply if board doc is active in this instance;
      // otherwise Postgres already has the canonical update from the originating instance.
      docManager.applyRemoteUpdate(boardId, update, REDIS_SYNC_ORIGIN);
    },
    onAwareness: (boardId, update) => {
      const room = rooms.get(boardId);
      if (!room) return;
      awarenessProtocol.applyAwarenessUpdate(
        room.awareness,
        update,
        REDIS_AWARENESS_ORIGIN,
      );
    },
  });

  handle.redisBus = redisBus;
  handle.instanceId = redisBus.instanceId;
  await redisBus.start();

  const onBoardUpdate = (event: BoardUpdateEvent) => {
    const { boardId, update, origin } = event;
    const originWs =
      typeof origin === 'object' && origin !== null && 'ws' in origin
        ? (origin as WsOrigin).ws
        : undefined;

    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, MESSAGE_SYNC);
    syncProtocol.writeUpdate(encoder, update);
    broadcastToRoom(boardId, encoding.toUint8Array(encoder), originWs);

    if (origin !== REDIS_SYNC_ORIGIN) {
      void redisBus.publishSync(boardId, update).catch((err) => {
        console.error('[realtime] failed to publish sync to Redis:', err);
      });
    }
  };

  docManager.on('board:update', onBoardUpdate);

  async function getOrCreateRoom(boardId: string): Promise<BoardRoom> {
    const existing = rooms.get(boardId);
    if (existing) return existing;

    const inflight = roomInitPromises.get(boardId);
    if (inflight) return inflight;

    const promise = (async () => {
      const doc = await docManager.getOrLoadDoc(boardId);
      const awareness = new awarenessProtocol.Awareness(doc);
      // Clear auto-generated local server clientId so only real clients populate awareness.
      awareness.setLocalState(null);

      const room: BoardRoom = {
        boardId,
        doc,
        awareness,
        clients: new Set<AuthedSocket>(),
        destroyAwarenessListener: () => {},
      };

      const awarenessChangeHandler = (
        {
          added,
          updated,
          removed,
        }: { added: number[]; updated: number[]; removed: number[] },
        origin: unknown,
      ) => {
        const changedClients = added.concat(updated, removed);
        if (changedClients.length === 0) return;

        let excludeWs: WebSocket | undefined;
        if (
          typeof origin === 'object' &&
          origin !== null &&
          'controlledIds' in origin
        ) {
          const sock = origin as AuthedSocket;
          excludeWs = sock;
          for (const id of added) sock.controlledIds.add(id);
          for (const id of removed) sock.controlledIds.delete(id);
        }

        const encodedUpdate = awarenessProtocol.encodeAwarenessUpdate(
          awareness,
          changedClients,
        );
        const encoder = encoding.createEncoder();
        encoding.writeVarUint(encoder, MESSAGE_AWARENESS);
        encoding.writeVarUint8Array(encoder, encodedUpdate);
        broadcastToRoom(boardId, encoding.toUint8Array(encoder), excludeWs);

        if (origin !== REDIS_AWARENESS_ORIGIN) {
          void redisBus.publishAwareness(boardId, encodedUpdate).catch((err) => {
            console.error(
              '[realtime] failed to publish awareness to Redis:',
              err,
            );
          });
        }
      };

      awareness.on('update', awarenessChangeHandler);
      room.destroyAwarenessListener = () => {
        awareness.off('update', awarenessChangeHandler);
        awareness.destroy();
      };

      rooms.set(boardId, room);
      return room;
    })();

    roomInitPromises.set(boardId, promise);
    try {
      return await promise;
    } finally {
      roomInitPromises.delete(boardId);
    }
  }

  function handleMessage(
    ws: AuthedSocket,
    room: BoardRoom,
    rawData: Buffer | ArrayBuffer | Buffer[],
  ): void {
    const bytes = Array.isArray(rawData)
      ? new Uint8Array(Buffer.concat(rawData))
      : rawData instanceof ArrayBuffer
        ? new Uint8Array(rawData)
        : new Uint8Array(rawData);

    const decoder = decoding.createDecoder(bytes);
    const encoder = encoding.createEncoder();
    const messageType = decoding.readVarUint(decoder);

    if (messageType === MESSAGE_SYNC) {
      const syncSubType = decoding.peekVarUint(decoder);
      if (
        (syncSubType === syncProtocol.messageYjsSyncStep2 ||
          syncSubType === syncProtocol.messageYjsUpdate) &&
        !canMutateBoard(ws.role)
      ) {
        handle.rejectedMutations += 1;
        return;
      }

      encoding.writeVarUint(encoder, MESSAGE_SYNC);
      const wsOrigin: WsOrigin = { ws, userId: ws.user.id };
      syncProtocol.readSyncMessage(decoder, encoder, room.doc, wsOrigin);

      if (encoding.length(encoder) > 1 && ws.readyState === WebSocket.OPEN) {
        ws.send(encoding.toUint8Array(encoder));
      }
    } else if (messageType === MESSAGE_AWARENESS) {
      const update = decoding.readVarUint8Array(decoder);
      awarenessProtocol.applyAwarenessUpdate(room.awareness, update, ws);
    }
  }

  const upgradeHandler = async (
    req: http.IncomingMessage,
    socket: Duplex,
    head: Buffer,
  ) => {
    const host = req.headers.host ?? 'localhost';
    let url: URL;
    try {
      url = new URL(req.url ?? '/', `http://${host}`);
    } catch {
      rejectUpgrade(socket, 400, 'Bad Request');
      return;
    }

    const match = /^\/ws\/([^/]+)\/?$/.exec(url.pathname);
    if (!match) {
      rejectUpgrade(socket, 404, 'Not Found');
      return;
    }

    const boardId = decodeURIComponent(match[1]);
    const token = extractToken(req, url);
    if (!token) {
      rejectUpgrade(socket, 401, 'Unauthorized', 'Missing token');
      return;
    }

    let user: AuthenticatedUser;
    try {
      const claims = verifyAuthToken(token);
      const userRes = await pool.query<AuthenticatedUser>(
        'SELECT id, email, name FROM users WHERE id = $1',
        [claims.sub],
      );
      if (userRes.rowCount === 0) {
        rejectUpgrade(socket, 401, 'Unauthorized', 'User not found');
        return;
      }
      user = userRes.rows[0];
    } catch {
      rejectUpgrade(socket, 401, 'Unauthorized', 'Invalid or expired token');
      return;
    }

    if (!isValidUuid(boardId)) {
      rejectUpgrade(socket, 400, 'Bad Request', 'Invalid board_id');
      return;
    }

    let role: BoardRole;
    try {
      const memberRes = await pool.query<{ role: BoardRole }>(
        'SELECT role FROM board_members WHERE board_id = $1 AND user_id = $2',
        [boardId, user.id],
      );
      if (memberRes.rowCount === 0) {
        const boardRes = await pool.query(
          'SELECT 1 FROM boards WHERE id = $1',
          [boardId],
        );
        if (boardRes.rowCount === 0) {
          rejectUpgrade(socket, 404, 'Not Found', 'Board not found');
        } else {
          rejectUpgrade(socket, 403, 'Forbidden', 'Not a member of this board');
        }
        return;
      }
      role = memberRes.rows[0].role;
    } catch (err) {
      console.error('[ws] upgrade auth check failed:', err);
      rejectUpgrade(socket, 500, 'Internal Server Error');
      return;
    }

    wss.handleUpgrade(req, socket, head, (rawWs) => {
      const ws = rawWs as AuthedSocket;
      ws.controlledIds = new Set<number>();
      ws.boardId = boardId;
      ws.user = user;
      ws.role = role;
      ws.isAlive = true;

      ws.on('pong', () => {
        ws.isAlive = true;
      });

      // Buffer messages arriving while room hydration finishes
      let resolvedRoom: BoardRoom | null = null;
      const pendingMessages: Array<Buffer | ArrayBuffer | Buffer[]> = [];

      ws.on('message', (data) => {
        if (!resolvedRoom) {
          pendingMessages.push(data as Buffer | ArrayBuffer | Buffer[]);
          return;
        }
        try {
          handleMessage(
            ws,
            resolvedRoom,
            data as Buffer | ArrayBuffer | Buffer[],
          );
        } catch (err) {
          console.error('[ws] message handling error:', err);
        }
      });

      void getOrCreateRoom(boardId)
        .then((room) => {
          if (ws.readyState === WebSocket.CLOSED || ws.readyState === WebSocket.CLOSING) {
            return;
          }

          resolvedRoom = room;
          room.clients.add(ws);

          // Send initial SyncStep1
          const syncEncoder = encoding.createEncoder();
          encoding.writeVarUint(syncEncoder, MESSAGE_SYNC);
          syncProtocol.writeSyncStep1(syncEncoder, room.doc);
          ws.send(encoding.toUint8Array(syncEncoder));

          // Send existing awareness states if any
          const awarenessStates = room.awareness.getStates();
          if (awarenessStates.size > 0) {
            const awarenessEncoder = encoding.createEncoder();
            encoding.writeVarUint(awarenessEncoder, MESSAGE_AWARENESS);
            encoding.writeVarUint8Array(
              awarenessEncoder,
              awarenessProtocol.encodeAwarenessUpdate(
                room.awareness,
                Array.from(awarenessStates.keys()),
              ),
            );
            ws.send(encoding.toUint8Array(awarenessEncoder));
          }

          for (const queued of pendingMessages) {
            handleMessage(ws, room, queued);
          }
          pendingMessages.length = 0;
        })
        .catch((err) => {
          console.error('[ws] room setup failed:', err);
          ws.close(1011, 'Room initialization failed');
        });

      ws.on('close', () => {
        const room = rooms.get(boardId);
        if (!room) return;

        room.clients.delete(ws);
        if (ws.controlledIds.size > 0) {
          awarenessProtocol.removeAwarenessStates(
            room.awareness,
            Array.from(ws.controlledIds),
            'ws-disconnect',
          );
        }
        if (room.clients.size === 0) {
          room.destroyAwarenessListener();
          rooms.delete(boardId);
        }
      });
    });
  };

  httpServer.on('upgrade', upgradeHandler);

  const heartbeatInterval = setInterval(() => {
    for (const room of rooms.values()) {
      for (const client of room.clients) {
        if (!client.isAlive) {
          client.terminate();
          continue;
        }
        client.isAlive = false;
        client.ping();
      }
    }
  }, 30_000);

  handle.close = async () => {
    clearInterval(heartbeatInterval);
    httpServer.off('upgrade', upgradeHandler);
    docManager.off('board:update', onBoardUpdate);
    for (const room of rooms.values()) {
      for (const client of room.clients) {
        client.close(1001, 'Server shutting down');
      }
      room.destroyAwarenessListener();
    }
    rooms.clear();
    await new Promise<void>((resolve) => wss.close(() => resolve()));
    await redisBus.close();
  };

  return handle;
}
