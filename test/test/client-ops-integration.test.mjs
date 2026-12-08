import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { once } from 'node:events';
import { mountClientOpsSafely } from '../../src/src/client-ops/routes.mjs';
import { processBotEvent, pollBot } from '../../src/src/client-ops/bot.mjs';
import { OpsBitrixAPI } from '../../src/src/client-ops/bitrix.mjs';
import { assertRpaWriteAllowed } from '../../src/src/client-ops/rpa-policy.mjs';

const token = 'x'.repeat(40);
async function setup(t, overrides = {}) {
  const app = express(); app.use(express.json());
  const ops = await mountClientOpsSafely(app, { env: { CLIENT_OPS_ENABLED: 'true', CLIENT_OPS_MODE: 'observe', CLIENT_OPS_OWNER_ID: '1', CLIENT_OPS_DB_PATH: ':memory:', CLIENT_OPS_INGRESS_TOKEN: token, CLIENT_OPS_CALENDAR_JSON: JSON.stringify({ timeZone: 'Europe/Moscow', startHour: 10, endHour: 18 }), ...overrides } });
  const server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(async () => { await ops.stop(); await new Promise(resolve => server.close(resolve)); });
  return { ...ops, base: `http://127.0.0.1:${server.address().port}` };
}
const event = { type: 'incoming', event: { source: 'gmail', accountId: 'inbox', id: 'm1', version: '1', requestId: 'r1', projectId: '10', requiresAction: true, sourceRef: 'gmail:m1', channel: 'gmail', threadId: 'thread1', occurredAt: '2026-12-07T08:00:00Z' } };
const botEvent = (id, userId, text, extra = {}) => ({ eventId: id, type: 'ONIMBOTV2MESSAGEADD', data: { bot: { id: 100 }, user: { id: userId, bot: false, extranet: false }, message: { authorId: userId, text }, chat: { type: 'private' }, ...extra } });

test('authenticated normalized ingress; forged HTTP actor has no command endpoint', async t => {
  const ops = await setup(t);
  let res = await fetch(ops.base + '/client-ops/v1/events', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(event) });
  assert.equal(res.status, 403);
  res = await fetch(ops.base + '/client-ops/v1/events', { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify(event) });
  assert.equal(res.status, 200); assert.equal((await res.json()).result.requestId, 'r1');
  res = await fetch(ops.base + '/client-ops/v1/approve', { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: '{}' });
  assert.equal(res.status, 404);
});

test('operator status requires authentication and exposes no credentials', async t => {
  const ops = await setup(t);
  assert.equal((await fetch(ops.base + '/client-ops/v1/status')).status, 403);
  const response = await fetch(ops.base + '/client-ops/v1/status', { headers: { authorization: `Bearer ${token}` } });
  const data = await response.json();
  assert.equal(data.rpaUsed, false); assert.ok(data.installationId); assert.ok(data.processId);
  assert.equal(JSON.stringify(data).includes(token), false);
  assert.equal(data.googleAccounts, 0);
  assert.equal((await fetch(ops.base + '/client-ops/v1/google/probe', { method: 'POST' })).status, 403);
  assert.equal((await fetch(ops.base + '/client-ops/v1/google/sender/probe', { method: 'POST' })).status, 403);
  assert.equal((await fetch(ops.base + '/client-ops/v1/google/availability', { method: 'POST' })).status, 403);
  const probe = await fetch(ops.base + '/client-ops/v1/google/probe', { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ account: 'stranger@osmi.example' }) });
  assert.equal(probe.status, 400);
  assert.equal((await probe.json()).code, 'GOOGLE_ACCOUNT_NOT_CONNECTED');
  assert.equal((await fetch(ops.base + '/client-ops/v1/analysis/diagnostics')).status, 403);
  assert.equal((await fetch(ops.base + '/client-ops/v1/crm/queue')).status,403);
  assert.equal((await fetch(ops.base + '/client-ops/v1/crm/preview',{method:'POST'})).status,403);
  ops.engine.store.put('rejectedAnalysis', 'test', { id: 'test', code: 'MODEL_EVIDENCE_INVALID', diagnostics: [{ kind: 'facts', index: 0, quoteLength: 10, literalMatch: false, normalizedMatch: false }], value: { private: 'DO_NOT_EXPOSE_SOURCE_TEXT' }, acl: { private: true } });
  const diagnostics = await (await fetch(ops.base + '/client-ops/v1/analysis/diagnostics', { headers: { authorization: `Bearer ${token}` } })).json();
  assert.equal(diagnostics.rejected.length, 1);
  assert.equal(JSON.stringify(diagnostics).includes('DO_NOT_EXPOSE_SOURCE_TEXT'), false);
});

