import test, { before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { buildApp } from '../src/build-app.js';
import { openDB, migrate, type DB } from '../src/db.js';
import { config } from '../src/config.js';
import { hashPassword, totp, encrypt } from '../src/security.js';
import { jobSchema, upsertJob } from '../src/jobs.js';
import { isPublicAddress, safeFetch, syncSource } from '../src/importer.js';
const origin = 'http://127.0.0.1:4174';
const c = config({
  APP_SECRET: 'a'.repeat(64),
  DB_MODE: process.env.TEST_DATABASE_URL ? 'postgres' : 'embedded',
  DATABASE_URL: process.env.TEST_DATABASE_URL,
  DB_PATH: ':memory:',
  APP_ORIGIN: origin,
  NODE_ENV: 'test',
});
let db: DB, app: Awaited<ReturnType<typeof buildApp>>, fixture: any, jobId: string;
const password = 'Valid-test-password-472!';
before(async () => {
  db = await openDB(c);
  await migrate(db);
  await db.query(
    "INSERT INTO sources(id,name) VALUES('test','مصدر الاختبار') ON CONFLICT DO NOTHING",
  );
  fixture = JSON.parse(await readFile('fixtures/jobs.json', 'utf8'))[0];
  jobId = (await upsertJob(db, 'test', fixture, true)).id;
  app = await buildApp(db, c, { logging: false });
});
after(async () => {
  await app?.close();
  await db?.close();
});
beforeEach(async () => {
  await db.query('DELETE FROM rate_limits');
});
function cookies(r: any) {
  const raw = r.headers['set-cookie'];
  return (Array.isArray(raw) ? raw : [raw])
    .filter(Boolean)
    .map((s: string) => s.split(';')[0])
    .join('; ');
}
async function req(
  method: any,
  url: string,
  body?: any,
  session?: { cookie: string; csrf: string },
  extra: Record<string, string> = {},
) {
  return app.inject({
    method,
    url,
    headers: {
      origin,
      'content-type': 'application/json',
      ...(session ? { cookie: session.cookie, 'x-csrf-token': session.csrf } : {}),
      ...extra,
    },
    ...(body !== undefined ? { payload: JSON.stringify(body) } : {}),
  });
}
async function user() {
  const email = randomUUID() + '@example.com',
    r = await req('POST', '/api/auth/register', { email, password, name: 'مستخدم اختبار' });
  assert.equal(r.statusCode, 201, r.body);
  return { cookie: cookies(r), csrf: r.json().csrfToken, email };
}
async function admin() {
  const id = randomUUID(),
    email = id + '@example.com',
    t = totp(undefined, email);
  await db.query(
    "INSERT INTO users(id,email,name,password_hash,role,mfa_secret) VALUES($1,$2,'مشرف اختبار',$3,'admin',$4)",
    [id, email, await hashPassword(password), encrypt(t.secret.base32, c.secret)],
  );
  const login = await req('POST', '/api/auth/login', { email, password });
  assert.equal(login.statusCode, 200, login.body);
  return { id, email, t, cookie: cookies(login), csrf: login.json().csrfToken };
}
test('database search, pagination and unknown salaries filter before pagination', async () => {
  const r = await req('GET', '/api/jobs?city=' + encodeURIComponent(fixture.city) + '&pageSize=1');
  assert.equal(r.statusCode, 200, r.body);
  assert.equal(r.json().items.length, 1);
  assert.equal(r.json().items[0].city, fixture.city);
  assert.ok(r.json().total >= 1);
  const bad = await req('GET', '/api/jobs?pageSize=10000');
  assert.equal(bad.statusCode, 400);
  const sql = await req('GET', '/api/jobs?q=' + encodeURIComponent("' OR 1=1--"));
  assert.equal(sql.json().total, 0);
  const unknown = { ...fixture, externalId: 'unknown', salaryMin: null, salaryMax: null };
  await upsertJob(db, 'test', unknown, true);
  const result = await req('GET', '/api/jobs?includeUnknown=false');
  assert.ok(result.json().items.every((j: any) => j.salary !== null));
});
test('register cannot self-assign a role, and normal users cannot access admin', async () => {
  const bad = await req('POST', '/api/auth/register', {
    email: 'evil@example.com',
    password,
    name: 'evil',
    role: 'admin',
  });
  assert.equal(bad.statusCode, 400);
  const u = await user();
  assert.equal((await req('GET', '/api/admin/users', undefined, u)).statusCode, 403);
  assert.equal((await req('GET', '/api/admin/users')).statusCode, 401);
});
test('sessions use HttpOnly cookies, CSRF and origin checks; logout revokes session', async () => {
  const u = await user();
  assert.equal(
    (await req('PUT', '/api/me/saved/' + jobId, {}, u, { 'x-csrf-token': 'bad' })).statusCode,
    403,
  );
  assert.equal(
    (await req('PUT', '/api/me/saved/' + jobId, {}, u, { origin: 'https://evil.test' })).statusCode,
    403,
  );
  const login = await req('POST', '/api/auth/login', { email: u.email, password }, u);
  assert.match(String(login.headers['set-cookie']), /HttpOnly/);
  assert.match(String(login.headers['set-cookie']), /SameSite=Lax/i);
  assert.equal((await req('GET', '/api/auth/me', undefined, u)).json().user, null);
  const s = { cookie: cookies(login), csrf: login.json().csrfToken };
  assert.equal((await req('POST', '/api/auth/logout', {}, s)).statusCode, 200);
  assert.equal((await req('GET', '/api/auth/me', undefined, s)).json().user, null);
});
test('favorites are isolated by the session user and persist on repeat reads', async () => {
  const a = await user(),
    b = await user();
  assert.equal((await req('PUT', '/api/me/saved/' + jobId, {}, a)).statusCode, 200);
  assert.deepEqual((await req('GET', '/api/me/saved', undefined, a)).json().ids, [jobId]);
  assert.deepEqual((await req('GET', '/api/me/saved', undefined, b)).json().ids, []);
  await req('DELETE', '/api/me/saved/' + jobId, {}, b);
  assert.deepEqual((await req('GET', '/api/me/saved', undefined, a)).json().ids, [jobId]);
  assert.equal((await req('GET', '/api/jobs?saved=true')).statusCode, 401);
});
test('administrator cannot bypass MFA; codes cannot be replayed', async () => {
  const a = await admin();
  assert.equal((await req('GET', '/api/admin/users', undefined, a)).statusCode, 403);
  const code = a.t.generate(),
    verified = await req('POST', '/api/auth/mfa/verify', { code }, a);
  assert.equal(verified.statusCode, 200, verified.body);
  const s = { cookie: cookies(verified), csrf: verified.json().csrfToken };
  assert.equal((await req('GET', '/api/admin/users', undefined, s)).statusCode, 200);
  const login = await req('POST', '/api/auth/login', { email: a.email, password });
  assert.equal(
    (
      await req(
        'POST',
        '/api/auth/mfa/verify',
        { code },
        { cookie: cookies(login), csrf: login.json().csrfToken },
      )
    ).statusCode,
    401,
  );
  const change = await req('PATCH', '/api/admin/jobs/' + jobId, { status: 'hidden' }, s);
  assert.equal(change.statusCode, 200, change.body);
  assert.equal((await req('GET', '/api/jobs/' + jobId)).statusCode, 404);
  assert.ok(
    (await req('GET', '/api/admin/audit', undefined, s))
      .json()
      .items.some((x: any) => x.action === 'job.hidden'),
  );
  await req('PATCH', '/api/admin/jobs/' + jobId, { status: 'published' }, s);
});
test('MFA enrollment for new staff is mandatory and encrypted', async () => {
  const id = randomUUID(),
    email = id + '@example.com';
  await db.query(
    "INSERT INTO users(id,email,name,password_hash,role) VALUES($1,$2,'مشرف',$3,'moderator')",
    [id, email, await hashPassword(password)],
  );
  const login = await req('POST', '/api/auth/login', { email, password });
  assert.equal(login.json().needsMfaSetup, true);
  const s = { cookie: cookies(login), csrf: login.json().csrfToken };
  assert.equal((await req('GET', '/api/admin/jobs', undefined, s)).statusCode, 403);
  const setup = await req('POST', '/api/auth/mfa/setup', {}, s);
  const secret = setup.json().secret;
  assert.ok(secret);
  const confirmed = await req(
    'POST',
    '/api/auth/mfa/confirm',
    { code: totp(secret).generate() },
    s,
  );
  assert.equal(confirmed.statusCode, 200, confirmed.body);
  const stored = (await db.query<any>('SELECT mfa_secret FROM users WHERE id=$1', [id])).rows[0]
    .mfa_secret;
  assert.notEqual(stored, secret);
  const verified = { cookie: cookies(confirmed), csrf: confirmed.json().csrfToken };
  assert.equal((await req('GET', '/api/admin/jobs', undefined, verified)).statusCode, 200);
  assert.equal((await req('GET', '/api/admin/users', undefined, verified)).statusCode, 403);
});
test('expiry and inactive users are enforced on server', async () => {
  const u = await user();
  await db.query('UPDATE users SET active=false WHERE email=$1', [u.email]);
  assert.equal((await req('GET', '/api/me/saved', undefined, u)).statusCode, 401);
  const expired = await upsertJob(
    db,
    'test',
    {
      ...fixture,
      externalId: 'expired',
      publishedAt: '2020-01-01T00:00:00.000Z',
      expiresAt: '2020-02-01T00:00:00.000Z',
    },
    true,
  );
  assert.equal((await req('GET', '/api/jobs/' + expired.id)).statusCode, 404);
});
test('import validates untrusted fields, deduplicates and queues review', async () => {
  const p = { id: 'feed', name: 'اختبار API', url: 'https://example.com/jobs' };
  const good = { ...fixture, externalId: 'feed-1' };
  const payload = {
    jobs: [
      good,
      { ...good, externalId: 'attack', description: '<script>alert(1)</script>' },
      { ...good, externalId: 'bad-url', applyUrl: 'javascript:alert(1)' },
    ],
  };
  assert.deepEqual(await syncSource(db, p, async () => payload), { imported: 1, rejected: 2 });
  await syncSource(db, p, async () => ({ jobs: [good] }));
  const rows = await db.query<any>("SELECT * FROM jobs WHERE source_id='feed'");
  assert.equal(rows.rows.length, 1);
  assert.equal(rows.rows[0].status, 'pending');
  await db.query("UPDATE jobs SET status='published' WHERE source_id='feed'");
  await syncSource(db, p, async () => ({
    jobs: [{ ...good, description: 'وصف جديد يحتاج إلى مراجعة قبل إعادة نشره' }],
  }));
  assert.equal(
    (await db.query<any>("SELECT status FROM jobs WHERE source_id='feed'")).rows[0].status,
    'pending',
  );
  await db.query("UPDATE sources SET enabled=false WHERE id='feed'");
  assert.deepEqual(
    await syncSource(db, p, async () => {
      throw new Error('must not fetch');
    }),
    { skipped: true },
  );
});
test('provider failures are recorded without leaking secrets', async () => {
  await syncSource(
    db,
    { id: 'failing', name: 'متعطل', url: 'https://example.com/jobs' },
    async () => {
      throw new Error('secret=DO_NOT_LEAK');
    },
  );
  const rows = await db.query<any>(
    "SELECT status,error_code FROM sync_runs WHERE source_id='failing'",
  );
  assert.equal(rows.rows[0].status, 'failed');
  assert.equal(rows.rows[0].error_code, 'SOURCE_IMPORT_FAILED');
});
test('outbound fetch rejects loopback, private and mapped IP addresses', async () => {
  for (const ip of [
    '127.0.0.1',
    '10.0.0.1',
    '169.254.169.254',
    '192.168.1.1',
    '172.16.0.1',
    '::1',
    '::ffff:127.0.0.1',
    'fc00::1',
  ])
    assert.equal(isPublicAddress(ip), false, ip);
  assert.equal(isPublicAddress('8.8.8.8'), true);
  await assert.rejects(safeFetch({ id: 'bad', name: 'bad', url: 'https://127.0.0.1/jobs' }));
  await assert.rejects(safeFetch({ id: 'bad', name: 'bad', url: 'http://example.com/jobs' }));
  assert.equal(
    jobSchema.safeParse({ ...fixture, description: '<img src=x onerror=alert(1)>' }).success,
    false,
  );
});
test('security headers, no-store APIs and public-only service worker', async () => {
  const r = await req('GET', '/api/auth/me');
  assert.equal(r.headers['cache-control'], 'no-store');
  assert.match(String(r.headers['content-security-policy']), /script-src 'self'/);
  assert.ok(!String(r.headers['content-security-policy']).includes('unsafe-inline'));
  const html = await req('GET', '/');
  assert.equal(html.statusCode, 200, html.body.slice(0, 100));
  assert.ok(!/<script>/.test(html.body));
  assert.ok(!/\son\w+=/i.test(html.body));
  const sw = await readFile('public/sw.js', 'utf8');
  const publicPaths = sw.match(/const PUBLIC\s*=\s*\[([^\]]+)\]/)![1];
  assert.ok(!publicPaths.includes('/api'));
  assert.ok(!publicPaths.includes('/account'));
  assert.ok(!publicPaths.includes('/admin'));
  const admin = await req('GET', '/admin');
  assert.equal(admin.headers['cache-control'], 'no-store');
});
test('login rate limit is shared in database and rejects excess attempts', async () => {
  let last;
  for (let i = 0; i < 11; i++)
    last = await req('POST', '/api/auth/login', { email: 'missing@example.com', password });
  assert.equal(last!.statusCode, 429);
});
test('production refuses embedded storage and insecure origins', () => {
  assert.throws(() =>
    config({
      NODE_ENV: 'production',
      APP_SECRET: 'a'.repeat(64),
      DB_MODE: 'embedded',
      APP_ORIGIN: 'https://masar.example',
    }),
  );
  assert.throws(() =>
    config({
      NODE_ENV: 'production',
      APP_SECRET: 'a'.repeat(64),
      DB_MODE: 'postgres',
      DATABASE_URL: 'postgresql://localhost/db',
      APP_ORIGIN: 'http://masar.example',
    }),
  );
});
