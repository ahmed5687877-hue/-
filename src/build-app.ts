import Fastify, { type FastifyRequest } from 'fastify';
import cookie from '@fastify/cookie';
import helmet from '@fastify/helmet';
import staticFiles from '@fastify/static';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { z, ZodError } from 'zod';
import type { Config } from './config.js';
import type { DB } from './db.js';
import {
  AppError,
  token,
  hash,
  opaque,
  equal,
  hashPassword,
  verifyPassword,
  encrypt,
  decrypt,
  totp,
  verifyTotp,
} from './security.js';
import { listJobs, publicJob, jobSchema, upsertJob } from './jobs.js';
type Session = {
  token_hash: string;
  user_id: string;
  csrf_token: string;
  mfa_verified: boolean;
  pending_mfa: string | null;
  email: string;
  name: string;
  role: 'user' | 'moderator' | 'admin';
  mfa_secret: string | null;
};
const credentials = z
  .object({
    email: z
      .email()
      .max(254)
      .transform((s) => s.toLowerCase()),
    password: z.string().min(12).max(128),
  })
  .strict();
const uuid = z.uuid();
export async function buildApp(db: DB, c: Config, { logging = true, serveStatic = true } = {}) {
  const app = Fastify({
    logger: logging
      ? {
          level: c.logLevel,
          redact: ['req.headers.cookie', 'req.headers.authorization', 'res.headers.set-cookie'],
        }
      : false,
    disableRequestLogging: true,
    bodyLimit: 65536,
    requestTimeout: 15000,
    connectionTimeout: 10000,
    trustProxy: c.trustProxy,
  });
  await app.register(cookie);
  await app.register(helmet, {
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'", 'https://fonts.googleapis.com'],
        fontSrc: ["'self'", 'https://fonts.gstatic.com'],
        imgSrc: ["'self'", 'data:'],
        connectSrc: ["'self'"],
        objectSrc: ["'none'"],
        baseUri: ["'self'"],
        formAction: ["'self'"],
        frameAncestors: ["'none'"],
        upgradeInsecureRequests: c.production ? [] : null,
      },
    },
    strictTransportSecurity: c.production ? { maxAge: 31536000 } : false,
  });
  const cookieName = c.production ? '__Host-masar' : 'masar_session';
  const sessions = new WeakMap<FastifyRequest, Session | null>();
  const cookieOptions = {
    path: '/',
    httpOnly: true,
    secure: c.production,
    sameSite: 'lax' as const,
  };
  const dummyHash = await hashPassword(token());
  async function session(req: FastifyRequest) {
    if (sessions.has(req)) return sessions.get(req)!;
    const raw = req.cookies[cookieName];
    if (!raw || !/^[a-f0-9]{64}$/.test(raw)) {
      sessions.set(req, null);
      return null;
    }
    const rows = await db.query<Session>(
      `SELECT s.*,u.email,u.name,u.role,u.mfa_secret FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=$1 AND u.active AND s.expires_at>now() AND s.last_seen>now()-interval '30 minutes'`,
      [hash(raw)],
    );
    const s = rows.rows[0] ?? null;
    sessions.set(req, s);
    if (s)
      await db.query('UPDATE sessions SET last_seen=now() WHERE token_hash=$1', [s.token_hash]);
    return s;
  }
  async function auth(req: FastifyRequest, roles?: string[]) {
    const s = await session(req);
    if (!s) throw new AppError(401, 'LOGIN_REQUIRED', 'سجّل الدخول أولًا');
    if ((s.mfa_secret || s.role !== 'user') && !s.mfa_verified)
      throw new AppError(403, 'MFA_REQUIRED', 'أكمل التحقق الثنائي');
    if (roles && !roles.includes(s.role)) throw new AppError(403, 'FORBIDDEN', 'ليس لديك صلاحية');
    return s;
  }
  async function newSession(
    userId: string,
    mfaVerified: boolean,
    reply: any,
    req: FastifyRequest,
    pending = false,
  ) {
    const raw = token(),
      csrf = token();
    await db.transaction(async (tx) => {
      if (req.cookies[cookieName])
        await tx.query('DELETE FROM sessions WHERE token_hash=$1', [
          hash(req.cookies[cookieName]!),
        ]);
      await tx.query(
        `INSERT INTO sessions(token_hash,user_id,csrf_token,mfa_verified,expires_at) VALUES($1,$2,$3,$4,now()+($5::int * interval '1 minute'))`,
        [hash(raw), userId, csrf, mfaVerified, pending ? 10 : 480],
      );
    });
    reply.setCookie(cookieName, raw, { ...cookieOptions, maxAge: pending ? 600 : 28800 });
    return csrf;
  }
  const audit = async (tx: DB, actor: string | null, action: string, target: string | null) =>
    tx.query('INSERT INTO audit_logs(id,actor_id,action,target) VALUES($1,$2,$3,$4)', [
      randomUUID(),
      actor,
      action,
      target,
    ]);
  app.addHook('onRequest', async (req, reply) => {
    if (req.url.startsWith('/api/') || req.url.startsWith('/admin'))
      reply.header('Cache-Control', 'no-store');
    if (!req.url.startsWith('/api/')) return;
    // Shared PostgreSQL limiter; client forwarding headers are never trusted.
    const sensitive = /^\/api\/auth\/(login|register|mfa)/.test(req.url),
      seconds = sensitive ? 600 : 60,
      limit = sensitive ? 20 : 240;
    const bucket = opaque(
      (sensitive ? 'auth:' : 'api:') + req.ip + ':' + Math.floor(Date.now() / 1000 / seconds),
      c.secret,
    );
    const count = await db.query<{ count: number }>(
      `INSERT INTO rate_limits(bucket,count,expires_at) VALUES($1,1,now()+($2::int*interval '1 second')) ON CONFLICT(bucket) DO UPDATE SET count=rate_limits.count+1 RETURNING count`,
      [bucket, seconds],
    );
    if (count.rows[0].count > limit) {
      reply.header('Retry-After', String(seconds));
      throw new AppError(429, 'RATE_LIMIT', 'طلبات كثيرة؛ حاول لاحقًا');
    }
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
      if (req.headers.origin !== c.origin)
        throw new AppError(403, 'ORIGIN_REJECTED', 'مصدر الطلب غير مسموح');
      if (!req.headers['content-type']?.startsWith('application/json'))
        throw new AppError(415, 'JSON_REQUIRED', 'أرسل الطلب بصيغة JSON');
      if (!['/api/auth/login', '/api/auth/register'].includes(req.url.split('?')[0])) {
        const s = await session(req),
          csrf = req.headers['x-csrf-token'];
        if (!s) throw new AppError(401, 'LOGIN_REQUIRED', 'سجّل الدخول أولًا');
        if (typeof csrf !== 'string' || !equal(csrf, s.csrf_token))
          throw new AppError(403, 'CSRF_REJECTED', 'حدّث الصفحة وأعد المحاولة');
      }
    }
  });
  app.addHook('onSend', async (req, reply, payload) => {
    // Static-file responses may replace early headers; apply this after serialization too.
    const pathname = req.url.split('?')[0];
    if (
      pathname.startsWith('/api/') ||
      pathname.startsWith('/admin') ||
      pathname.startsWith('/account')
    )
      reply.header('Cache-Control', 'no-store');
    return payload;
  });
  app.setErrorHandler((error, req, reply) => {
    if (error instanceof ZodError)
      return reply.code(400).send({
        code: 'INVALID_INPUT',
        message: 'تحقق من القيم المدخلة',
        fields: error.issues.map((i) => i.path.join('.')),
      });
    if (error instanceof AppError)
      return reply.code(error.status).send({ code: error.code, message: error.message });
    const e = error as any;
    if (e.code === '23505')
      return reply
        .code(409)
        .send({ code: 'CONFLICT', message: 'تعذر استخدام هذه البيانات أو أنها موجودة مسبقًا' });
    if (e.statusCode && e.statusCode < 500)
      return reply.code(e.statusCode).send({ code: 'BAD_REQUEST', message: 'الطلب غير صالح' });
    req.log.error({ event: 'request_failed', requestId: req.id, code: e.code ?? 'INTERNAL' });
    return reply
      .code(500)
      .send({ code: 'INTERNAL', message: 'تعذر إكمال الطلب الآن', requestId: req.id });
  });
  app.get('/api/health', async () => {
    await db.query('SELECT 1');
    return { status: 'ok' };
  });
  app.get('/api/auth/me', async (req) => {
    const s = await session(req);
    return s
      ? {
          user: { id: s.user_id, email: s.email, name: s.name, role: s.role },
          csrfToken: s.csrf_token,
          needsMfa: !!s.mfa_secret && !s.mfa_verified,
          needsMfaSetup: s.role !== 'user' && !s.mfa_secret,
          mfaEnabled: !!s.mfa_secret,
        }
      : { user: null };
  });
  app.post('/api/auth/register', async (req, reply) => {
    const body = credentials
        .extend({ name: z.string().trim().min(2).max(80) })
        .strict()
        .parse(req.body),
      id = randomUUID();
    await db.query('INSERT INTO users(id,email,name,password_hash) VALUES($1,$2,$3,$4)', [
      id,
      body.email,
      body.name,
      await hashPassword(body.password),
    ]);
    const csrfToken = await newSession(id, false, reply, req);
    reply.code(201);
    return { csrfToken };
  });
  app.post('/api/auth/login', async (req, reply) => {
    const b = credentials.parse(req.body);
    // Also limit each account across changing source IPs without storing its email in the limiter.
    const key = opaque('account:' + b.email + ':' + Math.floor(Date.now() / 600000), c.secret);
    const tries = await db.query<{ count: number }>(
      `INSERT INTO rate_limits(bucket,count,expires_at) VALUES($1,1,now()+interval '10 minutes') ON CONFLICT(bucket) DO UPDATE SET count=rate_limits.count+1 RETURNING count`,
      [key],
    );
    if (tries.rows[0].count > 10)
      throw new AppError(429, 'RATE_LIMIT', 'حاول تسجيل الدخول بعد قليل');
    const u = (await db.query<any>('SELECT * FROM users WHERE email=$1', [b.email])).rows[0];
    const valid = await verifyPassword(b.password, u?.password_hash ?? dummyHash);
    if (!u || !u.active || !valid)
      throw new AppError(401, 'INVALID_LOGIN', 'بيانات الدخول غير صحيحة');
    const pending = !!u.mfa_secret || u.role !== 'user';
    const csrfToken = await newSession(u.id, false, reply, req, pending);
    await audit(db, u.id, 'login.password', null);
    return {
      csrfToken,
      needsMfa: !!u.mfa_secret,
      needsMfaSetup: u.role !== 'user' && !u.mfa_secret,
    };
  });
  app.post('/api/auth/logout', async (req, reply) => {
    const s = await session(req);
    if (s) await db.query('DELETE FROM sessions WHERE token_hash=$1', [s.token_hash]);
    reply.clearCookie(cookieName, cookieOptions);
    return { ok: true };
  });
  app.post('/api/auth/mfa/setup', async (req) => {
    const s = await session(req);
    if (!s) throw new AppError(401, 'LOGIN_REQUIRED', 'سجّل الدخول');
    if (s.mfa_secret) throw new AppError(409, 'MFA_EXISTS', 'التحقق الثنائي مفعل');
    const t = totp(undefined, s.email);
    await db.query('UPDATE sessions SET pending_mfa=$1 WHERE token_hash=$2', [
      encrypt(t.secret.base32, c.secret),
      s.token_hash,
    ]);
    return { secret: t.secret.base32, uri: t.toString() };
  });
  app.post('/api/auth/mfa/confirm', async (req, reply) => {
    const s = await session(req);
    if (!s?.pending_mfa) throw new AppError(400, 'MFA_SETUP_REQUIRED', 'ابدأ إعداد التحقق الثنائي');
    const { code } = z
      .object({ code: z.string().regex(/^\d{6}$/) })
      .strict()
      .parse(req.body);
    const step = verifyTotp(decrypt(s.pending_mfa, c.secret), code);
    if (step === null) throw new AppError(401, 'INVALID_CODE', 'رمز التحقق غير صحيح');
    await db.transaction(async (tx) => {
      const updated = await tx.query(
        'UPDATE users SET mfa_secret=$1,mfa_last_step=$2 WHERE id=$3 AND mfa_secret IS NULL RETURNING id',
        [s.pending_mfa, step, s.user_id],
      );
      if (!updated.rows.length) throw new AppError(409, 'MFA_EXISTS', 'التحقق الثنائي مفعل');
      await tx.query('DELETE FROM sessions WHERE user_id=$1', [s.user_id]);
      await audit(tx, s.user_id, 'mfa.enabled', null);
    });
    return { csrfToken: await newSession(s.user_id, true, reply, req) };
  });
  app.post('/api/auth/mfa/verify', async (req, reply) => {
    const s = await session(req);
    if (!s?.mfa_secret) throw new AppError(400, 'MFA_SETUP_REQUIRED', 'التحقق الثنائي غير مهيأ');
    const { code } = z
        .object({ code: z.string().regex(/^\d{6}$/) })
        .strict()
        .parse(req.body),
      step = verifyTotp(decrypt(s.mfa_secret, c.secret), code);
    if (step === null) throw new AppError(401, 'INVALID_CODE', 'رمز التحقق غير صحيح');
    const updated = await db.query(
      'UPDATE users SET mfa_last_step=$1 WHERE id=$2 AND mfa_last_step<$1 RETURNING id',
      [step, s.user_id],
    );
    if (!updated.rows.length) throw new AppError(401, 'REPLAYED_CODE', 'انتظر رمزًا جديدًا ثم حاول');
    await audit(db, s.user_id, 'login.mfa', null);
    return { csrfToken: await newSession(s.user_id, true, reply, req) };
  });
  app.get('/api/jobs', async (req) => {
    const raw = req.query as any;
    const s = raw.saved === 'true' ? await auth(req) : null;
    return listJobs(db, raw, s?.user_id);
  });
  app.get('/api/jobs/:id', async (req) => {
    const id = uuid.parse((req.params as any).id);
    const row = (
      await db.query(
        `SELECT j.*,s.name source_name FROM jobs j JOIN sources s ON s.id=j.source_id WHERE j.id=$1 AND j.status='published' AND (j.expires_at IS NULL OR j.expires_at>now())`,
        [id],
      )
    ).rows[0];
    if (!row) throw new AppError(404, 'NOT_FOUND', 'الوظيفة غير متاحة');
    return publicJob(row);
  });
  app.get('/api/me/saved', async (req) => {
    const s = await auth(req);
    return {
      ids: (
        await db.query<{ job_id: string }>('SELECT job_id FROM saved_jobs WHERE user_id=$1', [
          s.user_id,
        ])
      ).rows.map((r) => r.job_id),
    };
  });
  app.put('/api/me/saved/:id', async (req) => {
    const s = await auth(req),
      id = uuid.parse((req.params as any).id);
    const inserted = await db.query(
      `INSERT INTO saved_jobs(user_id,job_id) SELECT $1,id FROM jobs WHERE id=$2 AND status='published' AND (expires_at IS NULL OR expires_at>now()) ON CONFLICT DO NOTHING RETURNING job_id`,
      [s.user_id, id],
    );
    if (
      !inserted.rows.length &&
      !(await db.query('SELECT 1 FROM saved_jobs WHERE user_id=$1 AND job_id=$2', [s.user_id, id]))
        .rows.length
    )
      throw new AppError(404, 'NOT_FOUND', 'الوظيفة غير متاحة');
    return { ok: true };
  });
  app.delete('/api/me/saved/:id', async (req) => {
    const s = await auth(req);
    await db.query('DELETE FROM saved_jobs WHERE user_id=$1 AND job_id=$2', [
      s.user_id,
      uuid.parse((req.params as any).id),
    ]);
    return { ok: true };
  });
  app.get('/api/admin/jobs', async (req) => {
    await auth(req, ['moderator', 'admin']);
    const { page, status } = z
      .object({
        page: z.coerce.number().int().min(1).max(1000).default(1),
        status: z.enum(['pending', 'published', 'hidden', 'closed']).default('pending'),
      })
      .parse(req.query);
    const rows = await db.query(
      'SELECT * FROM jobs WHERE status=$1 ORDER BY updated_at DESC,id LIMIT 30 OFFSET $2',
      [status, (page - 1) * 30],
    );
    return { items: rows.rows.map(publicJob), page };
  });
  app.post('/api/admin/jobs', async (req, reply) => {
    const s = await auth(req, ['moderator', 'admin']);
    const body = jobSchema.parse(req.body);
    const result = await db.transaction(async (tx) => {
      await tx.query(
        "INSERT INTO sources(id,name) VALUES('manual','إضافة الإدارة') ON CONFLICT DO NOTHING",
      );
      const job = await upsertJob(tx, 'manual', body);
      await audit(tx, s.user_id, 'job.created', job.id);
      return job;
    });
    reply.code(201);
    return result;
  });
  app.patch('/api/admin/jobs/:id', async (req) => {
    const s = await auth(req, ['moderator', 'admin']),
      id = uuid.parse((req.params as any).id);
    const body = z
      .object({ status: z.enum(['pending', 'published', 'hidden', 'closed']) })
      .strict()
      .parse(req.body);
    await db.transaction(async (tx) => {
      const rows = await tx.query(
        'UPDATE jobs SET status=$1,updated_at=now() WHERE id=$2 RETURNING id',
        [body.status, id],
      );
      if (!rows.rows.length) throw new AppError(404, 'NOT_FOUND', 'الوظيفة غير موجودة');
      await audit(tx, s.user_id, 'job.' + body.status, id);
    });
    return { ok: true };
  });
  app.get('/api/admin/sources', async (req) => {
    await auth(req, ['admin']);
    return {
      sources: (await db.query('SELECT * FROM sources ORDER BY name')).rows,
      runs: (await db.query('SELECT * FROM sync_runs ORDER BY started_at DESC LIMIT 30')).rows,
    };
  });
  app.patch('/api/admin/sources/:id', async (req) => {
    const s = await auth(req, ['admin']),
      id = z
        .string()
        .max(40)
        .parse((req.params as any).id),
      { enabled } = z.object({ enabled: z.boolean() }).strict().parse(req.body);
    await db.transaction(async (tx) => {
      const r = await tx.query(
        'UPDATE sources SET enabled=$1,updated_at=now() WHERE id=$2 RETURNING id',
        [enabled, id],
      );
      if (!r.rows.length) throw new AppError(404, 'NOT_FOUND', 'المصدر غير موجود');
      await audit(tx, s.user_id, 'source.' + (enabled ? 'enabled' : 'disabled'), id);
    });
    return { ok: true };
  });
  app.get('/api/admin/audit', async (req) => {
    await auth(req, ['admin']);
    return {
      items: (
        await db.query(
          'SELECT id,actor_id,action,target,created_at FROM audit_logs ORDER BY created_at DESC LIMIT 100',
        )
      ).rows,
    };
  });
  app.get('/api/admin/users', async (req) => {
    await auth(req, ['admin']);
    return {
      items: (
        await db.query(
          'SELECT id,email,name,role,active FROM users ORDER BY created_at DESC LIMIT 100',
        )
      ).rows,
    };
  });
  app.patch('/api/admin/users/:id', async (req) => {
    const s = await auth(req, ['admin']),
      id = uuid.parse((req.params as any).id),
      b = z
        .object({ role: z.enum(['user', 'moderator', 'admin']), active: z.boolean() })
        .strict()
        .parse(req.body);
    if (id === s.user_id)
      throw new AppError(400, 'SELF_CHANGE', 'لا يمكن تغيير صلاحيات حسابك الحالي');
    await db.transaction(async (tx) => {
      const r = await tx.query('UPDATE users SET role=$1,active=$2 WHERE id=$3 RETURNING id', [
        b.role,
        b.active,
        id,
      ]);
      if (!r.rows.length) throw new AppError(404, 'NOT_FOUND', 'الحساب غير موجود');
      await tx.query('DELETE FROM sessions WHERE user_id=$1', [id]);
      await audit(tx, s.user_id, 'user.permissions_changed', id);
    });
    return { ok: true };
  });
  if (serveStatic) {
    await app.register(staticFiles, {
      // Module-relative so Vercel's file tracer bundles public/ into the function.
      root: fileURLToPath(new URL('../public/', import.meta.url)),
      maxAge: 0,
      dotfiles: 'deny',
      index: ['index.html'],
    });
    app.get('/admin', async (_req, reply) =>
      reply.header('Cache-Control', 'no-store').sendFile('admin.html'),
    );
  }
  const cleanup = setInterval(() => {
    db.query('DELETE FROM rate_limits WHERE expires_at<now()').catch(() => {});
    db.query(
      "DELETE FROM sessions WHERE expires_at<now() OR last_seen<now()-interval '30 minutes'",
    ).catch(() => {});
  }, 60000);
  cleanup.unref();
  app.addHook('onClose', async () => {
    clearInterval(cleanup);
  });
  return app;
}
