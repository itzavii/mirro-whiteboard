import { workerConfig } from './config';
import { startAiWorker } from './jobs';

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

main().catch((err) => {
  console.error('[worker] fatal startup error:', err);
  process.exit(1);
});
