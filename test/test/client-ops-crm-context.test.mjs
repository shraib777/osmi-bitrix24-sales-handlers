import test from 'node:test';import assert from 'node:assert/strict';
import {openStore} from '../../src/src/client-ops/store.mjs';import {OperationsEngine} from '../../src/src/client-ops/engine.mjs';import {WorkingCalendar} from '../../src/src/client-ops/calendar.mjs';
import {ANALYSIS_VERSION} from '../../src/src/client-ops/analysis.mjs';
import {KEY_REQUEST,planCRMFields,resolveMailDeal,previewCRM,applyCRM,previewConfirmedMail} from '../../src/src/client-ops/crm-context.mjs';import {FIELDS,ENUMS} from '../../src/src/scoring.mjs';
const text='Нужно внедрить агента для обработки заявок клиентов. На проект выделено 5 млн рублей.';
const source=(body=text)=>({id:'account:message',source:'gmail',accountId:'manager@osmi-it.ru',sourceId:'message',sourceVersion:'1',threadId:'thread',sourceRef:'https://mail.google.com/#all/message',state:'analyzed_context_pending',analysisId:'a',data:{internalDate:String(Date.parse('2026-12-08T10:00:00Z')),labelIds:['INBOX'],payload:{mimeType:'text/plain',headers:[{name:'From',value:'Client <client@example.org>'},{name:'Subject',value:'Новая задача'}],body:{data:Buffer.from(body).toString('base64url')}}}});
const analysis=(facts=[{kind:'need',value:'Агент заявок',quote:'Нужно внедрить агента для обработки заявок клиентов.'},{kind:'budget_client',value:'5 млн рублей',quote:'На проект выделено 5 млн рублей.'}])=>({id:'a',sourceVersion:'1',version:ANALYSIS_VERSION,value:{category:'sales_inquiry',summary:'Запрос клиента',facts,commitments:[],openQuestions:[],requiresContext:false}});
const schema=()=>({[KEY_REQUEST]:{type:'string',formLabel:'Ключевой запрос'},[FIELDS.budget]:{type:'enumeration',items:[{ID:'2321',VALUE:'От 3 млн ₽'},{ID:'2323',VALUE:'Ниже 3 млн ₽'},{ID:'2325',VALUE:'Неизвестен'}]},[FIELDS.recommendation]:{type:'enumeration',items:[{ID:'2343'},{ID:'2345'},{ID:'2347'}]},[FIELDS.reason]:{type:'string'},[FIELDS.inputHash]:{type:'string'}});
const deal=()=>({ID:'7',CLOSED:'N',COMPANY_ID:'2',CONTACT_ID:'3',ASSIGNED_BY_ID:'9',STAGE_ID:'NEW',OPPORTUNITY:'9000000',[FIELDS.budget]:ENUMS.budget.unknown,[FIELDS.decision]:ENUMS.decision.take});
const fixture=async t=>{const store=await openStore(':memory:');t.after(()=>store.close());store.put('sourceInbox',source().id,source());store.put('sourceAnalysis','a',analysis());let current=deal(),updates=0,comments=0;const calls=[];
 const api={call:async(method,p)=>{calls.push({method,p});switch(method){case'crm.activity.list':return[{ID:'5',DIRECTION:'1',SUBJECT:'Новая задача',DESCRIPTION:text,SETTINGS:{EMAIL_META:{from:'client@example.org'}}}];case'crm.activity.binding.list':return[{entityTypeId:2,entityId:7}];case'crm.duplicate.findbycomm':return{CONTACT:[3]};case'crm.deal.get':return structuredClone(current);case'crm.deal.fields':return schema();case'crm.deal.update':updates++;Object.assign(current,p.fields);return true;case'crm.timeline.comment.add':comments++;api.comment=p.fields;return 99;case'crm.timeline.comment.get':return{ID:'99',...api.comment};default:throw Error(method);}}};
 const engine=new OperationsEngine(store,{ownerId:'1',calendar:new WorkingCalendar({timeZone:'Europe/Moscow',startHour:10,endHour:18})});return{store,api,engine,calls,get current(){return current;},set current(v){current=v;},counts:()=>({updates,comments})};};
