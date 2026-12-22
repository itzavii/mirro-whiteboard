import http from 'http';
import { aiBridge } from './ai/aiBridge';
import { config } from './config';
import { createApp } from './app';
import { runMigrations } from './db/migrate';
import { setupRealtimeServer } from './realtime/wsServer';

async function main() {
  await runMigrations();
  await aiBridge.start(config.redisUrl);
  const app = createApp();
  const server = http.createServer(app);
  const realtime = await setupRealtimeServer(server, config.redisUrl);

  server.listen(config.port, () => {
    console.log(
      `[server] listening on http://localhost:${config.port} (evalHooks=${config.enableEvalHooks}, instance=${realtime.instanceId})`,
    );
  });

  const shutdown = async () => {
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
