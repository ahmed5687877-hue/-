import { z } from 'zod';
import { randomUUID } from 'node:crypto';
import type { DB } from './db.js';
import { normalize } from './security.js';
const clean = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .refine((v) => !/[<>\u0000-\u0008]/.test(v), 'Use plain text');
export const jobSchema = z
  .object({
    externalId: clean,
    title: clean,
    company: clean,
    country: z.literal('SA'),
    city: clean.max(80),
    mode: z.enum(['حضوري', 'عن بُعد', 'هجين', 'غير محدد']),
    contract: z.enum(['دائم', 'موسمي', 'مؤقت', 'غير محدد']),
    education: z.enum(['ثانوي', 'دبلوم', 'بكالوريوس', 'ماجستير', 'دكتوراه', 'غير محدد']),
    experience: z.number().int().min(0).max(60).nullable(),
    salaryMin: z.number().int().min(0).max(1000000).nullable(),
    salaryMax: z.number().int().min(0).max(1000000).nullable(),
    description: z
      .string()
      .trim()
      .min(10)
      .max(20000)
      .refine((v) => !/[<>\u0000-\u0008]/.test(v), 'Use plain text, no HTML'),
    skills: z.array(clean.max(80)).max(30),
    category: z.string().max(200).default(''),
    applyUrl: z
      .url()
      .max(2000)
      .refine((v) => {
        const u = new URL(v);
        return u.protocol === 'https:' && !u.username && !u.password;
      }, 'HTTPS links only')
      .nullable(),
    publishedAt: z.iso.datetime(),
    expiresAt: z.iso.datetime().nullable(),
  })
  .strict()
  .refine(
    (j) =>
      j.salaryMin === null
        ? j.salaryMax === null
        : j.salaryMax === null || j.salaryMax >= j.salaryMin,
    'Invalid salary range',
  )
  .refine((j) => !j.expiresAt || j.expiresAt > j.publishedAt, 'Invalid expiry');
export type JobInput = z.infer<typeof jobSchema>;
export async function upsertJob(db: DB, sourceId: string, input: JobInput, demo = false) {
  const j = jobSchema.parse(input),
    search = normalize([j.title, j.company, j.city, j.category, ...j.skills].join(' '));
  // Imported edits must be reviewed again; manually hidden/closed jobs stay hidden/closed.
  const values = [
    randomUUID(),
    sourceId,
    j.externalId,
    j.title,
    j.company,
    j.country,
    j.city,
    j.mode,
    j.contract,
    j.education,
    j.experience,
    j.salaryMin,
    j.salaryMax,
    j.description,
    JSON.stringify(j.skills),
    j.category,
    j.applyUrl,
    demo ? 'published' : 'pending',
    demo,
    search,
    j.publishedAt,
    j.expiresAt,
  ];
  return (
    await db.query<{ id: string }>(
      `INSERT INTO jobs(id,source_id,external_id,title,company,country,city,mode,contract,education,experience,salary_min,salary_max,description,skills,category,apply_url,status,demo,search_text,published_at,expires_at)
 VALUES(${values.map((_, i) => '$' + (i + 1)).join(',')}) ON CONFLICT(source_id,external_id) DO UPDATE SET
 title=excluded.title,company=excluded.company,city=excluded.city,mode=excluded.mode,contract=excluded.contract,education=excluded.education,experience=excluded.experience,salary_min=excluded.salary_min,salary_max=excluded.salary_max,description=excluded.description,skills=excluded.skills,category=excluded.category,apply_url=excluded.apply_url,search_text=excluded.search_text,published_at=excluded.published_at,expires_at=excluded.expires_at,last_seen_at=now(),updated_at=now(),
 status=CASE WHEN jobs.status IN ('hidden','closed') THEN jobs.status WHEN (jobs.title,jobs.description,jobs.apply_url,jobs.company,jobs.city,jobs.mode,jobs.contract,jobs.education,jobs.experience,jobs.salary_min,jobs.salary_max,jobs.skills,jobs.expires_at) IS DISTINCT FROM (excluded.title,excluded.description,excluded.apply_url,excluded.company,excluded.city,excluded.mode,excluded.contract,excluded.education,excluded.experience,excluded.salary_min,excluded.salary_max,excluded.skills,excluded.expires_at) THEN 'pending' ELSE jobs.status END RETURNING id`,
      values,
    )
  ).rows[0];
}
export const listSchema = z
  .object({
    q: z.string().max(120).default(''),
    city: z.string().max(80).default(''),
    mode: z.string().max(100).default(''),
    contract: z.string().max(100).default(''),
    education: z.string().max(80).default(''),
    experience: z.enum(['', '0', '1', '4']).default(''),
    minSalary: z.coerce.number().int().min(0).max(1000000).default(0),
    includeUnknown: z.enum(['true', 'false']).default('true'),
    sort: z.enum(['new', 'salary']).default('new'),
    page: z.coerce.number().int().min(1).max(1000).default(1),
    pageSize: z.coerce.number().int().min(1).max(50).default(12),
    saved: z.enum(['true', 'false']).default('false'),
  })
  .strict();
