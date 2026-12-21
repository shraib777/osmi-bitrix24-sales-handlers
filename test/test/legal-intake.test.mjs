import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import JSZip from 'jszip';
import {PDFDocument,StandardFonts} from 'pdf-lib';
import {P} from '../../src/src/legal-policy.mjs';
import {LegalIntake,eligible,output,receiptStore} from '../../src/src/legal-intake.mjs';
import {readAttachment} from '../../src/src/legal-intake-files.mjs';
const example=()=>({typeId:57,id:444,stageId:311,createdBy:42,
 [P+'DOCUMENT_TYPE']:'2401',[P+'COUNTERPARTY_NAME']:'Sample',[P+'REQUEST_TEXT']:'Sample NDA',
 [P+'CLIENT_EMAIL']:'test@example.org'});
const rules={
 fromRpa:(i,extra)=>({task:i[P+'REQUEST_TEXT'],extra}),
 analyze:()=>({title:'NDA',stops:[],checks:['Проверить стороны'],questions:[{key:'purpose',text:'Цель?'},{key:'duration',text:'Какой срок?'}]}),
 extractionRequest:x=>({context:{...x,sources:[{id:"request",text:x.task}],fields:{purpose:'Цель'}}}),
 reviewEvidence:(r,req,rows)=>({rows,labels:req.context.fields,checks:r.checks,stops:r.stops,
   questions:r.questions.filter(q=>!rows.some(o=>o.field===q.key)).map(q=>q.text)}),
 verifyExtraction:(_,r)=>r.observations
};
function setup(extra={}){
 const state={item:example(),rows:[],requests:[],writes:[],n:0,records:new Map()};
 const config={
  rules,api:{
   getItem:async()=>structuredClone(state.item),
   call:async method=>{assert.equal(method,'rpa.item.list');return{result:{items:[state.item]}}},
   updateItem:async(id,values)=>{assert.equal(id,state.item.id);state.writes.push(values);Object.assign(state.item,values);if(state.timeout)throw Error('timeout')},
   download:async f=>({bytes:Buffer.from('Example'),name:'sample.docx'})
  },
  receipts:{get:async id=>state.records.get(id),put:async(id,s)=>state.records.set(id,s)},
  controls:{timeline:async()=>structuredClone(state.rows)},lease:{assert:async()=>{},acquire:async()=>true},
  now:()=>state.n,parse:async()=>({text:'sample'}),
  infer:async context=>{
   state.requests.push(context);state.onInference?.();
   return {result:{observations:[{field:'purpose',value:'Sample',source:'request'}]}};
  },...extra
 };
 return {state,config,worker:new LegalIntake(config)};
}
test('seven supported types only on intake, never a signed, returned or cancelled case',()=>{
 for(const t of [2401,2403,2405,2407,2409,2411,2413])
  assert.ok(eligible({...example(),[P+'DOCUMENT_TYPE']:t,[P+'BASE_CONTRACT_FILE']:[{id:1}]}));
 for(const x of [{id:1},{typeId:49},{stageId:315},{stageId:317},{stageId:319},{stageId:309},{stageId:341},
   {[P+'VERSION_KEY']:'present'},{[P+'LEGAL_PROJECT']:{id:4}},{[P+'CLIENT_RETURN_FILE']:[{id:5}]},
   {[P+'CANCELLED_COMMAND_ID']:12},{[P+'REQUEST_TEXT']:''},...[2403,2405,2415,2417,2419,2421,2500].map(t=>({[P+'DOCUMENT_TYPE']:t}))])
   assert.equal(eligible({...example(),...x},2),false);
});
test('poll once, save before handoff, never publish a second time after restart',async()=>{
 const {worker,state,config}=setup();await worker.poll();
 assert.match(state.item[output],/Цель — Sample/);assert.match(state.item[output],/Какой срок/);
 assert.doesNotMatch(state.item[output],/Цель\?/);
 assert.deepEqual(state.writes.map(w=>Object.keys(w)),[[output],['stageId']]);
 assert.equal(state.item.stageId,313);await new LegalIntake(config).poll();
 assert.equal(state.requests.length,1);assert.equal(state.writes.length,2);
});
test('same request in parallel, timeout after confirmed save, no second legal task',async()=>{
 const {worker,state}=setup();state.item.stageId=313;state.timeout=true;
 await Promise.all([worker.process(444),worker.process(444)]);await worker.poll();
 assert.equal(state.requests.length,1);assert.equal(state.writes.length,1);
});
test('stale answer is never written on replacement, cancellation or new stage',async()=>{
 for(const change of [s=>s.item[P+'REQUEST_TEXT']='New task',s=>s.item.stageId=319,
   s=>s.item[P+'SOURCE_FILES']=[{id:9}],s=>s.item[P+'LEGAL_PROJECT']={id:22},
   s=>s.rows.push({typeId:57,itemId:444,action:'comment',userId:42,description:'ОТМЕНИТЬ ЗАЯВКУ: test'})]){
   const {worker,state}=setup();state.onInference=()=>change(state);await worker.poll();assert.equal(state.writes.length,0);
 }
});
test('only an author reply changes the input revision, an employee edit is protected',async()=>{
 const {worker,state}=setup();state.item.stageId=313;await worker.poll();
 const reply={typeId:57,itemId:444,id:2,action:'comment',userId:20,description:'Reply'};
 state.rows.push(reply);await worker.poll();assert.equal(state.requests.length,1);
 state.rows.push({...reply,id:3,userId:42});await worker.poll();assert.equal(state.requests.length,2);
 assert.deepEqual(state.requests[1].extra.feed,[{authorId:42,text:'Reply'}]);
 state.item[output]='Manual correction';await worker.poll();assert.equal(state.item[output],'Manual correction');
});
test('unsupported file marks the coverage gap, no partial inference',async()=>{
 const {worker,state}=setup({parse:async()=>{throw Error('invalid')}});state.item[P+'SOURCE_FILES']=[{id:8}];
 await worker.poll();assert.match(state.item[output],/Не удалось полностью прочитать/);assert.equal(state.requests.length,0);
});
test('bounded retries, no raw error or secret in the card',async()=>{
 let n=0;const {worker,state}=setup({infer:async()=>{n++;throw Error('sensitive details')}});
 for(const at of [0,1000,59999,60000,180000,359999,360000,720000]){state.n=at;await worker.poll()}
 assert.equal(n,3);assert.equal(state.item.stageId,313);assert.match(state.item[output],/вручную/);
 assert.doesNotMatch(state.item[output],/sensitive/);
});
test('cancellation and missing leases block side effects',async()=>{
 const {worker,state}=setup({lease:{acquire:async()=>false}});await worker.poll();assert.equal(state.requests.length,0);
 const b=setup();b.state.rows.push({typeId:57,itemId:444,action:'comment',userId:1,description:'ОТМЕНИТЬ ЗАЯВКУ: test'});
 await b.worker.poll();assert.equal(b.state.requests.length,0);assert.equal(b.state.writes.length,0);
});
test('receipts survive restart and contain no request or model text',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'intake-state-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const {worker,state,config}=setup({receipts:receiptStore(dir)});await worker.poll();
 await new LegalIntake({...config,receipts:receiptStore(dir)}).poll();assert.equal(state.requests.length,1);
 assert.doesNotMatch(await readFile(join(dir,'444.json'),'utf8'),/Sample|NDA|example.org/);
});
test('isolated DOCX reads tables, excludes removed text, PDF reads a text layer',async()=>{
 const z=new JSZip();
 z.file('word/document.xml','<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:tbl><w:tr><w:tc><w:p><w:del><w:r><w:delText>OLD</w:delText></w:r></w:del><w:r><w:t>Example</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:body></w:document>');
 assert.equal((await readAttachment(await z.generateAsync({type:'nodebuffer'}))).text,'Example');
 const pdf=await PDFDocument.create(),p=pdf.addPage();p.drawText('New Example',{font:await pdf.embedFont(StandardFonts.Helvetica)});
 assert.match((await readAttachment(Buffer.from(await pdf.save()))).text,/New Example/);
 await assert.rejects(readAttachment(Buffer.from('arbitrary input')));
});

