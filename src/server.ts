// Vercel picks the Fastify entrypoint by looking for a direct fastify import.
import 'fastify';
import { config } from './config.js';
import { openDB } from './db.js';
import { buildApp } from './build-app.js';
const c = config(),
  db = await openDB(c),
  app = await buildApp(db, c);
// Schema changes are an explicit CLI/deployment step, never a web-server privilege.
await db.query('SELECT version FROM schema_migrations LIMIT 1');
await app.listen({ port: c.port, host: c.host });
for (const signal of ['SIGINT', 'SIGTERM'])
  process.once(signal, async () => {
    await app.close();
    await db.close();
    process.exit(0);
  });