test('group message or forged identity cannot appoint PM; real owner private command can', async t => {
  const { engine } = await setup(t);
  processBotEvent(engine, botEvent(1, 1, '/pm 10 2 3', { chat: { type: 'chat' } }), { botId: 100 });
  processBotEvent(engine, botEvent(2, 1, '/pm 10 2 3', { message: { authorId: 2, text: '/pm 10 2 3' } }), { botId: 100 });
  processBotEvent(engine, botEvent(3, 5, '/pm 10 2 3'), { botId: 100 });
  assert.equal(engine.store.get('pm', '10'), null);
  processBotEvent(engine, botEvent(4, 1, '/pm 10 2 3'), { botId: 100 });
  processBotEvent(engine, botEvent(4, 1, '/pm 10 2 3'), { botId: 100 });
  assert.equal(engine.store.get('pm', '10').version, 1);
});

test('fetch cursor only advances after durable event batch, replays are deduplicated', async t => {
  const { engine } = await setup(t); const e = botEvent(1, 1, '/pm 10 2 3');
  await pollBot(engine, { events: async () => ({ events: [e], nextOffset: 2 }) }, { botId: 100 });
  await pollBot(engine, { events: async () => ({ events: [e], nextOffset: 2 }) }, { botId: 100 });
  assert.equal(engine.store.get('cursor', 'work-bot').offset, 2);
  assert.equal(engine.store.get('pm', '10').version, 1);
});

test('observe mode prevents approval from executing business action', async t => {
  const { engine } = await setup(t); engine.assignPM({ projectId: '10', pmId: '2', headId: '3', actorId: '1' }); engine.incoming(event.event);
  const a = engine.proposeAction({ kind: 'task.create', requestId: 'r1', params: { title: 'Send', description: 'Materials', doneWhen: 'Sent', responsibleId: '2' }, sources: ['gmail:m1'] });
  processBotEvent(engine, botEvent(1, 2, `/approve ${a.id}`), { botId: 100, live: false });
  assert.equal(engine.store.get('action', a.id).status, 'awaiting_approval');
});

test('live mode will not initialize on an unconfirmed ephemeral database', async t => {
  const ops = await setup(t, { CLIENT_OPS_MODE: 'live' }); assert.equal(ops.engine, undefined);
  assert.equal((await fetch(ops.base + '/client-ops/health')).status, 404);
});

test('B24 private delivery uses bot identity and verifies returned message ID', async () => {
  let captured;
  const api = new OpsBitrixAPI({ webhookUrl: 'https://test.bitrix24.ru/rest/1/not-a-real-key/', botId: 100, botToken: 'test-token', fetchImpl: async (url, opts) => { captured = { url, body: JSON.parse(opts.body) }; return { ok: true, json: async () => ({ result: { id: 42 } }) }; } });
  const result = await api.transport({ kind: 'notify', recipientId: '2', message: 'Draft ready' });
  assert.match(captured.url, /imbot\.v2\.Chat\.Message\.send/); assert.equal(captured.body.dialogId, '2'); assert.equal(captured.body.botId, 100); assert.equal(result.verified, true);
});

test('remote task write is not retried if the response times out', async () => {
  let calls = 0;
  const api = new OpsBitrixAPI({ webhookUrl: 'https://test.bitrix24.ru/rest/1/not-a-real-key/', botId: 100, botToken: 'test-token', fetchImpl: async () => { calls++; throw new Error('timeout'); } });
  await assert.rejects(() => api.transport({ kind: 'task.create', projectId: '10', params: { title: 'Send', description: 'Material', doneWhen: 'Sent', responsibleId: '2' } }));
  assert.equal(calls, 1);
});

test('existing RPA processes cannot be mutated, including fields, stages and cards', () => {
  for (const [method, params] of [
    ['rpa.type.update', { id: 57 }], ['rpa.stage.add', { fields: { typeId: 57 } }],
    ['rpa.item.update', { typeId: 57, id: 1 }], ['rpa.fields.setSettings', { typeId: 57 }],
    ['rpa.stage.update', { id: 123, fields: { typeId: 999 } }], ['rpa.type.add', { fields: {} }]
  ]) assert.throws(() => assertRpaWriteAllowed(method, params, ['999']), /EXISTING_RPA_WRITE_FORBIDDEN/);
  assert.doesNotThrow(() => assertRpaWriteAllowed('rpa.item.add', { typeId: 999 }, ['999']));
  assert.doesNotThrow(() => assertRpaWriteAllowed('rpa.type.get', { id: 57 }));
});

test('RPA protection rejects forbidden write before any network call', async () => {
  let calls = 0;
  const api = new OpsBitrixAPI({ webhookUrl: 'https://test.bitrix24.ru/rest/1/not-a-real-key/', botId: 100, botToken: 'test-token', fetchImpl: async () => { calls++; } });
  await assert.rejects(() => api.call('rpa.item.update', { typeId: 57, id: 1 }), /EXISTING_RPA_WRITE_FORBIDDEN/);
  assert.equal(calls, 0);
});
