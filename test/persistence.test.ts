import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, chmod, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { config } from '../src/config.js';
import { openDB, type DB } from '../src/db.js';

test('embedded database retains data after reopening Windows read-only directories', async () => {
  const temporaryRoot = path.resolve(tmpdir());
  const directory = await mkdtemp(path.join(temporaryRoot, 'masar-persistence-'));
  const c = config({
    APP_SECRET: 'b'.repeat(64),
    DB_MODE: 'embedded',
    DB_PATH: directory,
    APP_ORIGIN: 'http://127.0.0.1:4174',
    NODE_ENV: 'test',
  });
  let db: DB | undefined;
  try {
    db = await openDB(c);
    await db.exec('CREATE TABLE persistence_probe (value text NOT NULL)');
    await db.query('INSERT INTO persistence_probe(value) VALUES ($1)', ['مسار محفوظ']);
    await db.close();
    db = undefined;
    if (process.platform === 'win32') {
      // Reproduce OneDrive's directory attribute without changing file permissions.
      async function markDirectories(root: string): Promise<void> {
        for (const entry of await readdir(root, { withFileTypes: true })) {
          if (entry.isDirectory() && !entry.isSymbolicLink()) {
            await markDirectories(path.join(root, entry.name));
          }
        }
        await chmod(root, 0o555);
      }
      await markDirectories(directory);
    }
    db = await openDB(c);
    assert.deepEqual((await db.query('SELECT value FROM persistence_probe')).rows, [
      { value: 'مسار محفوظ' },
    ]);
  } finally {
    await db?.close();
    // Only remove the unique test directory that this test created under the OS temp root.
    assert.equal(path.dirname(path.resolve(directory)), temporaryRoot);
    assert.ok(path.basename(directory).startsWith('masar-persistence-'));
    await rm(directory, { recursive: true, force: true });
  }
});
