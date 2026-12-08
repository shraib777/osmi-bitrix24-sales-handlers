import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { encodeSource, decodeSource } from '../../src/src/client-ops/source-storage.mjs';
import { openStore } from '../../src/src/client-ops/store.mjs';

const meeting = id => ({ id, source: 'kontur_tolk', sourceId: id.slice(5), sourceVersion: 'unchanged-version', state: 'pending_processing', data: { recording: { key: id.slice(5), participants: [] }, artifacts: { transcriptionV2: { tracks: [{ phrases: Array.from({length: 1000}, (_,i) => ({ timestamp: i, text: 'Текст встречи — пробелы, переносы\nи русский язык. '.repeat(5) })) }] }, shortSummaryV2: { ready: true }, protocolV2: { original: 'Срок и ответственный' } } }, acl: { actualParticipants: [] } });

test('lossless transcript storage preserves complete source and native SQL view after restart', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'osmi-storage-')); t.after(() => rmSync(dir, {recursive:true,force:true}));
  const path = join(dir,'state.sqlite'), row = meeting('tolk:one');
  const packed = encodeSource(row);
  assert.ok(Buffer.byteLength(JSON.stringify(packed)) < Buffer.byteLength(JSON.stringify(row)) / 5);
  assert.deepEqual(decodeSource(packed), row);
  assert.deepEqual(encodeSource(packed), packed);
  let store = await openStore(path); store.put('sourceInbox',row.id,row);
  assert.deepEqual(store.get('sourceInbox',row.id),row);
  assert.deepEqual(store.tolkNative(row.id).protocolV2, row.data.artifacts.protocolV2);
  assert.equal(store.sourceMetadata(row.id).data,undefined);
  const bytes = store.sourcePayloadBytes(); store.close(); store = await openStore(path); t.after(()=>store.close());
  assert.deepEqual(store.get('sourceInbox',row.id),row); assert.equal(store.sourcePayloadBytes(),bytes);
  store.patchSource(row.id,{state:'native_meeting_ready_context_pending'});
  assert.equal(store.get('sourceInbox',row.id).data.artifacts.transcriptionV2.tracks[0].phrases.length,1000);
});

test('legacy compaction resumes in bounded binary order without changing ACL or source versions', async t => {
  const dir=mkdtempSync(join(tmpdir(),'osmi-legacy-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));const path=join(dir,'state.sqlite');
  let store=await openStore(path);store.close();
  const db=new DatabaseSync(path), put=db.prepare('INSERT INTO ops_records(kind,id,value) VALUES(?,?,?)');
  const rows=['tolk:A','tolk:Z','tolk:a','tolk:z'].map(meeting);
  for(const row of rows)put.run('sourceInbox',row.id,JSON.stringify(row));db.close();
  store=await openStore(path);const before=store.sourcePayloadBytes();
  assert.equal(store.compactSources({limit:2}).checked,2);store.close();
  store=await openStore(path);t.after(()=>store.close());
  assert.equal(store.compactSources({limit:2}).checked,2);assert.equal(store.compactSources().checked,0);
  assert.ok(store.sourcePayloadBytes()<before/5);assert.equal(store.get('storageCompaction','tolk').migrated,4);
  for(const row of rows)assert.deepEqual(store.get('sourceInbox',row.id),row);
  assert.throws(()=>store.transaction(()=>{store.patchSource(rows[0].id,{state:'changed'});throw Error('rollback');}),/rollback/);
  assert.equal(store.sourceMetadata(rows[0].id).state,rows[0].state);
});

test('corrupt compressed transcripts fail closed without losing the stored protocol',()=>{
  const packed=encodeSource(meeting('tolk:r'));packed.data.artifacts.transcriptionV2.sha256='bad';
  assert.throws(()=>decodeSource(packed),/SOURCE_STORAGE_INTEGRITY_FAILED/);
  assert.equal(packed.data.artifacts.protocolV2.original,'Срок и ответственный');
});
