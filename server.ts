// Vercel's Fastify detection checks root entrypoints before src/app.ts (which only
// exports buildApp), so this pins the deployment to the real server bootstrap.
import './src/server.js';
