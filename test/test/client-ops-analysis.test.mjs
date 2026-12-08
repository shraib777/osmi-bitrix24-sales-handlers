import test from 'node:test';
import assert from 'node:assert/strict';
import { openStore } from '../../src/src/client-ops/store.mjs';
import { OpenAIAnalysis, sourceText, processSources, recoverAnalysis } from '../../src/src/client-ops/analysis.mjs';

const result = () => ({ category: 'project', summary: 'Запрошены макеты.', facts: [], commitments: [{ action: 'прислать макеты', person: 'PM', timeExpression: 'завтра утром', tentative: true, quote: 'Постараюсь прислать макеты завтра утром' }], openQuestions: [], requiresContext: true });
const text = 'Постараюсь прислать макеты завтра утром';
const row = { id: 'm1', source: 'bitrix_documents', sourceId: '1', sourceVersion: 'v1', data: { message: { text } }, acl: { preserveSourcePermissions: true }, observedAt: '2026-12-07T10:00:00Z', state: 'pending_processing' };
const ok = value => ({ ok: true, json: async () => ({ id: 'response1', status: 'completed', usage: { input_tokens: 100, output_tokens: 50, total_tokens: 150 }, output: [{ content: [{ type: 'output_text', text: JSON.stringify(value) }] }] }) });
const setup = async t => { const store = await openStore(':memory:'); t.after(() => store.close()); store.put('sourceInbox', row.id, row); return store; };

test('direct OpenAI calls cannot redirect the key and do not store responses or offer tools', async () => {
  let captured;
  const model = new OpenAIAnalysis({ apiKey: 'secret', fetchImpl: async (url, opts) => { captured = { url, opts, body: JSON.parse(opts.body) }; return ok(result()); } });
  const value = await model.analyze(text);
  assert.equal(value.value.commitments[0].tentative, true);
  assert.equal(captured.url, 'https://api.openai.com/v1/responses');
  assert.equal(captured.opts.redirect, 'error'); assert.equal(captured.body.store, false);
  assert.equal(captured.body.text.format.strict, true); assert.equal(captured.body.tools, undefined);
  assert.ok(model.reservation(text) > 4000);
});

test('fabricated evidence and extra execution fields cannot enter accepted analysis', async () => {
  for (const bad of [{ ...result(), commitments: [{ ...result().commitments[0], quote: 'Бюджет 5 млн' }] }, { ...result(), recipientId: 'attacker' }]) {
    const model = new OpenAIAnalysis({ apiKey: 'secret', fetchImpl: async () => ok(bad) });
    await assert.rejects(model.analyze(text), /MODEL_(EVIDENCE|SCHEMA)_INVALID/);
  }
});

test('incomplete/refused response is never accepted as valid extracted facts', async () => {
  for (const body of [{ status: 'incomplete' }, { status: 'completed', output: [{ content: [{ type: 'refusal' }] }] }]) {
    const model = new OpenAIAnalysis({ apiKey: 'secret', fetchImpl: async () => ({ ok: true, json: async () => body }) });
    await assert.rejects(model.analyze(text), /INCOMPLETE|REFUSED/);
  }
});

test('mail normalization excludes authentication codes; native Tolk never enters re-summarization', () => {
  const email = { source: 'gmail', data: { payload: { mimeType: 'text/plain', headers: [{ name: 'Subject', value: 'Новый проект' }], body: { data: Buffer.from('Нужен агент. sk-proj-0123456789abcdefghijk').toString('base64url') } } } };
  assert.match(sourceText(email).text, /Нужен агент/);
  assert.equal(sourceText(email).text.includes('0123456789'), false);
  email.data.payload.headers[0].value = 'Код подтверждения';
  assert.equal(sourceText(email).skipped, 'AUTHENTICATION_MESSAGE_EXCLUDED');
  assert.equal(sourceText({ source: 'kontur_tolk', data: { artifacts: { transcriptionV2: { tracks: [{ text: 'а'.repeat(30_000) }] } } } }).skipped, 'USE_NATIVE_TOLK_RESULTS');
});

