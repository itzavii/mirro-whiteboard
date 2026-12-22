import cors from 'cors';
import express, { NextFunction, Request, Response } from 'express';
import { config } from './config';
import { authRouter } from './routes/auth';
import { boardsRouter, shareRouter } from './routes/boards';
import { evalRouter } from './routes/eval';
import { workspacesRouter } from './routes/workspaces';

export function createApp() {
  const app = express();

  app.use(cors());
  app.use(express.json({ limit: '2mb' }));

  app.get('/health', (_req, res) => {
    res.json({ ok: true });
  });

  app.use('/api/auth', authRouter);
  app.use('/api/workspaces', workspacesRouter);
  app.use('/api/boards', boardsRouter);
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
