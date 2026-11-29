import test from 'node:test';
import assert from 'node:assert/strict';
import { mapJSearch, jsearchProvider } from '../src/jsearch.js';
import { safeFetch } from '../src/importer.js';
const listing = {
  job_id: 'stable-job',
  job_title: 'Developer',
  employer_name: 'Example',
  job_country: 'SA',
  job_city: 'Riyadh',
  job_description: 'Develop accessible web applications.',
  job_apply_link: 'https://example.com/jobs/1',
  job_posted_at_datetime_utc: '2026-11-29T00:00:00.000Z',
  job_min_salary: 100000,
  job_salary_period: 'YEAR',
};
test('JSearch preserves source details without inventing salary or requirements', () => {
  const job = mapJSearch({ status: 'OK', data: { jobs: [listing] } }).jobs[0]!;
  assert.equal(job.city, 'الرياض');
  assert.equal(job.salaryMin, null);
  assert.equal(job.experience, null);
  assert.equal(job.contract, 'غير محدد');
  assert.equal(
    job.externalId,
    mapJSearch({ status: 'OK', data: { jobs: [listing] } }).jobs[0]!.externalId,
  );
});
test('JSearch rejects foreign jobs, unsafe links and incomplete responses', () => {
  const jobs = mapJSearch({
    status: 'OK',
    data: {
      jobs: [
        { ...listing, job_country: 'US' },
        { ...listing, job_apply_link: 'javascript:alert(1)' },
        { ...listing, job_posted_at_datetime_utc: undefined },
      ],
    },
  }).jobs;
  assert.deepEqual(jobs, [null, null, null]);
  assert.throws(() => mapJSearch({ status: 'ERROR', data: [] }));
});
test('RapidAPI credentials cannot be sent to a different origin or multiple pages', async () => {
  await assert.rejects(
    safeFetch({ ...jsearchProvider, url: 'https://example.com/search-v2?num_pages=1' }),
    /SOURCE_URL_REJECTED/,
  );
  await assert.rejects(
    safeFetch({
      ...jsearchProvider,
      url: jsearchProvider.url.replace('num_pages=1', 'num_pages=20'),
    }),
    /SOURCE_URL_REJECTED/,
  );
});
