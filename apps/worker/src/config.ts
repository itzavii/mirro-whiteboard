import path from 'path';
import dotenv from 'dotenv';

dotenv.config({ path: path.resolve(__dirname, '../../../.env') });

export const workerConfig = {
  databaseUrl:
    process.env.DATABASE_URL ?? 'postgresql://mirro:mirro@localhost:5432/mirro',
  redisUrl: process.env.REDIS_URL ?? 'redis://localhost:6379',
  geminiApiKey: process.env.GEMINI_API_KEY?.trim() ?? '',
  geminiModel: process.env.GEMINI_MODEL?.trim() || 'gemini-2.5-flash',
};
