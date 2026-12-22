import { config } from './config';
import { createApp } from './app';
import { runMigrations } from './db/migrate';

async function main() {
  await runMigrations();
  const app = createApp();
  app.listen(config.port, () => {
    console.log(
      `[server] listening on http://localhost:${config.port} (evalHooks=${config.enableEvalHooks})`,
    );
  });
}

main().catch((err) => {
  console.error('[server] fatal startup error:', err);
  process.exit(1);
});
