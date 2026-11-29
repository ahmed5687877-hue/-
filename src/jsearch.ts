import { createHash } from 'node:crypto';
import { z } from 'zod';
import { jobSchema } from './jobs.js';
import type { Provider } from './config.js';

// Exactly one page per explicit run. No automatic retries or paid-plan activation.
export const jsearchProvider: Provider = {
  id: 'jsearch',
  name: 'JSearch عبر RapidAPI',
  kind: 'jsearch',
  tokenEnv: 'RAPIDAPI_KEY',
  url: 'https://jsearch.p.rapidapi.com/search-v2?query=jobs%20in%20Saudi%20Arabia&country=sa&language=ar&num_pages=1&date_posted=month',
};
const cities: Record<string, string> = {
  riyadh: 'الرياض',
  jeddah: 'جدة',
  dammam: 'الدمام',
  mecca: 'مكة المكرمة',
  makkah: 'مكة المكرمة',
  khobar: 'الخبر',
  'al khobar': 'الخبر',
  medina: 'المدينة المنورة',
};
const plain = (s: string) => s.replace(/[<>\u0000-\u0008]/g, ' ').trim();
const row = z.object({
  job_id: z.string().min(1).max(4000),
  job_title: z.string(),
  employer_name: z.string(),
  job_country: z.string(),
  job_city: z.string().nullable().optional(),
  job_description: z.string(),
  job_apply_link: z.string(),
  job_posted_at_datetime_utc: z.string(),
  job_is_remote: z.boolean().optional(),
});
export function mapJSearch(payload: unknown) {
  const response = z
    .object({ status: z.literal('OK'), data: z.object({ jobs: z.array(z.unknown()).max(20) }) })
    .parse(payload);
  return {
    jobs: response.data.jobs.map((value) => {
      const parsed = row.safeParse(value);
      if (!parsed.success || parsed.data.job_country.toUpperCase() !== 'SA') return null;
      const j = parsed.data;
      const result = jobSchema.safeParse({
        externalId: createHash('sha256').update(j.job_id).digest('hex'),
        title: plain(j.job_title),
        company: plain(j.employer_name),
        country: 'SA',
        city: j.job_city ? (cities[j.job_city.toLowerCase()] ?? plain(j.job_city)) : 'غير محدد',
        mode: j.job_is_remote === true ? 'عن بُعد' : 'غير محدد',
        contract: 'غير محدد',
        education: 'غير محدد',
        experience: null,
        salaryMin: null,
        salaryMax: null,
        description: plain(j.job_description),
        skills: [],
        category: '',
        applyUrl: j.job_apply_link,
        publishedAt: j.job_posted_at_datetime_utc,
        expiresAt: null,
      });
      return result.success ? result.data : null;
    }),
  };
}
