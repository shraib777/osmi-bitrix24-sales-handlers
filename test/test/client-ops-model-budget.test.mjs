import test from 'node:test';
import assert from 'node:assert/strict';
import {openStore} from '../../src/src/client-ops/store.mjs';
import {reserveCall,settleCall,reconcileLegacyBudget} from '../../src/src/client-ops/model-budget.mjs';
import {processSources,OpenAIAnalysis} from '../../src/src/client-ops/analysis.mjs';
const now=Date.parse('2026-12-08T10:00:00Z'),day='2026-12-08';
const setup=async t=>{const s=await openStore(':memory:');t.after(()=>s.close());return s;};
test('confirmed usage releases a reservation once; unknown calls retain their entire charge',async t=>{
 const s=await setup(t);s.put('modelBudget',day,{calls:2,reserved:1000});s.put('modelBudgetTotal','all',{calls:2,reserved:1000});
 const known=reserveCall(s,{now,reservation:600,model:'test',sourceId:'a'}),unknown=reserveCall(s,{now,reservation:400,model:'test',sourceId:'b'});
 assert.equal(settleCall(s,known.id,{usage:{total:150},responseId:'r'}),true);
 assert.equal(settleCall(s,known.id,{usage:{total:150},responseId:'r'}),false);
 assert.equal(settleCall(s,unknown.id,{}),false);assert.equal(s.get('modelBudgetTotal','all').reserved,550);
 assert.equal(s.get('modelCall',unknown.id).state,'reserved');
});
test('legacy budget is reconciled only when every paid attempt has unique confirmed usage',async t=>{
 const s=await setup(t);s.put('modelBudget',day,{calls:2,reserved:20000});s.put('modelBudgetTotal','all',{calls:2,reserved:20000});
 s.put('sourceAnalysis','a',{responseId:'r1',usage:{total:100},analyzedAt:new Date(now).toISOString()});
 assert.equal(reconcileLegacyBudget(s).state,'legacy_proof_incomplete');assert.equal(s.get('modelBudgetTotal','all').reserved,20000);
 s.put('rejectedAnalysis','b',{responseId:'r2',usage:{total:250},rejectedAt:new Date(now).toISOString()});
 s.put('sourceHealth','openai-analysis',{state:'daily_budget_exhausted',retryAt:new Date(now+3600000).toISOString()});
 assert.equal(reconcileLegacyBudget(s).released,19650);assert.equal(s.get('modelBudget',day).reserved,350);
 assert.equal(s.get('sourceHealth','openai-analysis').retryAt,null);assert.equal(reconcileLegacyBudget(s).state,'already_checked');
});
test('duplicate response IDs and unknown legacy attempts cannot release budget',async t=>{
 const s=await setup(t);s.put('modelBudget',day,{calls:2,reserved:20000});s.put('modelBudgetTotal','all',{calls:2,reserved:20000});
 for(const key of ['a','b'])s.put('sourceAnalysis',key,{responseId:'same',usage:{total:100},analyzedAt:new Date(now).toISOString()});
 assert.equal(reconcileLegacyBudget(s).state,'legacy_proof_incomplete');assert.equal(s.get('modelBudgetTotal','all').reserved,20000);
});
test('partial legacy migration releases only reproducible known usage and retains an unknown attempt',async t=>{
 const s=await setup(t);s.put('modelBudget',day,{calls:2,reserved:1100});s.put('modelBudgetTotal','all',{calls:2,reserved:1100});
 s.put('sourceAnalysis','a',{responseId:'r1',usage:{total:100},analyzedAt:new Date(now).toISOString(),version:'evidence-v2'});
 const result=reconcileLegacyBudget(s,{legacyReservation:r=>r.version==='evidence-v2'?600:null});
 assert.equal(result.released,500);assert.equal(result.unresolvedCalls,1);assert.equal(s.get('modelBudgetTotal','all').reserved,600);
 assert.equal(reconcileLegacyBudget(s,{legacyReservation:()=>600}).state,'already_checked');
});
test('multiple calls in one batch use settled charges while preserving the original cap',async t=>{
 const s=await setup(t);const value={category:'other',summary:'Документ',facts:[],commitments:[],openQuestions:[],requiresContext:false};
 for(const id of ['a','b'])s.put('sourceInbox',id,{id,source:'bitrix_documents',sourceVersion:'1',state:'pending_processing',data:{message:{text:'Документ'}}});
 let calls=0;const m=new OpenAIAnalysis({apiKey:'test',fetchImpl:async()=>({ok:true,json:async()=>({id:'r'+(++calls),status:'completed',usage:{total_tokens:100},output:[{content:[{type:'output_text',text:JSON.stringify(value)}]}]})})});
 const one=m.reservation('Документ');assert.equal((await processSources(s,m,{now,limit:2,dailyTokens:one+101})).processed,2);
 assert.equal(s.get('modelBudgetTotal','all').reserved,200);assert.equal(calls,2);
});
test('a configured budget increase rechecks the cap without bypassing billing backoff',async t=>{
 const s=await setup(t);s.put('sourceInbox','a',{id:'a',source:'bitrix_documents',sourceVersion:'1',state:'pending_processing',data:{message:{text:'Документ'}}});
 let calls=0;const m=new OpenAIAnalysis({apiKey:'test',fetchImpl:async()=>{calls++;return{ok:false,status:429,json:async()=>({error:{code:'credit_balance_exhausted'}})};}});
 await processSources(s,m,{now,dailyTokens:1});assert.equal(calls,0);await processSources(s,m,{now:now+1000,dailyTokens:50000});assert.equal(calls,1);
 await processSources(s,m,{now:now+2000,dailyTokens:100000});assert.equal(calls,1);
});
