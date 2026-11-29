import { lookup } from 'node:dns/promises';
import { request } from 'node:https';
import { randomUUID } from 'node:crypto';
import ipaddr from 'ipaddr.js';
import { z } from 'zod';
import type { DB } from './db.js';
import type { Config, Provider } from './config.js';
import { jobSchema, upsertJob } from './jobs.js';
import { mapJSearch } from './jsearch.js';
export function isPublicAddress(address: string) {
  try {
    const a = ipaddr.process(address);
    return a.range() === 'unicast';
  } catch {
    return false;
  }
}
export async function safeFetch(provider: Provider): Promise<unknown> {
  const url = new URL(provider.url);
  const jsearch = provider.kind === 'jsearch';
  if (
    jsearch &&
    (url.origin !== 'https://jsearch.p.rapidapi.com' ||
      url.pathname !== '/search-v2' ||
      url.searchParams.get('num_pages') !== '1')
  )
    throw new Error('SOURCE_URL_REJECTED');
  if (url.protocol !== 'https:' || url.username || url.password || (url.port && url.port !== '443'))
    throw new Error('SOURCE_URL_REJECTED');
  const addresses = await lookup(url.hostname, { all: true, verbatim: true });
  if (!addresses.length || addresses.some((a) => !isPublicAddress(a.address)))
    throw new Error('SOURCE_ADDRESS_REJECTED');
  const pinned = addresses[0];
  const auth = provider.tokenEnv ? process.env[provider.tokenEnv] : undefined;
  if (provider.tokenEnv && !auth) throw new Error('SOURCE_CREDENTIAL_MISSING');
  return new Promise((resolve, reject) => {
    let finished = false;
    const done = (error?: Error, data?: unknown) => {
      if (finished) return;
      finished = true;
      clearTimeout(deadline);
      error ? reject(error) : resolve(data);
    };
    // Pin the checked DNS answer while preserving hostname TLS verification; no redirects.
    const req = request(
      url,
      {
        method: 'GET',
        headers: {
          accept: 'application/json',
          'accept-encoding': 'identity',
          ...(auth
            ? jsearch
              ? { 'x-rapidapi-key': auth, 'x-rapidapi-host': 'jsearch.p.rapidapi.com' }
              : { authorization: 'Bearer ' + auth }
            : {}),
        },
        lookup: ((_host: any, options: any, callback: any) =>
          options.all
            ? callback(null, [pinned])
            : callback(null, pinned.address, pinned.family)) as any,
      },
      (res) => {
        if (res.statusCode !== 200 || !res.headers['content-type']?.includes('application/json')) {
          res.destroy();
          done(
            new Error(
              res.statusCode === 429
                ? 'SOURCE_QUOTA_EXCEEDED'
                : res.statusCode === 401 || res.statusCode === 403
                  ? 'SOURCE_ACCESS_DENIED'
                  : 'SOURCE_RESPONSE_REJECTED',
            ),
          );
          return;
        }
        const chunks: Buffer[] = [];
        let length = 0;
        res.on('data', (chunk: Buffer) => {
          length += chunk.length;
          if (length > 1024 * 1024) {
            res.destroy();
            done(new Error('SOURCE_TOO_LARGE'));
          } else chunks.push(chunk);
        });
        res.on('error', () => done(new Error('SOURCE_NETWORK_ERROR')));
        res.on('end', () => {
          try {
            const data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
            done(undefined, jsearch ? mapJSearch(data) : data);
          } catch {
            done(new Error('SOURCE_INVALID_JSON'));
          }
        });
      },
    );
    const deadline = setTimeout(() => {
      req.destroy();
      done(new Error('SOURCE_TIMEOUT'));
    }, 10000);
    req.on('error', () => done(new Error('SOURCE_NETWORK_ERROR')));
    req.end();
  });
}
export async function syncSource(
  db: DB,
  p: Provider,
  fetcher: (p: Provider) => Promise<unknown> = safeFetch,
) {
  await db.query(
    'INSERT INTO sources(id,name) VALUES($1,$2) ON CONFLICT(id) DO UPDATE SET name=excluded.name',
    [p.id, p.name],
  );
  const source = (
    await db.query<{ enabled: boolean }>('SELECT enabled FROM sources WHERE id=$1', [p.id])
  ).rows[0];
  if (!source.enabled) return { skipped: true };
  const run = randomUUID();
  const lease = await db.query(
    `INSERT INTO sync_leases(source_id,owner,expires_at) VALUES($1,$2,now()+interval '5 minutes') ON CONFLICT(source_id) DO UPDATE SET owner=excluded.owner,expires_at=excluded.expires_at WHERE sync_leases.expires_at<now() RETURNING owner`,
    [p.id, run],
  );
  if (!lease.rows.length) return { skipped: true };
  await db.query("INSERT INTO sync_runs(id,source_id,status) VALUES($1,$2,'running')", [run, p.id]);
  try {
    const payload = z
      .object({ jobs: z.array(z.unknown()).max(500) })
      .strict()
      .parse(await fetcher(p));
    let imported = 0,
      rejected = 0;
    await db.transaction(async (tx) => {
      for (const value of payload.jobs) {
        const result = jobSchema.safeParse(value);
        if (!result.success) {
          rejected++;
          continue;
        }
        await upsertJob(tx, p.id, result.data);
        imported++;
      }
      await tx.query(
        "UPDATE sync_runs SET status='succeeded',imported=$1,rejected=$2,finished_at=now() WHERE id=$3",
        [imported, rejected, run],
      );
    });
    return { imported, rejected };
  } catch (error) {
    const message = error instanceof Error ? error.message : '';
    const safeCode = /^SOURCE_[A-Z_]+$/.test(message) ? message : 'SOURCE_IMPORT_FAILED';
    await db.query(
      "UPDATE sync_runs SET status='failed',error_code=$1,finished_at=now() WHERE id=$2",
      [safeCode, run],
    );
    return { failed: true, code: safeCode };
  } finally {
    await db.query('DELETE FROM sync_leases WHERE source_id=$1 AND owner=$2', [p.id, run]);
  }
}
export async function syncAll(db: DB, c: Config) {
  for (const p of c.providers) await syncSource(db, p);
  await db.query(
    "UPDATE jobs SET status='closed',updated_at=now() WHERE status='published' AND expires_at<=now()",
  );
  await db.query(
    "UPDATE sync_runs SET status='failed',error_code='WORKER_INTERRUPTED',finished_at=now() WHERE status='running' AND started_at<now()-interval '10 minutes'",
  );
}