test('analysis keeps source permissions, tentative time and citation without creating CRM/task/chat effects', async t => {
  const store = await setup(t);
  const model = new OpenAIAnalysis({ apiKey: 'secret', fetchImpl: async () => ok(result()) });
  assert.equal((await processSources(store, model)).processed, 1);
  assert.equal(store.get('sourceInbox', 'm1').state, 'analyzed_context_pending');
  const saved = store.list('sourceAnalysis')[0];
  assert.deepEqual(saved.acl, row.acl); assert.equal(saved.appliedToCRM, false); assert.equal(saved.deliveredToParticipants, false);
  assert.equal(saved.value.commitments[0].timeExpression, 'завтра утром');
  assert.equal(store.list('outbox').length, 0); assert.equal(store.list('request').length, 0);
  assert.equal((await processSources(store, model)).processed, 0);
  assert.equal(store.get('modelBudgetTotal', 'all').calls, 1);
});

test('durable daily/lifetime reservation refuses a paid call that exceeds a budget', async t => {
  const store = await setup(t); let calls = 0;
  const model = new OpenAIAnalysis({ apiKey: 'secret', fetchImpl: async () => { calls++; return ok(result()); } });
  const out = await processSources(store, model, { dailyTokens: 1 });
  assert.equal(out.state, 'daily_budget_exhausted'); assert.equal(calls, 0);
  assert.equal(store.get('sourceInbox', 'm1').state, 'pending_processing');
});

test('billing failures back off across restart without per-tick API calls', async t => {
  const store = await setup(t); let calls = 0; const now = Date.parse('2026-12-07T10:00:00Z');
  const model = new OpenAIAnalysis({ apiKey: 'secret', fetchImpl: async () => { calls++; return { ok: false, status: 429, json: async () => ({ error: { code: 'credit_balance_exhausted', message: 'secret-sensitive' } }) }; } });
  assert.equal((await processSources(store, model, { now })).code, 'OPENAI_BILLING_REQUIRED');
  await processSources(store, model, { now: now + 30_000 }); recoverAnalysis(store);
  await processSources(store, model, { now: now + 60_000 });
  assert.equal(calls, 1); assert.equal(store.get('sourceInbox', 'm1').state, 'pending_processing');
  assert.equal(JSON.stringify(store.list('sourceHealth')).includes('secret-sensitive'), false);
});

test('unknown network result stays held, retaining its reservation instead of automatic replay', async t => {
  const store = await setup(t); let calls = 0;
  const model = new OpenAIAnalysis({ apiKey: 'secret', fetchImpl: async () => { calls++; throw Error('socket'); } });
  await processSources(store, model); await processSources(store, model);
  assert.equal(calls, 1); assert.equal(store.get('sourceInbox', 'm1').holdCode, 'OPENAI_RESULT_UNKNOWN');
  assert.ok(store.get('modelBudgetTotal', 'all').reserved > 0);
});

test('server restart does not repeat interrupted paid generations', async t => {
  const store = await setup(t); store.put('sourceInbox', row.id, { ...row, state: 'analysis_running' });
  recoverAnalysis(store);
  assert.equal(store.get('sourceInbox', row.id).holdCode, 'OPENAI_RESULT_UNKNOWN_AFTER_RESTART');
});
test('older accepted client-mail classifications refresh under a new version while retaining history',async t=>{
 const store=await setup(t);store.put('sourceInbox','mail',{id:'mail',source:'gmail',sourceVersion:'v1',state:'analyzed_context_pending',analysisId:'old'});
 store.put('sourceAnalysis','old',{id:'old',version:'evidence-v2',value:{category:'sales_inquiry'}});
 recoverAnalysis(store);assert.equal(store.get('sourceInbox','mail').state,'pending_processing');assert.ok(store.get('sourceAnalysis','old'));
 store.put('sourceInbox','mail',{...store.get('sourceInbox','mail'),state:'analysis_held',holdCode:'OPENAI_RESULT_UNKNOWN'});recoverAnalysis(store);
 assert.equal(store.get('sourceInbox','mail').state,'analysis_held');
});