export function publicJob(row: any) {
  return {
    id: row.id,
    title: row.title,
    company: row.company,
    city: row.city,
    mode: row.mode,
    contract: row.contract,
    education: row.education,
    exp: row.experience,
    salary: row.salary_min,
    max: row.salary_max,
    description: row.description,
    skills: row.skills,
    category: row.category,
    applyUrl: row.apply_url,
    publishedAt: row.published_at,
    expiresAt: row.expires_at,
    updatedAt: row.updated_at,
    source: row.source_name ?? row.source_id,
    demo: row.demo,
    status: row.status,
  };
}
export async function listJobs(db: DB, raw: unknown, userId?: string) {
  const f = listSchema.parse(raw);
  const args: unknown[] = [];
  const add = (v: unknown) => {
    args.push(v);
    return '$' + args.length;
  };
  const where = ["j.status='published'", '(j.expires_at IS NULL OR j.expires_at>now())'];
  if (f.q)
    where.push(`j.search_text LIKE ${add('%' + normalize(f.q).replace(/[\\%_]/g, '\\$&') + '%')}`);
  if (f.city) where.push(`j.city=${add(f.city)}`);
  for (const [column, value] of [
    ['mode', f.mode],
    ['contract', f.contract],
  ])
    if (value) where.push(`j.${column}=ANY(${add(value.split(',').slice(0, 4))}::text[])`);
  if (f.education) where.push(`j.education=${add(f.education)}`);
  if (f.experience === '0') where.push('j.experience=0');
  if (f.experience === '1') where.push('j.experience BETWEEN 1 AND 3');
  if (f.experience === '4') where.push('j.experience>=4');
  const min = add(f.minSalary);
  where.push(
    f.includeUnknown === 'true'
      ? `(j.salary_min>=${min} OR j.salary_min IS NULL)`
      : `j.salary_min>=${min}`,
  );
  if (f.saved === 'true')
    where.push(
      `EXISTS(SELECT 1 FROM saved_jobs s WHERE s.job_id=j.id AND s.user_id=${add(userId ?? '00000000-0000-0000-0000-000000000000')})`,
    );
  const clause = where.join(' AND ');
  const count = await db.query<{ total: number }>(
    `SELECT count(*)::int total FROM jobs j WHERE ${clause}`,
    args,
  );
  const limit = add(f.pageSize),
    offset = add((f.page - 1) * f.pageSize);
  const rows = await db.query(
    `SELECT j.*,s.name source_name FROM jobs j JOIN sources s ON s.id=j.source_id WHERE ${clause} ORDER BY ${f.sort === 'salary' ? 'j.salary_min DESC NULLS LAST,' : ''}j.published_at DESC,j.id LIMIT ${limit} OFFSET ${offset}`,
    args,
  );
  return {
    items: rows.rows.map(publicJob),
    total: count.rows[0].total,
    page: f.page,
    pageSize: f.pageSize,
  };
}
