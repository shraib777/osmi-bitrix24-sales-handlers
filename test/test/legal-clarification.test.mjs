import test from 'node:test';
import assert from 'node:assert/strict';
import {LegalIntake,output} from '../../src/src/legal-intake.mjs';
import {P} from '../../src/src/legal-policy.mjs';
import {LegalControlWatcher} from '../../src/src/legal-control-watch.mjs';
import {managerQuestions,scopedRules,questionText} from '../../src/src/legal-clarification.mjs';
const empty=()=>({questions:[],stops:[],checks:[],rows:[]});
const route=()=>({id:587,typeId:57,code:'manager_clarify_ai',possibleNextStages:[311],
 tasks:[{title:'Менеджер: дополнить заявку для AI',robotType:'RpaReviewActivity',users:[{id:'{{Кем создан}}'}]}]});
function lab(){
 const x={typeId:57,id:431,stageId:311,createdBy:99,[P+'DOCUMENT_TYPE']:2401,[P+'COUNTERPARTY_NAME']:'Пример',
   [P+'REQUEST_TEXT']:'Нужен NDA',[P+'CLIENT_EMAIL']:'mail@example.test'};
 const rows=[],messages=[],moves=[],store=new Map();
 const state={x,rows,messages,moves,stage:route(),calls:0,now:0};
 const add=(type,extra)=>rows.push({id:rows.length+1,userId:99,action:type,typeId:57,itemId:x.id,...extra});
 state.answer=(text,author=99)=>{assert.equal(x.stageId,587);if(text)add('comment',{userId:author,textDescription:text});x.stageId=311;add('stage_change',{data:{stageFrom:{id:587},stageTo:{id:311}}})};
 const rules={
  questions:{purpose:'Цель?',info:'Что передаём?',pd:'Есть ПД?'},labels:{},fromRpa(i,{feed}){return {task:i[P+'REQUEST_TEXT'],managerNotes:feed.map(n=>n.text)}},
  analyze(v){return {...empty(),profile:'nda',title:'NDA',facts:{},questions:Object.entries(rules.questions)
   .filter(([k])=>!v.managerNotes.join(' ').includes(k)).map(([key,text])=>({key,text}))}},
  extractionRequest(){return {context:{sources:[]}}},verifyExtraction:()=>[],reviewEvidence:r=>({...empty(),questions:r.questions.map(q=>q.text)})
 };
 const api={getItem:async()=>structuredClone(x),call:async(m,p)=>{assert.equal(m,'rpa.stage.get');assert.equal(p.id,587);return {result:{stage:state.stage}}},
   updateItem:async(_,v)=>{Object.assign(x,v);if(v.stageId){moves.push(v.stageId);if(state.lost)throw Error('timeout')}}};
 const opts=state.opts={api,rules,clarify:true,lease:{assert:async()=>{}},receipts:{get:async k=>store.get(k),put:async(k,v)=>store.set(k,v)},
  controls:{timeline:async()=>structuredClone(rows),commentOnce:async(id,marker,msg)=>{
    assert.equal(id,431);if(!rows.some(r=>r.description?.includes(marker))){add('comment',{userId:1,description:msg+'\n'+marker});messages.push(msg)}
    state.onComment?.();if(state.failComment){state.failComment=false;throw Error('lost comment receipt')}
  }},infer:async()=>{state.calls++;if(state.fail)throw Error('failure');return{result:{}}},now:()=>state.now};
 state.run=()=>new LegalIntake(opts).process(431);return state;
}
test('one RPA assignment per round, only missing facts, recheck after answer and hand off once',async()=>{
 const s=lab(),w=new LegalIntake(s.opts);
 await Promise.all([w.process(431),w.process(431)]);assert.deepEqual(s.moves,[587]);assert.equal(s.messages.length,1);
 await s.run();assert.equal(s.calls,1);assert.match(s.messages[0],/категории информации/);
 s.answer('info purpose');await s.run();assert.equal(s.x.stageId,587);assert.equal(s.messages.length,2);
 assert.match(s.messages[1],/персональные данные/);assert.doesNotMatch(s.messages[1],/категории информации|Для чего/);
 s.answer('pd');await s.run();await s.run();assert.deepEqual(s.moves,[587,587,313]);assert.equal(s.calls,3);
});
test('unchanged confirmation followed by an inference timeout retries without losing the assignment',async()=>{
 const s=lab();await s.run();s.answer();s.fail=true;await s.run();
 s.now=61000;s.fail=false;await s.run();assert.deepEqual(s.moves,[587,587]);
 s.answer();await s.run();assert.deepEqual(s.moves,[587,587,313]);
});
test('cancellation and conversation watcher also reads the new manager stage',async()=>{
 const ids=[];
 const api={call:async(m,p)=>{assert.ok(p.filter.stageId.includes(587));return {result:{items:[{id:77,stageId:587}]}}}};
 const controls={timeline:async()=>[{id:78}],cancel:async id=>{ids.push(id);return{cancelled:true}}};
 await new LegalControlWatcher(api,{acquire:async()=>true},{controls}).poll();
 assert.deepEqual(ids,[77]);
});
test('RPA hides the raw marker in textDescription when the integration also created the test item',async()=>{
 const s=lab();s.x.createdBy=1;s.x[P+'PROCESS_STATUS']='TEST_ONLY';
 s.onComment=()=>{s.rows.at(-1).textDescription=s.messages.at(-1)};
 await s.run();assert.deepEqual(s.moves,[587]);assert.equal(s.calls,1);
 s.answer('purpose info pd',1);await s.run();await s.run();
 assert.equal(s.calls,2);assert.equal(s.messages.length,1);assert.deepEqual(s.moves,[587]);
 assert.doesNotMatch(s.x[output],/Менеджеру нужно дополнить/);
});
test('the actual RPA review button reports task_complete even with an empty response',async()=>{
 const s=lab();await s.run();
 for(let i=0;i<2;i++){
  s.answer();const event=s.rows.at(-1);
  event.action='task_complete';event.data.task={ACTIVITY:'RpaReviewActivity',USER_ID:'99'};
  s.rows.push({...structuredClone(event),id:event.id+1,action:'fields_change'});
  await s.run();await s.run();
 }
 assert.deepEqual(s.moves,[587,587,313]);assert.equal(s.calls,3);
 assert.equal(s.messages.length,2);assert.match(s.x[output],/двух ответов/);
});
test('two empty confirmations do not count as answers and cause legal review',async()=>{
 const s=lab();await s.run();s.answer();await s.run();s.answer();await s.run();
 assert.deepEqual(s.moves,[587,587,313]);assert.match(s.x[output],/двух ответов/);assert.equal(s.messages.length,2);
});
test('a bystander cannot answer for the author, partial progress resets the count',async()=>{
 const s=lab();await s.run();s.answer('info purpose pd',88);await s.run();s.answer('info');await s.run();
 s.answer();await s.run();s.answer('pd purpose');await s.run();assert.deepEqual(s.moves,[587,587,587,587,313]);
});
test('restart after lost comment and lost move receipts produces no duplicate',async()=>{
 const s=lab();s.failComment=s.lost=true;await assert.rejects(s.run(),/lost comment/);await s.run();await s.run();
 assert.equal(s.calls,1);assert.equal(s.messages.length,1);assert.deepEqual(s.moves,[587]);
});
test('cancellation before stage transition wins',async()=>{
 const s=lab();s.onComment=()=>s.x[P+'CANCELLED_COMMAND_ID']=100;await s.run();assert.deepEqual(s.moves,[]);
});
test('wrong robot or wrong recipient never receives an assignment',async()=>{
 const s=lab();s.stage.tasks[0].users=[{id:'U1'}];await assert.rejects(s.run(),/WRONG_CLARIFICATION_ROUTE/);assert.equal(s.messages.length,0);
});
test('no assignment after handoff, or for accountants, other documents or lawyer changes',async()=>{
 for(const init of [{stageId:313},{[P+'DOCUMENT_TYPE']:2415},{[P+'DOCUMENT_TYPE']:2421},{[P+'LEGAL_PROJECT']:[{id:23}]}]){
   const s=lab();Object.assign(s.x,init);await s.run();assert.equal(s.messages.length,0);assert.deepEqual(s.moves,[]);
 }
});
test('provider retries never count as manager rounds',async()=>{
 const s=lab();s.fail=true;for(const n of [0,60000,365000]){s.now=n;await s.run()}
 assert.deepEqual(s.moves,[313]);assert.equal(s.messages.length,0);
});
test('manager sees safe factual prompts only, not specialist review, arbitrary AI output or duplicated evidence',()=>{
 const x={task:'NDA'},r={profile:'nda',questions:[{key:'purpose',text:'[USER=1]private[/USER]'},{key:'pd',text:'pd'},{key:'clause',text:'clause'}]};
 let a={...empty(),questions:r.questions.map(q=>q.text),rows:[{field:'pd',value:'нет'}]};
 const plan=()=>managerQuestions(x,r,a,{questions:{}},[]);
 assert.deepEqual(plan(),['purpose']);assert.doesNotMatch(questionText(plan()),/private|USER/);
 a.stops.push('Нужно проверить форму клиента.');assert.deepEqual(plan(),[]);
});
test('a standard frame omits only order data, no edit to the source or implicit change to legal risks',()=>{
 const base={analyze:()=>({...empty(),profile:'work',title:'Договор',state:'clarify',facts:{template:'наша',mode:'новый рамочный договор'},questions:[{key:'price'},{key:'payment'},{key:'phases'}]})};
 const apply=task=>scopedRules(base).analyze({type:2407,task});
 assert.equal(apply('Только рамочный договор на ИИ-агента на OSMI AI').draft,'work');
 assert.ok(apply('Только рамочный договор на ИИ-агента на OSMI AI и сразу приложение').questions.length);
 assert.ok(apply('Только рамочный договор на иное ПО').questions.length);
});