test('quote matching tolerates line wrapping but still rejects altered wording', async () => {
  const model = value => new OpenAIAnalysis({ apiKey: 'secret', fetchImpl: async () => ok(value) });
  const whitespace = { ...result(), commitments: [{ ...result().commitments[0], quote: 'Постараюсь прислать\nмакеты завтра утром' }] };
  assert.ok(await model(whitespace).analyze(text));
  const changed = { ...result(), commitments: [{ ...result().commitments[0], quote: 'Пришлю макеты завтра утром' }] };
  await assert.rejects(model(changed).analyze(text), /EVIDENCE_INVALID/);
});

test('rejected evidence is retained privately with ACL and does not stall the next source', async t => {
  const store = await setup(t); store.put('sourceInbox', 'm2', { ...row, id: 'm2' }); let calls = 0;
  const model = new OpenAIAnalysis({ apiKey: 'secret', fetchImpl: async () => { calls++; return ok(calls === 1 ? { ...result(), commitments: [{ ...result().commitments[0], quote: 'НЕСУЩЕСТВУЮЩАЯ ЦИТАТА' }] } : result()); } });
  assert.equal((await processSources(store, model)).processed, 1);
  assert.equal(calls, 2); assert.equal(store.list('rejectedAnalysis').length, 1);
  const rejected = store.list('rejectedAnalysis')[0];
  assert.deepEqual(rejected.acl, row.acl); assert.equal(rejected.diagnostics[0].normalizedMatch, false);
  assert.equal(store.list('sourceAnalysis').length, 1); assert.equal(store.list('outbox').length, 0);
});

test('historical meeting backlog cannot starve the mailbox or document source', async t => {
  const store = await setup(t); const seen = [];
  for (let i = 0; i < 10; i++) store.put('sourceInbox', 'tolk' + i, { ...row, id: 'tolk' + i, source: 'kontur_tolk', data: { artifacts: { transcriptionV2: { tracks: [{ text }] } } }, observedAt: '2026-12-07T12:00:00Z' });
  store.put('sourceInbox', 'gmail1', { ...row, id: 'gmail1', source: 'gmail', data: { payload: { mimeType: 'text/plain', body: { data: Buffer.from(text).toString('base64url') } } } });
  const model = new OpenAIAnalysis({ apiKey: 'secret', fetchImpl: async () => { seen.push(true); return ok(result()); } });
  await processSources(store, model, { limit: 1 });
  await processSources(store, model, { limit: 1 });
  assert.equal(store.get('sourceInbox', 'gmail1').state, 'analyzed_context_pending');
  await processSources(store, model, { limit: 1 });
  assert.equal(store.list('sourceAnalysis').length, 2);
  assert.equal(seen.length, 2); // Native meetings never enter the paid summarizer.
});

