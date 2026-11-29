import { z } from 'zod';
const provider = z.object({
  id: z.string().regex(/^[a-z0-9-]{1,40}$/),
  name: z.string().min(1).max(100),
  url: z.url().startsWith('https://'),
  tokenEnv: z
    .string()
    .regex(/^[A-Z][A-Z0-9_]*$/)
    .optional(),
});
export type Provider = z.infer<typeof provider>;
export interface Config {
  production: boolean;
  origin: string;
  host: string;
  port: number;
  secret: string;
  dbMode: 'postgres' | 'embedded';
  dbPath: string;
  databaseUrl?: string;
  databaseCa?: string;
  providers: Provider[];
  syncSeconds: number;
  logLevel: string;
}
export function config(env: NodeJS.ProcessEnv = process.env): Config {
  const production = env.NODE_ENV === 'production';
  const secret = env.APP_SECRET ?? '';
  if (!/^[a-f0-9]{64}$/i.test(secret))
    throw new Error('APP_SECRET must be a random 32-byte hex secret. See .env.example.');
  const origin = new URL(env.APP_ORIGIN ?? 'http://127.0.0.1:4174');
  if (origin.pathname !== '/' || origin.search || origin.hash || origin.username || origin.password)
    throw new Error('APP_ORIGIN must be an origin only');
  if (production && origin.protocol !== 'https:')
    throw new Error('Production requires HTTPS APP_ORIGIN');
  const dbMode = z.enum(['postgres', 'embedded']).parse(env.DB_MODE ?? 'postgres');
  if (production && dbMode !== 'postgres') throw new Error('Embedded database is development-only');
  const host = env.HOST ?? '127.0.0.1';
  if (dbMode === 'embedded' && !['127.0.0.1', 'localhost', '::1'].includes(host))
    throw new Error('Embedded mode must bind to loopback');
  if (dbMode === 'postgres' && !env.DATABASE_URL) throw new Error('DATABASE_URL is required');
  const providers = z
    .array(provider)
    .max(10)
    .parse(JSON.parse(env.JOB_PROVIDERS ?? '[]'));
  if (new Set(providers.map((p) => p.id)).size !== providers.length)
    throw new Error('Duplicate provider IDs');
  return {
    production,
    origin: origin.origin,
    host,
    port: z.coerce
      .number()
      .int()
      .min(1)
      .max(65535)
      .parse(env.PORT ?? 4174),
    secret,
    dbMode,
    dbPath: env.DB_PATH ?? '.local/pgdata',
    databaseUrl: env.DATABASE_URL,
    databaseCa: env.DATABASE_CA_FILE,
    providers,
    syncSeconds: z.coerce
      .number()
      .int()
      .min(60)
      .max(86400)
      .parse(env.SYNC_INTERVAL_SECONDS ?? 1800),
    logLevel: env.LOG_LEVEL ?? 'info',
  };
}
