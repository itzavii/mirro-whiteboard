import path from 'path';
import dotenv from 'dotenv';

dotenv.config({ path: path.resolve(__dirname, '../../../.env') });

function requireEnv(name: string, fallback?: string): string {
  const val = process.env[name] ?? fallback;
  if (!val) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return val;
}

export const config = {
  port: Number(process.env.PORT ?? 4000),
  databaseUrl: requireEnv(
    'DATABASE_URL',
    'postgresql://mirro:mirro@localhost:5432/mirro',
  ),
  redisUrl: process.env.REDIS_URL ?? 'redis://localhost:6379',
  jwtSecret: requireEnv('JWT_SECRET', 'mirro-local-dev-jwt-secret-change-me'),
  enableEvalHooks: process.env.ENABLE_EVAL_HOOKS === 'true',
  embedWorker: process.env.EMBED_WORKER === 'true',
  compactThreshold: Math.max(
    1,
    Number(process.env.COMPACT_THRESHOLD ?? 50) || 50,
  ),
  geminiApiKey: process.env.GEMINI_API_KEY ?? '',
};