test('budget and key request project into existing fields without changing money, stage or manager decision',()=>{
 const before=deal(),out=planCRMFields(before,analysis(),source(),schema());
 assert.equal(out.fields[FIELDS.budget],ENUMS.budget.from3m);assert.match(out.fields[KEY_REQUEST],/внедрить агента/);
 assert.equal(out.fields.STAGE_ID,undefined);assert.equal(out.fields.OPPORTUNITY,undefined);assert.equal(out.fields[FIELDS.decision],undefined);assert.equal(out.fields.ASSIGNED_BY_ID,undefined);
 assert.equal(before[FIELDS.budget],ENUMS.budget.unknown);
});
test('quoted history, pricing anchors, pilot budgets and unsupported evidence never become client budget',()=>{
 for(const quote of ['Ориентир бюджета 2,5 млн рублей.','Бюджет пилота 5 млн рублей.','Бюджет от 3 млн рублей.']){
  const out=planCRMFields(deal(),analysis([{kind:'budget_client',value:'5 млн',quote}]),source(quote),schema());assert.equal(out.fields[FIELDS.budget],undefined);
 }
 const quoted='Спасибо.\nOn Monday wrote:\nНа проект выделено 5 млн рублей.';
 assert.throws(()=>planCRMFields(deal(),analysis([{kind:'budget_client',value:'5 млн',quote:'На проект выделено 5 млн рублей.'}]),source(quoted),schema()),/EVIDENCE_INVALID/);
 assert.throws(()=>planCRMFields(deal(),analysis([{kind:'budget_client',value:'5 млн',quote:'Бюджет клиента 5 млн'}]),source(),schema()),/EVIDENCE_INVALID/);
});
test('conflicting existing budget is held and a changed scoring schema stops writes',()=>{
 const d=deal();d[FIELDS.budget]=ENUMS.budget.below3m;const out=planCRMFields(d,analysis(),source(),schema());assert.equal(out.fields[FIELDS.budget],undefined);assert.ok(out.held.includes('BUDGET_CHANGED_REQUIRES_FULL_CONTEXT'));
 const fields=schema();fields[FIELDS.budget].items[0].VALUE='От 2,5 млн ₽';assert.throws(()=>planCRMFields(deal(),analysis(),source(),fields),/SCORING_RULES_CHANGED/);
});
test('exact email resolves existing CRM binding; subject or company similarity alone cannot choose a deal',async t=>{
 const f=await fixture(t);assert.equal((await resolveMailDeal(f.store,f.api,source())).dealId,'7');assert.ok(f.calls.every(c=>!c.method.endsWith('.update')));
 const api={call:async(m)=>m==='crm.activity.list'?[{ID:'5',DIRECTION:'1',SUBJECT:'Новая задача',DESCRIPTION:'Похожая тема, но другой запрос',SETTINGS:{EMAIL_META:{from:'client@example.org'}}}]:assert.fail('Must not inspect unrelated binding')};
 assert.equal((await resolveMailDeal(f.store,api,source())).state,'awaiting_crm_email_binding');
});
test('an activity linked to multiple deals remains unresolved; sent and internal messages are excluded',async t=>{
 const f=await fixture(t),original=f.api.call;f.api.call=async(m,p)=>m==='crm.activity.binding.list'?[{entityTypeId:2,entityId:7},{entityTypeId:2,entityId:8}]:original(m,p);
 assert.equal((await resolveMailDeal(f.store,f.api,source())).state,'multiple_bound_deals');
 const sent=source();sent.data.labelIds=['SENT'];assert.equal((await resolveMailDeal(f.store,f.api,sent)).state,'not_external_client_mail');
});
test('preview is read-only; apply verifies fields, creates one audit comment and reports to actual owner',async t=>{
 const f=await fixture(t),plan=await previewCRM(f.store,f.api,source().id);assert.deepEqual(f.counts(),{updates:0,comments:0});
 assert.equal((await applyCRM(f.engine,f.api,plan)).state,'fields_verified');assert.deepEqual(f.counts(),{updates:1,comments:1});
 await applyCRM(f.engine,f.api,plan);assert.deepEqual(f.counts(),{updates:1,comments:1});assert.equal(f.store.list('outbox')[0].recipientId,'9');assert.match(f.api.comment.COMMENT,/→/);
 assert.equal(f.current.STAGE_ID,'NEW');assert.equal(f.current.OPPORTUNITY,'9000000');assert.equal(f.current[FIELDS.decision],ENUMS.decision.take);
});
test('changed data invalidates preview and an unknown write is never repeated',async t=>{
 const f=await fixture(t),plan=await previewCRM(f.store,f.api,source().id);f.current={...f.current,[KEY_REQUEST]:'Менеджер уже уточнил запрос'};
 assert.equal((await applyCRM(f.engine,f.api,plan)).state,'stale_plan');assert.equal(f.counts().updates,0);
 const g=await fixture(t),p=await previewCRM(g.store,g.api,source().id),original=g.api.call;let attempted=0;g.api.call=async(m,a)=>{if(m==='crm.deal.update'){attempted++;throw Error('timeout');}return original(m,a);};
 assert.equal((await applyCRM(g.engine,g.api,p)).state,'unknown');await applyCRM(g.engine,g.api,p);assert.equal(attempted,1);assert.equal(g.store.list('outbox').length,0);
});
test('won or lost deals remain context-only and do not reopen from project messages',async t=>{
 const f=await fixture(t);f.current={...f.current,CLOSED:'Y',STAGE_ID:'WON'};const p=await previewCRM(f.store,f.api,source().id);assert.equal(p.state,'closed_deal_context_only');assert.equal((await applyCRM(f.engine,f.api,p)).state,'no_changes');assert.deepEqual(f.counts(),{updates:0,comments:0});
});
test('a CRM email binding alone is insufficient when the sender is not a linked client',async t=>{
 const f=await fixture(t),original=f.api.call;f.api.call=async(m,p)=>m==='crm.duplicate.findbycomm'?{}:original(m,p);
 assert.equal((await resolveMailDeal(f.store,f.api,source())).state,'client_contact_not_linked');assert.equal(f.counts().updates,0);
});
test('vendor offers, invitations and job applications never become CRM client updates',async t=>{
 const f=await fixture(t);for(const category of ['vendor_offer','event_invitation','newsletter','job_application','service_notification']){
  f.store.put('sourceAnalysis','a',{...analysis(),value:{...analysis().value,category}});
  assert.equal((await previewCRM(f.store,f.api,source().id)).state,'not_client_work');
 }
 assert.equal(f.calls.length,0);assert.equal(f.counts().updates,0);
 const bulk=source();bulk.data.payload.headers.push({name:'List-Unsubscribe',value:'<mailto:unsubscribe@example.org>'});
 assert.equal((await resolveMailDeal(f.store,f.api,bulk)).state,'not_external_client_mail');
});
test('alternative MIME bodies are compared once; attachments and HTML-only authorship do not become new field facts',async t=>{
 const f=await fixture(t),s=source();s.data.payload={mimeType:'multipart/alternative',headers:s.data.payload.headers,parts:[{mimeType:'text/plain',body:{data:Buffer.from(text).toString('base64url')}},{mimeType:'text/html',body:{data:Buffer.from('<p>'+text+'</p>').toString('base64url')}}]};
 assert.equal((await resolveMailDeal(f.store,f.api,s)).dealId,'7');
 const html=source();html.data.payload.mimeType='text/html';html.data.payload.body.data=Buffer.from('<div>'+text+'</div>').toString('base64url');
 assert.equal(Object.keys(planCRMFields(deal(),analysis(),html,schema()).fields).length,0);
});

