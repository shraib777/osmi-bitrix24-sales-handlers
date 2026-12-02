import test from 'node:test';import assert from 'node:assert/strict';
import {LegalControlWatcher} from '../../src/src/legal-control-watch.mjs';
import {LegalProcessControls} from '../../src/src/legal-archive.mjs';
import {LegalConversationNotifications} from '../../src/src/legal-preparation-worker.mjs';
const P='UF_RPA_57_';
test('fast watcher filters terminal and unallowed items and advances only after processing',async()=>{
 let rows=[{id:20}],cancelled=[],seen=[],fail=true;
 const api={call:async()=>({result:{items:[{id:1,stageId:313},{id:2,stageId:317},{id:3,stageId:313}]}})};
 const controls={timeline:async(id,o)=>{seen.push(o.afterId);return rows.filter(r=>r.id>o.afterId);},cancel:async id=>{if(fail){fail=false;throw Error('retry');}cancelled.push(id);return{cancelled:true};}};
 const errors=[],watch=new LegalControlWatcher(api,{acquire:async()=>true},{controls,allow:new Set(['1']),onError:async(_,e)=>errors.push(e.message)});
 await watch.poll();assert.deepEqual(errors,['retry']);assert.equal(watch.cursors.size,0);
 await watch.poll();await watch.poll();assert.deepEqual(cancelled,[1]);assert.deepEqual(seen,[0,0,20]);
});
test('notification-only watcher never enables cancellation and does not wait for document processing',async()=>{
 let notices=0;
 const w=new LegalControlWatcher({call:async()=>({result:{items:[{id:1,stageId:325}]}})},{acquire:async()=>true},{cancelEnabled:false,controls:{timeline:async()=>[{id:1}],cancel:async()=>assert.fail('cancel disabled')},conversations:{process:async()=>notices++}});
 await w.poll();assert.equal(notices,1);
});
test('descending timeline fetch stops at cursor, uses fallback pagination and rejects repeated or foreign data',async()=>{
 const rows=Array.from({length:120},(_,i)=>({id:120-i,typeId:57,itemId:1})),calls=[];
 const api={call:async(_,p)=>{calls.push(p);return{result:{timeline:rows.slice(p.start,p.start+50)}};}};
 const c=new LegalProcessControls(api,{});assert.equal((await c.timeline(1,{afterId:95,descending:true})).length,25);assert.equal(calls.length,1);
 calls.length=0;assert.equal((await c.timeline(1,{descending:true})).length,120);assert.deepEqual(calls.map(c=>c.start),[0,50,100]);
 api.call=async()=>({result:{timeline:rows.slice(0,50)}});await assert.rejects(c.timeline(1,{descending:true}),/INVALID_TIMELINE_ORDER/);
 api.call=async()=>({result:{timeline:[{id:1,typeId:11,itemId:1}]}});await assert.rejects(c.timeline(1),/TIMELINE_OUTSIDE_ITEM/);
});
test('incremental owner comment feed never moves the persistent cursor backwards',async()=>{
 const i={id:1,createdBy:7,stageId:325,[P+'COMMENT_NOTIFY_KEY']:'100'},sent=[];
 const api={updateItem:async(_,f)=>Object.assign(i,f),call:async(m,p)=>sent.push(p)},n=new LegalConversationNotifications(api,{assert:async()=>{}},{});
 await n.process(1,{item:i,timelineRows:[{id:105,action:'update'}]});assert.equal(i[P+'COMMENT_NOTIFY_KEY'],'100');
 await n.process(1,{item:i,timelineRows:[{id:110,userId:17,action:'comment',description:'Вопрос юриста'},{id:108,userId:7,action:'comment',description:'Ответ менеджера'}]});assert.equal(i[P+'COMMENT_NOTIFY_KEY'],'110');assert.equal(sent[0].USER_ID,7);
 await n.process(1,{item:i,timelineRows:[{id:102,userId:17,action:'comment'}]});assert.equal(sent.length,1);assert.equal(i[P+'COMMENT_NOTIFY_KEY'],'110');
});
