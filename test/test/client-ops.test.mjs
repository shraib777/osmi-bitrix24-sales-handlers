import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WorkingCalendar } from '../../src/src/client-ops/calendar.mjs';
import { openStore } from '../../src/src/client-ops/store.mjs';
import { OperationsEngine, drainOutbox, recoverInterrupted } from '../../src/src/client-ops/engine.mjs';

const calendar = new WorkingCalendar({ timeZone: 'Europe/Moscow', startHour: 10, endHour: 18 });
const at = (day, hour, minute = '00') => `2026-12-${day}T${hour}:${minute}:00+03:00`;
const fixture = async t => {
  const store = await openStore(':memory:'); t.after(() => store.close());
  let now = at('07', '11');
  const engine = new OperationsEngine(store, { ownerId: '1', calendar, now: () => new Date(now).toISOString() });
  return { store, engine, clock: value => { now = value; } };
};
const incoming = (extra = {}) => ({ source: 'telegram', accountId: 'bot1', id: 'm1', version: '1', requestId: 'r1', projectId: 'p1', channel: 'telegram', threadId: 'chat1', requiresAction: true, sourceRef: 'https://t.me/example/1', occurredAt: at('07', '11'), ...extra });
const assign = engine => engine.assignPM({ projectId: 'p1', pmId: '2', headId: '3', actorId: '1' });
const task = engine => engine.proposeAction({ kind: 'task.create', requestId: 'r1', params: { title: 'Send mockups', description: 'Agreed designs', responsibleId: '4', doneWhen: 'Materials sent with link' }, sources: ['telegram:m1'] });

test('working hours span nights, holidays, weekends and preserve fractional minute', () => {
  assert.equal(calendar.addMinutes(at('11', '17', '30'), 120), new Date(at('14', '11', '30')).toISOString());
  assert.equal(calendar.addMinutes('2026-12-11T17:59:30+03:00', 2), '2026-12-14T07:01:30.000Z');
  const holidays = new WorkingCalendar({ timeZone: 'Europe/Moscow', startHour: 10, endHour: 18, holidays: ['2026-12-08'] });
  assert.equal(holidays.addMinutes(at('07', '17'), 120), new Date(at('09', '11')).toISOString());
});

test('approved 2/3/4 hour cadence routes PM then head and ticks do not duplicate', async t => {
  const { engine, store } = await fixture(t); assign(engine); engine.incoming(incoming());
  engine.tick(at('07', '12', '59')); assert.equal(store.list('outbox').length, 0);
  engine.tick(at('07', '13')); engine.tick(at('07', '13'));
  let pending = store.list('outbox').filter(x => x.status === 'pending'); assert.equal(pending.length, 1); assert.equal(pending[0].recipientId, '2');
  const sent = []; const transport = async x => { sent.push(x); return { verified: true, id: 'm' + sent.length }; };
  await drainOutbox(engine, transport);
  engine.tick(at('07', '14')); await drainOutbox(engine, transport);
  engine.tick(at('07', '15')); await drainOutbox(engine, transport);
  assert.deepEqual(sent.map(x => [x.phase, x.recipientId]), [['first', '2'], ['repeat', '2'], ['head', '3']]);
  engine.tick(at('07', '17')); await drainOutbox(engine, transport); assert.equal(sent.length, 3);
  engine.tick(at('08', '10')); await drainOutbox(engine, transport);
  engine.tick(at('08', '16')); await drainOutbox(engine, transport); assert.equal(sent.length, 5);
});

test('repeated client ping and duplicate event do not restart response timer', async t => {
  const { engine, store } = await fixture(t); assign(engine);
  engine.incoming(incoming()); assert.equal(engine.incoming(incoming()).duplicate, true);
  engine.incoming(incoming({ id: 'm2', occurredAt: at('07', '12') }));
  assert.equal(store.get('request', 'r1').controlAt, new Date(at('07', '13')).toISOString());
  assert.throws(() => engine.incoming(incoming({ requiresAction: false })), /EVENT_VERSION_CONFLICT/);
});

test('visible postponement cancels old queued pings and preserves original due date', async t => {
  const { engine, store } = await fixture(t); assign(engine); engine.incoming(incoming()); engine.tick(at('07', '13'));
  engine.observedResponse(incoming({ id: 'reply1', clientVisible: true, result: 'postponed', occurredAt: at('07', '13', '15'), controlAt: at('08', '18'), controlBasis: 'internal_interpretation' }));
  const sent = []; await drainOutbox(engine, async x => { sent.push(x); return { verified: true }; });
  engine.tick(at('07', '16')); assert.equal(sent.length, 0);
  assert.equal(store.get('request', 'r1').history[0].previousControlAt, new Date(at('07', '13')).toISOString());
  assert.equal(store.get('request', 'r1').state, 'awaiting_result');
});

test('read receipt/internal draft cannot masquerade as observed client response', async t => {
  const { engine } = await fixture(t); assign(engine); engine.incoming(incoming());
  assert.throws(() => engine.observedResponse(incoming({ id: 'x', result: 'answered', clientVisible: false })), /OBSERVED_RESPONSE_REQUIRED/);
});