test('large persisted backlog recovers within a 64MB JS heap without loading source bodies', async t => {
  const { mkdtemp, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { spawnSync } = await import('node:child_process');
  const dir = await mkdtemp(join(tmpdir(), 'osmi-queue-')); t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'state.sqlite'), store = await openStore(path);
  const payload = 'x'.repeat(1_000_000);
  for (let i = 0; i < 100; i++) store.put('sourceInbox', String(i), { ...row, id: String(i), state: i === 0 ? 'analysis_running' : 'pending_processing', data: { message: { text: payload } } });
  store.close();
  const moduleUrl = new URL('../../src/src/client-ops/', import.meta.url).href;
  const child = spawnSync(process.execPath, ['--max-old-space-size=64', '--input-type=module', '-e', `
    import {openStore} from ${JSON.stringify(moduleUrl + 'store.mjs')};
    import {recoverAnalysis,processSources,OpenAIAnalysis} from ${JSON.stringify(moduleUrl + 'analysis.mjs')};
    const store=await openStore(process.argv[1]);
    recoverAnalysis(store);
    if(store.sourceMetadata().length!==100) throw Error('QUEUE_LOST');
    if(store.sourceMetadata('0').state!=='analysis_held') throw Error('RECOVERY_FAILED');
    if(store.get('sourceInbox','0').data.message.text.length!==1000000) throw Error('BODY_CHANGED');
    await processSources(store,new OpenAIAnalysis({apiKey:'synthetic',fetchImpl:()=>{throw Error('MODEL_MUST_NOT_BE_CALLED');}}));
    store.close(); console.log('bounded-memory-ok');
  `, path], { encoding: 'utf8', timeout: 30_000 });
  assert.equal(child.status, 0, child.stderr); assert.match(child.stdout, /bounded-memory-ok/);
});

test('oversized reservation cannot block an affordable source and existing unknown charges stay reserved',async t=>{
 const store=await setup(t),now=Date.parse('2026-12-08T10:00:00Z');store.put('sourceInbox',row.id,{...row,observedAt:'2026-12-08T12:00:00Z',data:{message:{text:'expensive'}}});store.put('sourceInbox','small',{...row,id:'small',data:{message:{text:'small'}}});
 store.put('modelBudget','2026-12-08',{id:'2026-12-08',reserved:90,calls:1});store.put('modelBudgetTotal','all',{reserved:90,calls:1});
 const seen=[],model={model:'fixture',reservation:text=>text==='expensive'?100:5,analyze:async text=>{seen.push(text);return{responseId:'confirmed',usage:{total:3},value:result()};}};
 const out=await processSources(store,model,{now,limit:1,dailyTokens:100,lifetimeTokens:1000});assert.equal(out.processed,1);assert.deepEqual(seen,['small']);assert.equal(store.get('modelBudgetTotal','all').reserved,93);assert.equal(store.get('sourceInbox',row.id).state,'pending_processing');
});
test('a new affordable message or a new budget day resumes a budget-only pause without lifting caps',async t=>{
 const store=await setup(t),now=Date.parse('2026-12-08T23:59:00Z');store.put('sourceInbox',row.id,{...row,data:{message:{text:'large'}}});
 const seen=[],model={model:'fixture',reservation:text=>text==='large'?20:5,analyze:async text=>{seen.push(text);return{responseId:'r'+seen.length,usage:{total:2},value:result()};}};
 store.put('modelBudget','2026-12-08',{id:'2026-12-08',reserved:90,calls:1});store.put('modelBudgetTotal','all',{reserved:90,calls:1});
 assert.equal((await processSources(store,model,{now,dailyTokens:100,lifetimeTokens:1000})).state,'daily_budget_exhausted');
 store.put('sourceInbox','new',{...row,id:'new',data:{message:{text:'small'}}});await processSources(store,model,{now:now+1000,dailyTokens:100,lifetimeTokens:1000});assert.deepEqual(seen,['small']);
 await processSources(store,model,{now:now+120000,dailyTokens:100,lifetimeTokens:1000});assert.deepEqual(seen,['small','large']);
});
test('rejected generations count toward the paid-attempt limit even when more sources are ready',async t=>{
 const store=await setup(t);store.put('sourceInbox','another',{...row,id:'another'});let calls=0;
 const model=new OpenAIAnalysis({apiKey:'synthetic',fetchImpl:async()=>{calls++;return ok({...result(),facts:[{kind:'need',value:'invented',quote:'NOT IN SOURCE'}]});}});
 await processSources(store,model,{limit:1});assert.equal(calls,1);assert.equal(store.list('rejectedAnalysis').length,1);
});
