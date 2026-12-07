import test from 'node:test';
import assert from 'node:assert/strict';
import { openStore } from '../../src/src/client-ops/store.mjs';
import { TolkReadAPI, collectTolk, collectDocumentChannel } from '../../src/src/client-ops/sources.mjs';

test('Tolk adapter cannot disclose its token through a redirect or foreign host', async () => {
  assert.throws(() => new TolkReadAPI({ baseUrl: 'http://osmi.ktalk.ru', token: 'secret' }), /CONFIGURATION_INVALID/);
  assert.throws(() => new TolkReadAPI({ baseUrl: 'https://evil.example', token: 'secret' }), /CONFIGURATION_INVALID/);
  let url, options;
  const api = new TolkReadAPI({ baseUrl: 'https://osmi.ktalk.ru', token: 'secret', fetchImpl: async (u, o) => { url = String(u); options = o; return { ok: true, json: async () => ({ entities: [] }) }; } });
  await assert.rejects(api.read('https://evil.example/token'), /TARGET_FORBIDDEN/);
  await api.recordings('next');
  assert.equal(new URL(url).searchParams.has('maxParticipantCount'), false);
  assert.equal(new URL(url).searchParams.get('pageTokenString'), 'next');
  assert.equal(options.redirect, 'error');
});

test('meeting collector retains actual participant ACL and never sends summaries', async t => {
  const store = await openStore(':memory:'); t.after(() => store.close());
  const api = { recordings: async () => ({ entities: [{ key: 'r1', title: 'Meeting', participants: [{ isAnonymous: false, userInfo: { email: 'A@OSMI.EXAMPLE' } }, { isAnonymous: true, anonymousName: 'Client' }] }], nextPageToken: 'next' }), artifacts: async () => ({ transcriptionV2: { tracks: [{ phrases: [] }] }, protocolV2: { text: 'protocol' } }) };
  const result = await collectTolk(store, api);
  assert.equal(result.morePages, true);
  const meeting = store.get('sourceInbox', 'tolk:r1');
  assert.equal(meeting.state, 'pending_processing');
  assert.equal(meeting.acl.actualParticipants[0].email, 'a@osmi.example');
  assert.equal(meeting.acl.unresolvedAttendees, 1);
  assert.equal(store.list('outbox').length, 0);
});

test('meeting artifacts not ready are retried independently of the newest page', async t => {
  const store = await openStore(':memory:'); t.after(() => store.close()); let ready = false, newer = false;
  const api = { recordings: async () => ({ entities: newer ? [] : [{ key: 'r1', participants: [] }] }), artifacts: async () => ready ? { transcriptionV2: { tracks: [{}] } } : { status: 'inProgress' } };
  await collectTolk(store, api); assert.equal(store.get('sourceInbox', 'tolk:r1').state, 'pending_artifacts');
  ready = true; newer = true; await collectTolk(store, api);
  assert.equal(store.get('sourceInbox', 'tolk:r1').state, 'pending_processing');
});

test('document publications deduplicate unchanged records but retain edited versions', async t => {
  const store = await openStore(':memory:'); t.after(() => store.close()); let text = 'Подписан', calls = [];
  const api = { call: async (method, p) => { calls.push({ method, p }); return { messages: p.FIRST_ID ? [] : [{ id: 1, date: '2026-12-07', author_id: 1, text }], files: [] }; } };
  await collectDocumentChannel(store, api); await collectDocumentChannel(store, api);
  assert.equal(store.list('sourceInbox').length, 1);
  text = 'Аннулирован'; await collectDocumentChannel(store, api);
  assert.equal(store.list('sourceInbox').length, 2);
  assert.ok(calls.every(c => c.method === 'im.dialog.messages.get' && c.p.DIALOG_ID === 'chat49101'));
  assert.equal(store.list('outbox').length, 0);
});

test('bounded document catch-up never jumps cursor to the latest overlap', async t => {
  const store = await openStore(':memory:'); t.after(() => store.close());
  store.put('sourceCursor', 'b24-documents:chat49101', { lastId: 10 });
  const api = { call: async (_method, p) => ({ messages: [{ id: p.FIRST_ID ? 20 : 100, text: 'Doc' }] }) };
  assert.equal((await collectDocumentChannel(store, api, { maxPages: 1 })).state, 'catchup_pending');
  assert.equal(store.get('sourceCursor', 'b24-documents:chat49101').lastId, 20);
  await assert.rejects(collectDocumentChannel(store, api, { dialogId: 'chat9' }), /SOURCE_NOT_APPROVED/);
});
