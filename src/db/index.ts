import { readFile } from 'node:fs/promises';
import { mkdirSync } from 'node:fs';

export interface Db {
  query<T = Record<string, any>>(sql: string, params?: unknown[]): Promise<T[]>;
  close(): Promise<void>;
}

/**
 * Real Postgres when DATABASE_URL is set. Otherwise PGlite, which is Postgres compiled to run
 * in-process, so the same schema, triggers and queries work with nothing installed.
 */
export async function openDb(opts: { url?: string; dataDir?: string }): Promise<Db> {
  const schema = await readFile(new URL('./schema.sql', import.meta.url), 'utf8');
  if (opts.url) {
    const { default: pg } = await import('pg');
    const local = /@(localhost|127\.0\.0\.1|db)[:/]/.test(opts.url) || opts.url.includes('sslmode=');
    const pool = new pg.Pool({ connectionString: opts.url, max: 10, ...(local ? {} : { ssl: true }) });
    pool.on('error', (err) => console.error('postgres pool error', err.message));
    await pool.query(schema);
    return {
      query: async (sql, params) => (await pool.query(sql, params as any[])).rows as any,
      close: () => pool.end(),
    };
  }
  const { PGlite } = await import('@electric-sql/pglite');
  if (opts.dataDir) mkdirSync(opts.dataDir, { recursive: true });
  const lite = opts.dataDir ? new PGlite(opts.dataDir) : new PGlite();
  await lite.exec(schema);
  return {
    query: async (sql, params) => (await lite.query(sql, params as any[])).rows as any,
    close: () => lite.close(),
  };
}
