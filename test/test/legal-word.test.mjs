import test from 'node:test';
import assert from 'node:assert/strict';
import {LegalIntake,output} from '../../src/src/legal-intake.mjs';
import {P,DiskStore,LegalArchiver} from '../../src/src/legal-archive.mjs';
import {ReviewDrafts,draftField,assemble,digest,scopeObservations,selectForm,contactSheet} from '../../src/src/legal-word.mjs';
import {MemoryBitrix} from '../support/memory-bitrix.mjs';

function setup(){
 const api=new MemoryBitrix(),store=new DiskStore(api,99),lease={assert:async()=>{}},map=new Map(),rows=[];
 api.item={id:51,typeId:57,createdBy:7,stageId:311,[P+'MANAGER_EMAIL']:'team@example.test',
  [P+'DOCUMENT_TYPE']:2401,[P+'REQUEST_TEXT']:'Synthetic NDA',[P+'COUNTERPARTY_NAME']:'Example',[P+'CLIENT_EMAIL']:'example@example.test'};
 const rules={fromRpa:item=>({task:item[P+'REQUEST_TEXT']}),analyze:()=>({title:'Example',profile:'nda'}),
  extractionRequest:()=>({context:{sources:[{id:'request',text:'Sample'}]}}),verifyExtraction:()=>[],
  reviewEvidence:()=>({rows:[],labels:{},stops:[],checks:[],questions:[]})};
 const drafts=new ReviewDrafts(store,lease);
 drafts.make=async first=>{
  const bytes=Buffer.from(first.item[P+'REQUEST_TEXT']);
  return {bytes,kind:'nda',filename:'Review.docx',message:'Review only',sha:digest(bytes)};
 };
 const config={api,lease,drafts,rules,controls:{timeline:async()=>structuredClone(rows)},infer:async()=>({result:{}}),
  receipts:{get:async id=>structuredClone(map.get(id)),put:async(id,r)=>map.set(id,structuredClone(r))}};
 const process=()=>new LegalIntake(config).process(api.item.id);
 return {api,store,lease,map,drafts,process,rows,config};
}
test('draft is separate from approved files, checked after timeout and paired on subsequent review',async()=>{
 const {api,store,lease,map,process}=setup();
 api.failAfter='rpa.item.update';await process();
 const id=api.item[draftField].id;
 assert.equal(map.get(51).fileId,id);assert.equal(api.item.stageId,313);
 for(const k of ['LEGAL_PROJECT','CLIENT_DOCUMENT','FINAL_FILES','EMAIL_FILES','EDO_FILES'])assert(!api.item[P+k]);
 await process();assert.equal(api.item[draftField].id,id);
 const rev=api.attach('LEGAL_PROJECT','edited');
 const archive=new LegalArchiver(api,store,lease);await archive.process(api.item);await archive.process(api.item,{force:true});
 const files=[...api.disk.values()].filter(f=>f.NAME.startsWith('pair-'));
 assert.equal(files.length,1);
 const pair=await store.readJson(files[0]);
 assert.equal(pair.draft.sourceId,id);assert.equal(pair.review.sourceId,rev);
 assert.equal(pair.review.sha256,digest(Buffer.from('edited')));assert.equal(pair.trainingAllowed,false);
 assert(!JSON.stringify(map.get(51)).includes('Synthetic'));
});
test('updated facts replace only a verified draft and preserve the prior archive',async()=>{
 const {api,process}=setup();await process();const old=api.item[draftField].id;
 api.item[P+'REQUEST_TEXT']='Updated';await process();
 assert.notEqual(api.item[draftField].id,old);
 assert.equal([...api.disk.values()].filter(f=>f.NAME.startsWith('ai-')).length,2);
 assert.equal(api.item.stageId,313);
});
test('no obsolete document on incomplete reanalysis',async()=>{
 const {api,drafts,process}=setup();await process();
 api.item[P+'REQUEST_TEXT']='Unknown';drafts.make=async()=>({message:'Manual'});
 await process();assert(!api.item[draftField]);assert.match(api.item[output],/Manual/);
});
test('manual field replacement and lawyer attachment are protected',async()=>{
 for(const field of ['AI_DRAFT','LEGAL_PROJECT']){
  const {api,process}=setup();await process();const id=api.attach(field,'manual');
  const count=api.calls.length;api.item[P+'REQUEST_TEXT']='Recheck';await process();
  assert.equal(api.item[P+field].id,id);assert.equal(api.calls.length,count);
 }
});
test('cancellation before publication blocks handoff and file write',async()=>{
 const {api,process,drafts}=setup();const stage=drafts.stage.bind(drafts);
 drafts.stage=async(...args)=>{const saved=await stage(...args);api.item.stageId=317;return saved};
 await process();assert.equal(api.item.stageId,317);assert(!api.item[output]);assert(!api.item[draftField]);
});
test('corrupt readback does not create a legal assignment',async()=>{
 const {api,process}=setup();api.corruptSnapshots=true;
 await assert.rejects(process(),/DRAFT_UNCONFIRMED/);assert.equal(api.item.stageId,311);
});
test('restart confirms an uploaded file once if its archive index was interrupted',async()=>{
 const {api,process,drafts}=setup();const confirm=drafts.confirm.bind(drafts);
 drafts.confirm=async()=>{throw Error('interrupted')};await assert.rejects(process(),/interrupted/);
 const id=api.item[draftField].id;drafts.confirm=confirm;await process();
 assert.equal(api.item.stageId,313);assert.equal(api.item[draftField].id,id);
});
test('private form pin is mandatory, failures preserve the report',async()=>{
 await assert.rejects(assemble({kind:'nda'},Buffer.from('not a template')),/INVALID_TEMPLATE/);
 const {api,process,drafts}=setup();drafts.make=async()=>{throw Error('secret')};await process();
 assert.equal(api.item.stageId,313);assert(!api.item[draftField]);assert.doesNotMatch(api.item[output],/secret/);
 assert.match(api.item[output],/вручную/);
});
test('never substitute a template for a client document, OCR or changed workflow',()=>{
 const input={type:2401,stage:313},r={profile:'nda',stops:[],questions:[],facts:{},state:'draft',draft:'nda'};
 for(const rest of [{stage:319},{existingProject:true},{clientRevision:true},{type:2417},{baseRef:'url'},{documents:[{}]},{unread:true}]){
  assert.equal(selectForm({...input,...rest},r,{}, {},[]),undefined);
 }
 assert.equal(selectForm(input,r,{}, {},['OCR']),undefined);
});
test('a single labelled contact sheet must match the company and have no other text',()=>{
 const rules={labels:{inn:'ИНН',name:'Подписант'},analyze:()=>({facts:{inn:'1000000000'},stops:[],questions:[],draft:'nda'})};
 const data='Реквизиты\nExample\nИНН: 1000000000\nПодписант: Example Person';
 const check=text=>contactSheet({company:'Example',type:2401,stage:313,documents:[{kind:'source',text}]},rules,[]);
 assert.ok(check(data));assert(!check(data+'\nSome other term'));assert(!check(data.replace('Example','Other')));assert(!check(data+'\nИНН: 1000000001'));
});
test('do not confuse ownership of the platform with assignment of project results',()=>{
 const platform='OSMI AI, права остаются у ОСМИ-ИТ';
 const row={verifiedQuote:true,source:'request',field:'rights',quote:'Платформа: '+platform,value:platform};
 const obs=scopeObservations({profile:'work',facts:{platform}},[row,{...row,quote:'Права на платформу переходят заказчику'},{...row,source:'file-0'}]);
 assert.deepEqual(obs.map(o=>o.field),['platform','rights','rights']);
});
test('intake pairs a review before the archive pass without changing the RPA item',async()=>{
 const {api,store,lease,config,process}=setup();await process();
 const archive=new LegalArchiver(api,store,lease);
 const worker=new LegalIntake({...config,captureReview:(item,input)=>archive.captureReview(item,input),infer:async()=>assert.fail()});
 const review=api.attach('LEGAL_PROJECT','first revision');
 const before=structuredClone(api.item);await worker.process(51);assert.deepEqual(api.item,before);
 const pairName='pair-'+api.item[draftField].id+'-'+review+'.json';
 assert.ok([...api.disk.values()].find(f=>f.NAME===pairName));
 const calls=api.calls.length;await worker.process(51);assert.equal(api.calls.length,calls);
 await archive.process(api.item);assert.equal([...api.disk.values()].filter(f=>f.NAME===pairName).length,1);
 api.attach('LEGAL_PROJECT','second revision');await worker.process(51);
 assert.equal([...api.disk.values()].filter(f=>f.NAME.startsWith('pair-')).length,2);
});
test('a different author context, cancellation or replacement prevents premature pairing',async()=>{
 for(const kind of ['input','cancel','replacement','comment']){
  const {api,store,lease,config,process,rows}=setup();await process();
  const archive=new LegalArchiver(api,store,lease);api.attach('LEGAL_PROJECT','test');
  if(kind==='cancel')api.item[P+'CANCELLED_COMMAND_ID']=1;
  if(kind==='input')api.item[P+'REQUEST_TEXT']='Changed';
  if(kind==='comment')rows.push({action:'comment',typeId:57,itemId:51,userId:7,id:2,textDescription:'more info'});
  if(kind==='replacement')api.onDownload=()=>api.attach('LEGAL_PROJECT','later');
  await new LegalIntake({...config,captureReview:(i,k)=>archive.captureReview(i,k)}).process(51);
  assert.ok(![...api.disk.values()].some(f=>f.NAME.startsWith('pair-')));
 }
});
test('attachment rejection retains the completed report and never resubmits the file',async()=>{
 const {api,process}=setup(),update=api.updateItem.bind(api);
 let fileAttempts=0;
 api.updateItem=async(id,fields)=>{if(fields[draftField]){fileAttempts++;throw Error('bad extension')}return update(id,fields)};
 await process();await process();
 assert.equal(fileAttempts,1);assert.equal(api.item.stageId,313);assert(!api.item[draftField]);
 assert.match(api.item[output],/вручную/);assert.match(api.item[output],/Предварительный разбор/);
});
