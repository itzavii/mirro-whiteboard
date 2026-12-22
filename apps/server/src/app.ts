import cors from 'cors';
import express, { NextFunction, Request, Response } from 'express';
import { config } from './config.js';
import { aiRouter, aiStreamRouter } from './routes/ai.js';
import { authRouter } from './routes/auth.js';
import { boardsRouter, shareRouter } from './routes/boards.js';
import { commentsRouter } from './routes/comments.js';
import { evalRouter } from './routes/eval.js';
import { notificationsRouter } from './routes/notifications.js';
import { versionsRouter } from './routes/versions.js';
import { workspacesRouter } from './routes/workspaces.js';

export function createApp() {
  const app = express();

  app.use(cors());
  app.use(express.json({ limit: '2mb' }));

  app.get('/health', (_req, res) => {
    res.json({ ok: true });
  });

  app.use('/api/auth', authRouter);
  app.use('/api/workspaces', workspacesRouter);
  app.use('/api/boards', aiStreamRouter);
  app.use('/api/boards', boardsRouter);
  app.use('/api/boards', versionsRouter);
  app.use('/api/boards', commentsRouter);
  app.use('/api/boards', aiRouter);
  app.use('/api/notifications', notificationsRouter);
  app.use('/api/share', shareRouter);

  if (config.enableEvalHooks) {
    app.use('/api', evalRouter);
  }

  app.use(
    (err: unknown, _req: Request, res: Response, _next: NextFunction) => {
      console.error('[server] unhandled error:', err);
      res.status(500).json({ error: 'Internal server error' });
    },
  );

  return app;
}
