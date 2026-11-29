import { readFile, mkdir, readdir, lstat, chmod } from 'node:fs/promises';
import path from 'node:path';
import pg from 'pg';
import type { Config } from './config.js';
export interface DB {
  query<T = Record<string, unknown>>(sql: string, values?: unknown[]): Promise<{ rows: T[] }>;
  exec(sql: string): Promise<unknown>;
  transaction<T>(fn: (db: DB) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}
async function writableWindowsDirectories(root: string): Promise<void> {
  // Windows/OneDrive's read-only DIRECTORY flag is cosmetic for native Windows writes,
  // but Emscripten's POSIX layer interprets it as denying writes. Do not alter files/ACLs.
  if (process.platform !== 'win32') return;
  const info = await lstat(root);
  if (info.isSymbolicLink() || !info.isDirectory()) return;
  if (!(info.mode & 0o200)) await chmod(root, info.mode | 0o200);
  for (const entry of await readdir(root, { withFileTypes: true }))
    if (entry.isDirectory() && !entry.isSymbolicLink())
      await writableWindowsDirectories(path.join(root, entry.name));
}
export async function openDB(c: Config): Promise<DB> {
  if (c.dbMode === 'embedded') {
    if (c.dbPath !== ':memory:') {
      await mkdir(path.resolve(c.dbPath), { recursive: true });
      await writableWindowsDirectories(path.resolve(c.dbPath));
    }
    const { PGlite } = await import('@electric-sql/pglite');
    const p = new PGlite(c.dbPath === ':memory:' ? undefined : c.dbPath);
    const wrap = (client: any): DB => ({
      query: (s, v) => client.query(s, v),
      exec: (s) => client.exec(s),
      transaction: (fn) => client.transaction((tx: any) => fn(wrap(tx))),
      close: () => p.close(),
    });
    await p.waitReady;
    return wrap(p);
  }
  const url = new URL(c.databaseUrl!);
  if (c.production) {
    if (['sslcert', 'sslkey', 'sslrootcert'].some((k) => url.searchParams.has(k)))
      throw new Error('Configure TLS with DATABASE_CA_FILE, not URL SSL overrides');
    // Hosted providers (e.g. Neon) append sslmode/channel_binding; TLS with full
    // certificate verification is enforced below, so these hints are dropped.
    const sslmode = url.searchParams.get('sslmode');
    if (sslmode && !['require', 'verify-ca', 'verify-full'].includes(sslmode))
      throw new Error('DATABASE_URL must not weaken TLS');
    url.searchParams.delete('sslmode');
    url.searchParams.delete('channel_binding');
  }
  const pool = new pg.Pool({
    connectionString: url.toString(),
    max: 10,
    connectionTimeoutMillis: 5000,
    statement_timeout: 5000,
    idleTimeoutMillis: 30000,
    ssl: c.production
      ? {
          rejectUnauthorized: true,
          ...(c.databaseCa ? { ca: await readFile(c.databaseCa, 'utf8') } : {}),
        }
      : undefined,
  });
  const wrap = (client: pg.Pool | pg.PoolClient): DB => ({
    query: async <T>(s: string, v?: unknown[]) => ({
      rows: (await client.query(s, v)).rows as T[],
    }),
    exec: (s) => client.query(s),
    close: () => pool.end(),
    transaction: async (fn) => {
      const cx = await pool.connect();
      try {
        await cx.query('BEGIN');
        const result = await fn(wrap(cx));
        await cx.query('COMMIT');
        return result;
      } catch (e) {
        await cx.query('ROLLBACK');
        throw e;
      } finally {
        cx.release();
      }
    },
  });
  return wrap(pool);
}
export async function migrate(db: DB) {
  await db.exec(
    'CREATE TABLE IF NOT EXISTS schema_migrations (version text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())',
  );
  await db.transaction(async (tx) => {
    await tx.query('SELECT pg_advisory_xact_lock(7391402)');
    if (
      (await tx.query('SELECT version FROM schema_migrations WHERE version=$1', ['001'])).rows
        .length
    )
      return;
    await tx.exec(await readFile(new URL('../migrations/001.sql', import.meta.url), 'utf8'));
    await tx.query('INSERT INTO schema_migrations(version) VALUES($1)', ['001']);
  });
}