test('render preserves reviewer decisions and source qualification on an extracted field',async()=>{
 const {state,worker}=setup({rules:{...rules,reviewEvidence:(_r,_req,rows)=>({
   labels:{purpose:'Цель'},rows:rows.map(o=>({...o,proposed:true,status:'предложение'})),
   checks:['Проверить оригинал'],stops:['Есть расхождение'],questions:['Цель?']
 })}});
 await worker.poll();
 const body=state.item[output];
 for(const value of ['Цель — Sample (задание · предложение)','Проверить оригинал','Есть расхождение','Цель?'])assert.ok(body.includes(value));
 assert.equal(state.item.stageId,313);
 assert.equal(state.writes.length,2);
});

test('never write a partial analysis when review fails',async()=>{
 const {state,worker}=setup({rules:{...rules,reviewEvidence(){throw Error('review failed')}}});
 await worker.poll();
 assert.equal(state.writes.length,0);assert.equal(state.item.stageId,311);
});
test('oversize evidence cannot hide a review warning or an unresolved question',async()=>{
 const {state,worker}=setup({rules:{...rules,reviewEvidence:()=>({
  labels:{purpose:'Цель'},rows:Array.from({length:90},(_,i)=>({field:'purpose',source:'request',value:String(i)+'x'.repeat(310)})),
  checks:['Важное условие'],stops:['Сверить версии'],questions:['Что меняется?']
 })}});
 await worker.poll();const card=state.item[output];
 assert.ok(card.length<=14500);
 for(const text of ['Сверить версии','Что меняется?','Важное условие','Показана часть разбора'])assert.ok(card.includes(text));
});