test('client meeting confirmation updates only the empty next action, once, with citation and owner report',async t=>{
 const f=await fixture(t),s=source('Да хорошо , пятница 11 декабря в 12.00 по Екб.'),subject='Материалы и онлайн-встреча';s.data.payload.headers[1].value=subject;delete s.analysisId;f.store.put('sourceInbox',s.id,s);
 f.engine.now=()=> '2026-12-08T10:00:00Z';const original=f.api.call;
 f.api.call=async(m,p)=>m==='crm.activity.list'?[{ID:'5',DIRECTION:'1',SUBJECT:subject,DESCRIPTION:'Да хорошо , пятница 11 декабря в 12.00 по Екб.',SETTINGS:{EMAIL_META:{from:'client@example.org'}}}]:m==='crm.deal.fields'?{'UF_CRM_SC_NEXT':{type:'string'}}:original(m,p);
 const plan=await previewConfirmedMail(f.store,f.api,s.id,{now:Date.parse(f.engine.now())});assert.equal(plan.state,'preview');assert.deepEqual(Object.keys(plan.fields),['UF_CRM_SC_NEXT']);assert.match(plan.fields.UF_CRM_SC_NEXT,/10:00 МСК/);
 assert.equal((await applyCRM(f.engine,f.api,plan)).state,'fields_verified');await applyCRM(f.engine,f.api,plan);assert.deepEqual(f.counts(),{updates:1,comments:1});assert.match(f.api.comment.COMMENT,/Да хорошо/);assert.equal(f.store.list('outbox')[0].recipientId,'9');assert.equal(f.current.STAGE_ID,'NEW');assert.equal(f.current[FIELDS.budget],ENUMS.budget.unknown);
 f.current={...f.current,UF_CRM_SC_NEXT:'Менеджер сам назначил следующее действие'};assert.equal((await previewConfirmedMail(f.store,f.api,s.id,{now:Date.parse(f.engine.now())})).state,'next_action_preserved');
});
