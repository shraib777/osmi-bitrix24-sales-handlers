import { mkdirSync, chmodSync } from 'node:fs';
import { dirname } from 'node:path';

export async function openStore(filename) {
  const { DatabaseSync } = await import('node:sqlite');
  if (filename !== ':memory:') mkdirSync(dirname(filename), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(filename);
  if (filename !== ':memory:') chmodSync(filename, 0o600);
  db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS ops_records (kind TEXT NOT NULL, id TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY(kind,id));');
  const read = db.prepare('SELECT value FROM ops_records WHERE kind=? AND id=?');
  const all = db.prepare('SELECT value FROM ops_records WHERE kind=? ORDER BY id');
  const put = db.prepare('INSERT INTO ops_records(kind,id,value) VALUES(?,?,?) ON CONFLICT(kind,id) DO UPDATE SET value=excluded.value');
  let depth = 0;
  return {
    get(kind, id) { const row = read.get(kind, String(id)); return row ? JSON.parse(row.value) : null; },
    list(kind) { return all.all(kind).map(row => JSON.parse(row.value)); },
    put(kind, id, value) { put.run(kind, String(id), JSON.stringify(value)); return value; },
    transaction(fn) {
      if (depth) return fn();
      db.exec('BEGIN IMMEDIATE'); depth++;
      try { const result = fn(); if (result?.then) throw new Error('ASYNC_TRANSACTION_FORBIDDEN'); db.exec('COMMIT'); return result; }
      catch (error) { db.exec('ROLLBACK'); throw error; }
      finally { depth--; }
    },
    close() { db.close(); }
  };
}
