import { mkdirSync, chmodSync } from 'node:fs';
import { dirname } from 'node:path';
import { encodeSource, decodeSource } from './source-storage.mjs';

export async function openStore(filename) {
  const { DatabaseSync } = await import('node:sqlite');
  if (filename !== ':memory:') mkdirSync(dirname(filename), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(filename);
  if (filename !== ':memory:') chmodSync(filename, 0o600);
  db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS ops_records (kind TEXT NOT NULL, id TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY(kind,id));');
  const read = db.prepare('SELECT value FROM ops_records WHERE kind=? AND id=?');
  const all = db.prepare('SELECT value FROM ops_records WHERE kind=? ORDER BY id');
  const count = db.prepare('SELECT count(*) AS total FROM ops_records WHERE kind=?');
  const put = db.prepare('INSERT INTO ops_records(kind,id,value) VALUES(?,?,?) ON CONFLICT(kind,id) DO UPDATE SET value=excluded.value');
  const sourceMetas = db.prepare("SELECT json_remove(value, '$.data') AS value, length(CAST(value AS BLOB)) AS bytes, json_extract(value,'$.data.recording') AS recording FROM ops_records WHERE kind='sourceInbox' ORDER BY id");
  const patchSource = db.prepare("UPDATE ops_records SET value=json_patch(value, ?) WHERE kind='sourceInbox' AND id=?");
  const sourceBytes = db.prepare("SELECT length(CAST(value AS BLOB)) AS bytes FROM ops_records WHERE kind='sourceInbox' AND id=?");
  const nativeTolk = db.prepare("SELECT json_object('recording',json_extract(value,'$.data.recording'),'shortSummaryV2',json_extract(value,'$.data.artifacts.shortSummaryV2'),'protocolV2',json_extract(value,'$.data.artifacts.protocolV2')) AS value FROM ops_records WHERE kind='sourceInbox' AND id=?");
  const recordingMetadata = recording => recording ? { title: recording.title, createdDate: recording.createdDate, participants: (recording.participants || []).map(p => ({ isAnonymous: p.isAnonymous, anonymousName: p.anonymousName, userInfo: p.userInfo ? { key: p.userInfo.key, firstname: p.userInfo.firstname, surname: p.userInfo.surname } : null })) } : undefined;
  let sourceCache = new Map();
  // One cold scan; every subsequent status/identity/queue scan reads compact metadata.
  for (const row of sourceMetas.iterate()) sourceCache.set(JSON.parse(row.value).id, { ...JSON.parse(row.value), serializedBytes: row.bytes, ...(row.recording ? { recording: recordingMetadata(JSON.parse(row.recording)) } : {}) });
  let depth = 0;
  const store = {
    get(kind, id) { const row = read.get(kind, String(id)); if (!row) return null; const value = JSON.parse(row.value); return kind === 'sourceInbox' ? decodeSource(value) : value; },
    list(kind) { return all.all(kind).map(row => kind === 'sourceInbox' ? decodeSource(JSON.parse(row.value)) : JSON.parse(row.value)); },
    count(kind) { return count.get(kind).total; },
    sourceMetadata(id) { return id === undefined ? [...sourceCache.values()].map(v => structuredClone(v)) : structuredClone(sourceCache.get(String(id)) || null); },
    sourcePayloadBytes() { let bytes = 0; for (const meta of sourceCache.values()) bytes += meta.serializedBytes || 0; return bytes; },
    patchSource(id, changes) {
      patchSource.run(JSON.stringify(changes), String(id));
      const old = sourceCache.get(String(id));
      if (old) { const next = { ...old, ...structuredClone(changes), serializedBytes: sourceBytes.get(String(id)).bytes }; for (const [k,v] of Object.entries(changes)) if (v === null) delete next[k]; sourceCache.set(String(id), next); }
    },
    tolkNative(id) { const row = nativeTolk.get(String(id)); return row ? JSON.parse(row.value) : null; },
    put(kind, id, value) {
      const json = JSON.stringify(kind === 'sourceInbox' ? encodeSource(value) : value); put.run(kind, String(id), json);
      if (kind === 'sourceInbox') { const { data, ...meta } = value; sourceCache.set(String(id), { ...structuredClone(meta), serializedBytes: Buffer.byteLength(json), ...(data?.recording ? { recording: recordingMetadata(data.recording) } : {}) }); }
      return value;
    },
    transaction(fn) {
      if (depth) return fn();
      db.exec('BEGIN IMMEDIATE'); depth++; const sourceBefore = new Map(sourceCache);
      try { const result = fn(); if (result?.then) throw new Error('ASYNC_TRANSACTION_FORBIDDEN'); db.exec('COMMIT'); return result; }
      catch (error) { db.exec('ROLLBACK'); sourceCache = sourceBefore; throw error; }
      finally { depth--; }
    },
    compactSources({ limit = 10 } = {}) {
      const previous = store.get('storageCompaction', 'tolk') || {};
      const batch = [...sourceCache.values()].filter(row => row.source === 'kontur_tolk' && row.id > (previous.afterId || '')).sort((a,b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0).slice(0, limit);
      // Each write commits separately, so a restart resumes without redoing the
      // archive or retaining all transcript bodies in memory.
      let savedBytes = 0;
      for (const meta of batch) {
        const row = store.get('sourceInbox', meta.id);
        store.put('sourceInbox', meta.id, row);
        savedBytes += Math.max(0, meta.serializedBytes - sourceCache.get(meta.id).serializedBytes);
        store.put('storageCompaction', 'tolk', { afterId: meta.id, migrated: (previous.migrated || 0) + batch.indexOf(meta) + 1, savedBytes: (previous.savedBytes || 0) + savedBytes });
      }
      if (batch.length) db.exec('PRAGMA wal_checkpoint(PASSIVE)');
      return { checked: batch.length, savedBytes };
    },
    close() { db.close(); }
  };
  return store;
}
