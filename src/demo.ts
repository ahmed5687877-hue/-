import { readFile } from 'node:fs/promises';
import type { DB } from './db.js';
import { upsertJob } from './jobs.js';
export async function seedDemo(db: DB) {
  const data = JSON.parse(
    await readFile(new URL('../fixtures/jobs.json', import.meta.url), 'utf8'),
  );
  await db.transaction(async (tx) => {
    await tx.query(
      "INSERT INTO sources(id,name) VALUES('demo','بيانات مسار التجريبية') ON CONFLICT DO NOTHING",
    );
    for (const j of data) await upsertJob(tx, 'demo', j, true);
  });
}