test('only owner assigns PM; missing PM holds operations and requests setup once', async t => {
  const { engine, store } = await fixture(t);
  assert.throws(() => engine.assignPM({ projectId: 'p1', pmId: '2', actorId: '3' }), /ONLY_OWNER/);
  engine.incoming(incoming()); engine.tick(at('07', '13')); engine.tick(at('07', '14'));
  assert.equal(store.list('outbox').length, 1); assert.equal(store.list('outbox')[0].recipientId, '1');
  assert.throws(() => task(engine), /PM_NOT_ASSIGNED/);
});

test('new incoming sales request belongs to Mikhail while project PM remains separate', async t => {
  const { engine, store } = await fixture(t);
  engine.incoming(incoming({ projectId: null }));
  assert.equal(store.get('request', 'r1').responsibleId, '1');
});

test('no task before PM OK; wrong actor rejected; duplicate approval executes once', async t => {
  const { engine, store } = await fixture(t); assign(engine); engine.incoming(incoming()); const action = task(engine);
  assert.equal(store.list('outbox').filter(x => x.kind === 'task.create').length, 0);
  assert.throws(() => engine.approve({ actionId: action.id, version: action.version, actorId: '1' }), /CURRENT_PM/);
  engine.approve({ actionId: action.id, version: action.version, actorId: '2' });
  engine.approve({ actionId: action.id, version: action.version, actorId: '2' });
  let tasks = 0;
  await drainOutbox(engine, async e => { if (e.kind === 'task.create') tasks++; return { verified: true, id: '42' }; });
  await drainOutbox(engine, async () => ({ verified: true }));
  assert.equal(tasks, 1); assert.equal(store.get('action', action.id).status, 'succeeded');
});

test('changed PM invalidates old confirmation before dispatch', async t => {
  const { engine, store } = await fixture(t); assign(engine); engine.incoming(incoming()); const a = task(engine);
  engine.approve({ actionId: a.id, version: a.version, actorId: '2' });
  engine.assignPM({ projectId: 'p1', pmId: '5', headId: '3', actorId: '1' });
  let tasks = 0; await drainOutbox(engine, async e => { if (e.kind === 'task.create') tasks++; return { verified: true }; });
  assert.equal(tasks, 0); assert.equal(store.get('outbox', `execute:${a.id}`).status, 'superseded');
});

test('revised draft supersedes previous exact approval', async t => {
  const { engine } = await fixture(t); assign(engine); engine.incoming(incoming()); const old = task(engine);
  engine.proposeAction({ kind: 'task.create', requestId: 'r1', params: { ...old.params, title: 'Revised task' }, sources: old.sources });
  assert.throws(() => engine.approve({ actionId: old.id, version: old.version, actorId: '2' }), /ACTION_STALE/);
});

test('ambiguous timeout holds execution; reporting retry never repeats task', async t => {
  const { engine, store } = await fixture(t); assign(engine); engine.incoming(incoming()); const a = task(engine);
  engine.approve({ actionId: a.id, version: a.version, actorId: '2' }); let attempts = 0;
  const transport = async e => { if (e.kind === 'task.create') { attempts++; throw new Error('timeout after remote write'); } return { verified: true }; };
  await drainOutbox(engine, transport); await drainOutbox(engine, transport);
  assert.equal(attempts, 1); assert.equal(store.get('action', a.id).status, 'unknown');
  assert.ok(store.list('outbox').some(e => e.purpose === 'result' && e.message.includes('не подтверждён')));
});

test('restart survives persisted data and freezes interrupted external action', async t => {
  const folder = mkdtempSync(join(tmpdir(), 'osmi-ops-')); t.after(() => rmSync(folder, { recursive: true, force: true }));
  let store = await openStore(join(folder, 'ops.sqlite'));
  let engine = new OperationsEngine(store, { ownerId: '1', calendar }); assign(engine); engine.incoming(incoming());
  const a = task(engine); engine.approve({ actionId: a.id, version: a.version, actorId: '2' });
  const e = store.get('outbox', `execute:${a.id}`); store.put('outbox', e.id, { ...e, status: 'running' }); store.close();
  store = await openStore(join(folder, 'ops.sqlite')); t.after(() => store.close());
  engine = new OperationsEngine(store, { ownerId: '1', calendar }); recoverInterrupted(engine);
  assert.equal(store.get('request', 'r1').id, 'r1'); assert.equal(store.get('action', a.id).status, 'unknown');
});

test('downtime coalesces obsolete pings instead of sending a burst', async t => {
  const { engine } = await fixture(t); assign(engine); engine.incoming(incoming());
  engine.tick(at('07', '13')); engine.tick(at('07', '15'));
  const sent = []; await drainOutbox(engine, async e => { sent.push(e); return { verified: true }; });
  assert.deepEqual(sent.map(e => e.phase).sort(), ['head', 'repeat']);
});
