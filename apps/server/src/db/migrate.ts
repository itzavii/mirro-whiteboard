import fs from 'fs';
import path from 'path';
import { pool } from './pool';

function resolveSchemaPath(): string {
  const localPath = path.join(__dirname, 'schema.sql');
  if (fs.existsSync(localPath)) {
    return localPath;
  }
  const srcFallback = path.resolve(__dirname, '../../src/db/schema.sql');
  if (fs.existsSync(srcFallback)) {
    return srcFallback;
  }
  throw new Error('Could not locate schema.sql');
}

export async function runMigrations(): Promise<void> {
  const sql = fs.readFileSync(resolveSchemaPath(), 'utf8');
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(sql);
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

if (require.main === module) {
  runMigrations()
    .then(async () => {
      console.log('[migrate] Schema applied successfully.');
      await pool.end();
    })
    .catch(async (err) => {
      console.error('[migrate] Failed:', err);
      await pool.end();
      process.exit(1);
    });
}
