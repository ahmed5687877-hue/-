import { randomUUID } from 'node:crypto';
import { config } from './config.js';
import { openDB, migrate } from './db.js';
import { hashPassword } from './security.js';
import { seedDemo } from './demo.js';
import { syncAll, syncSource } from './importer.js';
import { jsearchProvider } from './jsearch.js';
import { z } from 'zod';
const command = process.argv[2];
const c = config();
if (command === 'migrate' && process.env.MIGRATION_DATABASE_URL)
  c.databaseUrl = process.env.MIGRATION_DATABASE_URL;
if (command === 'worker' && process.env.WORKER_DATABASE_URL)
  c.databaseUrl = process.env.WORKER_DATABASE_URL;
const db = await openDB(c);
try {
  if (command === 'jsearch') {
    if (!process.env.RAPIDAPI_KEY) throw new Error('RAPIDAPI_KEY is required');
    const result = await syncSource(db, jsearchProvider);
    console.log(JSON.stringify(result));
    if ('failed' in result) process.exitCode = 1;
  } else if (command === 'migrate') {
    await migrate(db);
    console.log('Migrations applied');
  } else if (command === 'seed') {
    if (c.production) throw new Error('Demo seed is disabled in production');
    await seedDemo(db);
    console.log('Demo jobs seeded');
  } else if (command === 'admin') {
    const b = z.object({ email: z.email(), password: z.string().min(14).max(128) }).parse({
      email: process.env.BOOTSTRAP_ADMIN_EMAIL,
      password: process.env.BOOTSTRAP_ADMIN_PASSWORD,
    });
    await db.query(
      "INSERT INTO users(id,email,name,password_hash,role) VALUES($1,$2,'مدير مسار',$3,'admin')",
      [randomUUID(), b.email.toLowerCase(), await hashPassword(b.password)],
    );
    console.log('Admin created. MFA enrollment is mandatory at first login.');
  } else if (command === 'worker') {
    if (c.dbMode === 'embedded')
      throw new Error(
        'Worker requires external PostgreSQL; embedded DB is single-process local development',
      );
    let stopping = false;
    for (const s of ['SIGINT', 'SIGTERM'])
      process.on(s, () => {
        stopping = true;
      });
    do {
      await syncAll(db, c);
      console.log(JSON.stringify({ event: 'sync_cycle_finished', sources: c.providers.length }));
      if (process.argv.includes('--once')) break;
      for (let i = 0; i < c.syncSeconds && !stopping; i++)
        await new Promise((r) => setTimeout(r, 1000));
    } while (!stopping);
  } else throw new Error('Use migrate, seed, admin, or worker');
} finally {
  await db.close();
}
