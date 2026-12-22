import { workerConfig } from './config.js';
import { startAiWorker } from './jobs.js';

export { startAiWorker } from './jobs.js';
export { workerConfig } from './config.js';

async function main() {
  const handle = await startAiWorker(
    workerConfig.redisUrl,
    workerConfig.databaseUrl,
  );
  console.log(
    `[worker] ready (model=${workerConfig.geminiModel}, geminiConfigured=${Boolean(workerConfig.geminiApiKey)})`,
  );

  const shutdown = async () => {
    await handle.close();
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
}

if (require.main === module) {
  main().catch((err) => {
    console.error('[worker] fatal startup error:', err);
    process.exit(1);
  });
}
