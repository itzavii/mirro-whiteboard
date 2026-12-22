import http from 'http';
import { startAiWorker } from '@mirro/worker';
import { aiBridge } from './ai/aiBridge.js';
import { config } from './config.js';
import { createApp } from './app.js';
import { runMigrations } from './db/migrate.js';
import { setupRealtimeServer } from './realtime/wsServer.js';

async function main() {
  await runMigrations();
  await aiBridge.start(config.redisUrl);

  let embeddedWorker: Awaited<ReturnType<typeof startAiWorker>> | null = null;
  if (config.embedWorker) {
    embeddedWorker = await startAiWorker(config.redisUrl, config.databaseUrl);
    console.log('[server] embedded BullMQ AI worker started (EMBED_WORKER=true)');
  }

  const app = createApp();
  const server = http.createServer(app);
  const realtime = await setupRealtimeServer(server, config.redisUrl);

  server.listen(config.port, () => {
    console.log(
      `[server] listening on http://localhost:${config.port} (evalHooks=${config.enableEvalHooks}, embedWorker=${config.embedWorker}, instance=${realtime.instanceId})`,
    );
  });

  const shutdown = async () => {
    if (embeddedWorker) {
      await embeddedWorker.close();
    }
    await aiBridge.close();
    await realtime.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
}

main().catch((err) => {
  console.error('[server] fatal startup error:', err);
  process.exit(1);
});
