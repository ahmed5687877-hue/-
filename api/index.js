import { config } from '../build/config.js';
import { openDB } from '../build/db.js';
import { buildApp } from '../build/build-app.js';

let startup;
async function initialize() {
  const c = config();
  const db = await openDB(c);
  try {
    await db.query('SELECT version FROM schema_migrations LIMIT 1');
    const app = await buildApp(db, c);
    await app.ready();
    return app;
  } catch (error) {
    await db.close();
    throw error;
  }
}

export default async function handler(request, response) {
  try {
    startup ??= initialize().catch((error) => {
      startup = undefined;
      throw error;
    });
    const app = await startup;
    app.server.emit('request', request, response);
  } catch (error) {
    console.error({ event: 'startup_failed', code: error.code ?? 'INITIALIZATION_FAILED' });
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('Content-Type', 'application/json; charset=utf-8');
    response.statusCode = 503;
    response.end(JSON.stringify({ message: 'الخدمة غير متاحة مؤقتًا؛ حاول لاحقًا' }));
  }
}
