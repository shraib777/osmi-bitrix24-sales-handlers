import test from 'node:test';
import assert from 'node:assert/strict';
import { openStore } from '../../src/src/client-ops/store.mjs';
import { parseTolkNative, materializeNativeMeetings } from '../../src/src/client-ops/tolk-native.mjs';
import { collectTolk } from '../../src/src/client-ops/sources.mjs';
const chunk = (type, content) => ({ type, timestamp: 0, version: 4, hiddenStatus: null, text: JSON.stringify(content) });
const artifacts = () => ({ shortSummaryV2: { status: 'success', summaryId: 's1', hidden: false, chunks: [chunk('briefsummaryWithHighlights', { headline: 'Макеты', summary: 'Обсудили отправку макетов.' })] }, protocolV2: { status: 'success', summaryId: 'p1', hidden: false, chunks: [chunk('protocolSum', { title: 'Коротко о встрече', content: 'Обсудили макеты.' }), chunk('protocolNextSteps', { title: 'Следующие шаги', tasks: [{ task: 'Отправить макеты', responsible: 'Анна', deadline: 'завтра утром' }] })] } });

test('native Tolk protocol retains provider tasks and deadlines without inventing user IDs or approved tasks', () => {
  const parsed = parseTolkNative(artifacts());
  assert.equal(parsed.state, 'native_meeting_ready_context_pending'); assert.equal(parsed.provider, 'kontur_tolk');
  assert.deepEqual(parsed.nextSteps, [{ text: 'Отправить макеты', responsibleName: 'Анна', deadlineText: 'завтра утром', source: 'kontur_tolk_protocol', confirmedByPM: false }]);
  assert.equal(parsed.sourceGeneratedNotIndependentlyVerified, true);
});

test('in-progress or hidden native artifacts are not treated as deliverable meeting summaries', () => {
  const pending = artifacts(); pending.protocolV2.status = 'inProgress'; assert.equal(parseTolkNative(pending).state, 'native_results_pending');
  const hidden = artifacts(); hidden.protocolV2.hidden = true; assert.equal(parseTolkNative(hidden).state, 'native_meeting_restricted');
});

test('ready native outputs are copied without transcript loading, model calls, notifications or CRM effects', async t => {
  const store = await openStore(':memory:'); t.after(() => store.close());
  const acl = { actualParticipants: [{ email: 'participant@example.org' }] };
  store.put('sourceInbox', 'tolk:r1', { id: 'tolk:r1', sourceId: 'r1', source: 'kontur_tolk', sourceVersion: '1', state: 'pending_processing', acl, data: { recording: { title: 'Тестовая встреча' }, artifacts: { ...artifacts(), transcriptionV2: { tracks: [{ text: 'x'.repeat(2_000_000) }] } } } });
  assert.equal(materializeNativeMeetings(store).ready, 1);
  assert.equal(materializeNativeMeetings(store).ready, 0);
  const saved = store.list('nativeMeeting')[0]; assert.deepEqual(saved.acl, acl); assert.equal(saved.deliveredToParticipants, false); assert.equal(saved.appliedToCRM, false);
  assert.equal(store.list('sourceAnalysis').length, 0); assert.equal(store.list('outbox').length, 0); assert.equal(store.get('modelBudgetTotal', 'all'), null);
  assert.equal(JSON.stringify(saved).includes('xxxx'), false);
  assert.equal(store.get('sourceInbox', 'tolk:r1').data.artifacts.transcriptionV2.tracks[0].text.length, 2_000_000);
});

test('historical scan also collects the latest meeting without waiting for all history pages', async t => {
  const store = await openStore(':memory:'); t.after(() => store.close());
  store.put('sourceCursor', 'tolk', { pageToken: 'old-page' });
  const api = { recordings: async token => ({ entities: [{ key: token ? 'old' : 'new' }] }), artifacts: async () => ({ ...artifacts(), transcriptionV2: { tracks: [{}] } }) };
  assert.equal((await collectTolk(store, api)).latestOverlapChecked, true);
  assert.equal(store.sourceMetadata().length, 2); assert.equal(materializeNativeMeetings(store).ready, 2);
});
