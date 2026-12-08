import test from 'node:test';
import assert from 'node:assert/strict';
import {openStore} from '../../src/src/client-ops/store.mjs';
import {collectGoogleMail} from '../../src/src/client-ops/google.mjs';
import {mailIdentity,indexMailCopies} from '../../src/src/client-ops/mail-identity.mjs';
import {processSources} from '../../src/src/client-ops/analysis.mjs';
import {processCRM} from '../../src/src/client-ops/crm-context.mjs';
const mail=(id='one',body='Обсудим внедрение платформы ИИ в компании.')=>({id,threadId:'thread-'+id,internalDate:'1796724000000',payload:{mimeType:'text/plain',headers:[{name:'Message-ID',value:'<original@example.org>'},{name:'From',value:'Client <client@example.org>'},{name:'Subject',value:'Внедрение ИИ'}],body:{data:Buffer.from(body).toString('base64url')}}});
const api={messages:async()=>({messages:[{id:'one'}]}),message:async()=>mail()};
test('forwarded delivery copies in two accounts remain separate sources but only one processing input',async t=>{
 const store=await openStore(':memory:');t.after(()=>store.close());
 await collectGoogleMail(store,api,'shraibman@example.org');
 await collectGoogleMail(store,{...api,message:async()=>({...mail(),threadId:'different-local-thread'})},'info@example.org');
 const first=store.get('sourceInbox','shraibman@example.org:one'),copy=store.get('sourceInbox','info@example.org:one');
 assert.equal(first.state,'pending_processing');assert.equal(copy.state,'duplicate_mail_copy');
 assert.equal(copy.duplicateOf,first.id);assert.deepEqual(copy.acl,{account:'info@example.org'});assert.deepEqual(first.acl,{account:'shraibman@example.org'});
 let calls=0;await processSources(store,{model:'fixture',reservation:()=>1,analyze:async()=>{calls++;throw Object.assign(Error('hold'),{knownFailure:true,code:'TEST_HOLD'});}},{limit:10});assert.equal(calls,1);
 await collectGoogleMail(store,api,'info@example.org');assert.equal(store.sourceMetadata().length,2);
});

test('Message-ID reuse, missing IDs and ordinary forwards do not suppress distinct messages',()=>{
 const original={source:'gmail',data:mail()},key=mailIdentity(original);
 for(const body of ['Другой проект, то же письмо по ошибке.','Пересылаю новый запрос.'])assert.notEqual(mailIdentity({source:'gmail',data:mail('one',body)}),key);
 const forwarded=structuredClone(original);forwarded.data.payload.headers[0].value='<new-forward@example.org>';assert.notEqual(mailIdentity(forwarded),key);
 const missing=structuredClone(original);missing.data.payload.headers.shift();assert.equal(mailIdentity(missing),null);
 const attachment=structuredClone(original);attachment.data.payload.parts=[{filename:'new.pdf',mimeType:'application/pdf',body:{size:42,attachmentId:'local-only'}}];assert.notEqual(mailIdentity(attachment),key);
});
test('historical copies are indexed without widening permissions or processing CRM twice',async t=>{
 const store=await openStore(':memory:');t.after(()=>store.close());
 for(const [id,at] of [['old','2026-12-07'],['copy','2026-12-08']])store.put('sourceInbox',id,{id,source:'gmail',observedAt:at,sourceVersion:'1',data:mail(),state:'pending_processing',acl:{account:id}});
 indexMailCopies(store);indexMailCopies(store);assert.equal(store.get('sourceInbox','copy').duplicateOf,'old');
 await processCRM({store},{call:async()=>{throw Error('DUPLICATE_MUST_NOT_REACH_CRM');}},{now:Date.parse('2026-12-08T10:00:00Z')});
 assert.equal(store.get('sourceInbox','old').state,'pending_processing');assert.equal(store.sourceMetadata().length,2);
});
