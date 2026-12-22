import {createHash} from 'node:crypto';
import {mkdir,readFile,writeFile,rename} from 'node:fs/promises';
import {join} from 'node:path';
import {P,requestIssues} from './legal-policy.mjs';
import {cancellationRequested} from './legal-email.mjs';
import {extractForIntake} from './legal-astra.mjs';
import {draftField,fileId,unavailable,digest,scopeObservations,contactSheet} from './legal-word.mjs';
import {readAttachment} from './legal-intake-files.mjs';
import {scopedRules,managerQuestions,questionText,roundFor} from './legal-clarification.mjs';

export const output=P+'AI_ANALYSIS';
const routes=new Set([2401,2403,2405,2407,2409,2411,2413]);
const hash=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const refs=v=>[v].flat().filter(f=>f&&Number(f.id)>0);
const empty=v=>v==null||v===''||v===false||(Array.isArray(v)&&!v.length);
const clean=s=>String(s??'').replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]+/g,' ')
 .replace(/\s+/g,' ').trim().replaceAll('<','‹').replaceAll('>','›').replaceAll('[','［').replaceAll(']','］');
const cardText=v=>String(v||'').replaceAll('\r','').trim();
const clip=(s,len)=>s.length>len?s.slice(0,len-1)+'…':s;
const review='Проверка юриста обязательна. Документ не согласован.';
const stale='Исходные данные изменились. Предыдущий разбор снят, готовится новый.';
const failed='Автоматический разбор не завершён после повторных попыток. Юристу нужно проверить исходные материалы вручную. Повторно создавать заявку не нужно.';
const sourceFiles=item=>[...refs(item[P+'BASE_CONTRACT_FILE']),...refs(item[P+'SOURCE_FILES'])];
export function eligible(item,minId=1){
 return Number(item?.typeId)===57&&Number.isSafeInteger(Number(item.id))&&Number(item.id)>=minId&&
   [311,313].includes(Number(item.stageId))&&routes.has(Number(item[P+'DOCUMENT_TYPE']))&&
   Number(item.createdBy)>0&&!Number(item[P+'CANCELLED_COMMAND_ID'])&&
   empty(item[P+'LEGAL_PROJECT'])&&empty(item[P+'CLIENT_RETURN_FILE'])&&!item[P+'CLIENT_REVIEW_KEY']&&
   !item[P+'VERSION_KEY']&&!requestIssues(item).length;
}

export async function loadRules(){
 const {intakeRules}=await import('../../.intake-rules/legal-review-bind.mjs');
 const rules=intakeRules();
 if(typeof rules.reviewEvidence!=='function')throw Error('Missing intake review rules');
 return rules;
}

// Only input digests, attempt counters and delivery receipts persist here.
export function receiptStore(dir){
 const path=id=>{if(!/^[1-9]\d*$/.test(String(id)))throw Error('INVALID_ID');return join(dir,id+'.json')};
 return {
  async get(id){try{return JSON.parse(await readFile(path(id),'utf8'))}catch(e){if(e.code==='ENOENT')return null;throw e}},
  async put(id,data){
   await mkdir(dir,{recursive:true,mode:0o700});
   const dest=path(id);
   await writeFile(dest+'.tmp',JSON.stringify(data),{mode:0o600});
   await rename(dest+'.tmp',dest);
  }
 };
}

function render(r,request,found,files,warnings,rules,reviewData=rules.reviewEvidence(r,request,found,rules)){
 const {labels,questions,stops,checks}=reviewData;
 const evidence=[],seen=new Set();
 for(const o of reviewData.rows){
   const id=o.source, index=Number(id.split('-')[1]);
   const where=id==='request'?'задание':id.startsWith('manager-')?'ответ менеджера '+(index+1):
     'файл '+(index+1)+' · '+clip(clean(files[index]?.name),75);
   const tag=o.historical||o.proposed||o.uncertain||o.rev?' · '+o.status:'';
   const line=clean(labels[o.field])+' — '+clip(clean(o.value),320)+' ('+where+tag+')';
   if(!seen.has(line)){evidence.push(line);seen.add(line)}
 }
 const section=(name,lines)=>lines.length?'\n\n'+name+'\n'+[...new Set(lines)].map(s=>'• '+clean(s)).join('\n'):'';
 const intro='Предварительный разбор · '+clean(r.title)+'\n'+review+
    section('Ограничения проверки',warnings)+section('Сверить прежде всего',stops);
 const gap=section('Возможные уточнения после сверки с оригиналами',questions);
 const reviewChecks=section('Проверить юристу',checks);
 const facts=section('Сведения из заявки и документов',evidence.length?evidence:['Однозначные значения не найдены.']);
 const body=intro+facts+gap+reviewChecks;
 if(body.length<=14500)return body;
 // Long evidence lists must not push review warnings and questions out of the field.
 return clip(intro+gap+reviewChecks+facts,14350)+'\n\nПоказана часть разбора. Проверьте исходные материалы полностью.';
}

function inputKey(item,feed){
 const keys=['DOCUMENT_TYPE','REQUEST_TEXT','COUNTERPARTY_NAME','CLIENT_EMAIL','CONTRACT_URL','PROJECT_URL','DUE_DATE'];
 return hash([item.id,item.createdBy,...keys.map(k=>item[P+k]??null),...['BASE_CONTRACT_FILE','SOURCE_FILES'].map(k=>
   refs(item[P+k]).map(f=>[String(f.id),String(f.version||'')])),feed]);
}
function managerFeed(item,rows){
 return rows.filter(r=>r.action==='comment'&&Number(r.userId)===Number(item.createdBy))
   // RPA strips bracketed annotations in textDescription. The integration
   // may be the test item's author, so exclude its raw comments first.
   .filter(r=>!/\[legal-[^\]]+\]/i.test(String(r.description??'')))
   .sort((a,b)=>Number(a.id)-Number(b.id))
   .map(r=>({authorId:Number(r.userId),text:String(r.textDescription??r.description??'').trim()}))
   .filter(r=>r.text&&!/\[legal-[^\]]+\]/i.test(r.text));
}
export class LegalIntake {
 constructor({api,controls,lease,rules,drafts,receipts,captureReview,infer=extractForIntake,parse=readAttachment,now=Date.now,
              allowed=new Set(),minId=1,log=()=>{},stopped=()=>false,clarify=false}){
  Object.assign(this,{api,controls,lease,rules,drafts,receipts,captureReview,infer,parse,now,allowed,minId,log,stopped});
  this.clarify=clarify;
  if(clarify)this.rules=scopedRules(rules);
  this.pending=new Map();
  this.paired=new Map();
 }
 async snapshot(id,observeReview=false){
  if(this.stopped()||(this.allowed.size&&!this.allowed.has(String(id))))return;
  const item=await this.api.getItem(id);
  if(String(item?.id)!==String(id))return;
  if(!eligible(item,this.minId)){
   if(observeReview&&this.captureReview&&Number(item.typeId)===57&&Number(id)>=this.minId&&
      [311,313].includes(Number(item.stageId))&&routes.has(Number(item[P+'DOCUMENT_TYPE']))&&
      fileId(item)&&refs(item[P+'LEGAL_PROJECT']).length===1&&!Number(item[P+'CANCELLED_COMMAND_ID'])){
    const key=hash([fileId(item),refs(item[P+'LEGAL_PROJECT'])[0].id,inputKey(item,[])]);
    if(this.paired.get(String(id))===key)return;
    const rows=await this.controls.timeline(id);
    if(rows.some(r=>Number(r.typeId)!==57||Number(r.itemId)!==Number(id))||cancellationRequested(item,rows)||this.stopped())return;
    if(await this.captureReview(item,inputKey(item,managerFeed(item,rows)))){
     if(this.paired.size>=500)this.paired.clear();
     this.paired.set(String(id),key);
     this.log({event:'review_pair_verified',itemId:id});
    }
   }
   return;
  }
  const rows=await this.controls.timeline(id);
  if(rows.some(r=>Number(r.typeId)!==57||Number(r.itemId)!==Number(id))||cancellationRequested(item,rows))return;
  const feed=managerFeed(item,rows);
  const returned=this.clarify&&Number(item.stageId)===311?rows.reduce((last,e)=>
   (e.action==='stage_change'||e.action==='task_complete')&&
   Number(e.data?.stageFrom?.id)===587&&Number(e.data?.stageTo?.id)===311?
    Math.max(last,Number(e.id)||0):last,0):0;
  return {item,feed,returned,key:inputKey(item,feed)};
 }
 async current(first){
  const latest=await this.snapshot(first.item.id);
  return latest&&first.key===latest.key&&first.returned===latest.returned&&Number(first.item.stageId)===Number(latest.item.stageId)&&
    fileId(first.item)===fileId(latest.item)&&cardText(first.item[output])===cardText(latest.item[output])?latest:null;
 }
 async analyze(first){
  const {item,feed}=first, files=sourceFiles(item), documents=[],warnings=[];
  if(files.length>10||new Set(files.map(f=>String(f.id))).size!==files.length)
    return 'Проверьте комплект вручную. Обнаружены повторные вложения или более десяти файлов. '+review;
  let size=0;
  for(const f of files){
    const file=await this.api.download(f,20*1024*1024);
    let parsed;
    try{parsed=await this.parse(file.bytes)}catch{
      return 'Не удалось полностью прочитать вложение «'+clip(clean(file.name),100)+'». Юристу нужно проверить оригинал. Поддерживаются DOCX и PDF. Вопросы менеджеру не отправлены.';
    }
    if(!parsed?.text?.trim())throw Error('EMPTY_SOURCE');
    size+=parsed.text.length;
    if(size>140000)return 'Текст комплекта превышает лимит разбора. Юристу нужно проверить документы целиком.';
    if(parsed.ocr)warnings.push('В файле «'+clip(clean(file.name),90)+'» есть распознанный текст. Проверьте цифры и реквизиты по оригиналу.');
    documents.push({id:String(f.id),text:parsed.text,name:file.name});
  }
  if(item[P+'CONTRACT_URL']&&!refs(item[P+'BASE_CONTRACT_FILE']).length)warnings.push('Договор указан ссылкой. Содержимое ссылки не проверено, сверьте оригинал вручную.');
  if(item[P+'PROJECT_URL'])warnings.push('Ссылка на проект не открывалась автоматически.');
  // The existing preview rules refer to the preparation step as 313.
  const x=this.rules.fromRpa({...item,stageId:313},{feed,documents});
  const r=this.rules.analyze(x),request=this.rules.extractionRequest(x);
  if(!request){
   const body=[review,r.brief,...r.stops,...r.questions.map(q=>q.text)].filter(Boolean).map(clean).join('\n');
   return {body,missing:this.clarify&&r.questions.some(q=>q.key==='kind')&&!r.stops.length?['kind']:[]};
  }
  if(request.context.sources.length>40||request.context.sources.some(s=>s.text.length>120000)||
    request.context.sources.reduce((n,s)=>n+s.text.length,0)>140000)
    return 'Объём источников превышает лимит разбора. Проверьте исходные материалы целиком.';
  if(!await this.current(first))return;
  const answer=await this.infer(request.context);
  const observations=scopeObservations(r,this.rules.verifyExtraction(request,answer.result));
  const sheet=this.drafts&&contactSheet(x,this.rules,warnings);
  const target=sheet?.analysis||r;
  const reviewed=this.rules.reviewEvidence(target,request,observations,this.rules);
  if(sheet)reviewed.checks.push('Реквизиты взяты из отдельной карточки контрагента. Сверьте банк, адрес и полномочия подписанта по оригиналу.');
  const body=render(target,request,observations,documents,warnings,this.rules,reviewed);
  const missing=this.clarify&&Number(item.stageId)===311?managerQuestions(sheet?.input||x,target,reviewed,this.rules,warnings):[];
  if(!this.drafts||missing.length)return {body,missing};
  let draft;
  try{
   draft=await this.drafts.make(first,sheet?.input||x,target,reviewed,this.rules,warnings);
   if(draft.bytes){
    if(!await this.current(first))return;
    draft.staged=await this.drafts.stage(first,draft);
   }
  }catch{this.log({event:'draft_unavailable',itemId:item.id});draft={message:unavailable}}
  return {body:draft.message+'\n\n'+body,draft:draft.bytes?draft:null};
 }
 async deliver(first,body,draft){
  const id=first.item.id;
  await this.lease.assert();
  if(!await this.current(first)||this.stopped())return false;
  const fields={[output]:body};
  if(draft)fields[draftField]=[draft.filename,draft.bytes.toString('base64')];
  else if(fileId(first.item))fields[draftField]='';
  try{await this.api.updateItem(id,fields)}catch{/* Read back even after a timeout. */}
  const read=await this.api.getItem(id);
  if(cardText(read[output])!==cardText(body)||(!draft&&fileId(read)))throw Error('WRITE_NOT_CONFIRMED');
  first.item[draftField]=read[draftField];
  return true;
 }
 async handoff(first){
  // Native preparation tasks are created by the stage, never duplicated here.
  if(Number(first.item.stageId)!==311)return;
  if(this.clarify){
   const record=await this.receipts.get(first.item.id);
   if(record?.key!==first.key||record.result!==hash(cardText(first.item[output])))return;
   const pending=record.wait;
   if(pending){
    if(first.returned!==pending.returned||!await this.current(first)||this.stopped())return;
    const id=first.item.id,stage=(await this.api.call('rpa.stage.get',{id:587})).result.stage;
    const task=stage?.tasks?.[0];
    if(Number(stage?.id)!==587||Number(stage.typeId)!==57||stage.code!=='manager_clarify_ai'||
       stage.tasks?.length!==1||task.robotType!=='RpaReviewActivity'||task.users?.length!==1||
       task.users[0].id!=='{{Кем создан}}'||task.title!=='Менеджер: дополнить заявку для AI'||
       !stage.possibleNextStages.map(Number).includes(311))throw Error('WRONG_CLARIFICATION_ROUTE');
    const marker='[legal-ask:'+id+':'+pending.round+':'+first.key.slice(0,12)+']';
    const ask='Для подготовки документа нужно уточнить данные.\n'+questionText(pending.keys)+
      '\nОтветьте в ленте и сохраните нужные файлы в карточке. Затем нажмите «Данные дополнены».';
    if(!await this.current(first)||this.stopped())return;
    await this.controls.commentOnce(id,marker,ask);
    await this.lease.assert();
    if(!await this.current(first)||this.stopped())return;
    try{await this.api.updateItem(id,{stageId:587})}catch{
     if(Number((await this.api.getItem(id)).stageId)!==587)throw Error('CLARIFICATION_UNCONFIRMED');
    }
    this.log({event:'intake_waiting_manager',itemId:id,round:pending.round,count:pending.keys.length});
    return;
   }
  }
  if(Number(first.item.createdBy)===1&&(first.item[P+'PROCESS_STATUS']==='TEST_ONLY'||
     (String(first.item[P+'NAME']).startsWith('ТЕСТ AI 57 ·')&&first.item[P+'CLIENT_EMAIL']==='intake@example.test')))return;
  await this.lease.assert();
  if(!await this.current(first)||this.stopped())return;
  try{await this.api.updateItem(first.item.id,{stageId:313})}
  catch{if(Number((await this.api.getItem(first.item.id)).stageId)===311)throw Error('HANDOFF_UNCONFIRMED')}
 }
 process(id){
  const key=String(id);
  if(this.pending.has(key))return this.pending.get(key);
  const p=this.run(id).finally(()=>this.pending.delete(key));
  this.pending.set(key,p);return p;
 }
 async run(id){
  const first=await this.snapshot(id,true);
  if(!first)return;
  const record=await this.receipts.get(id);
  const reply=this.clarify&&record?.wait&&first.returned>record.wait.returned;
  let state=record?.key===first.key&&!reply?record:{key:first.key,attempt:0,previous:record?.wait||record?.previous};
  const existing=cardText(first.item[output]);
  const visible=fileId(first.item);
  // A successful update can outlive the HTTP response. Confirm the exact
  // document before handoff, even after a restart in the middle of a write.
  if(record?.pending&&this.drafts&&record.result===hash(existing)&&visible){
    if(record.key!==first.key){
     if(digest((await this.api.download(refs(first.item[draftField])[0])).bytes)!==record.pending.sha)return;
     record.fileId=visible;
    }else{
     const file=await this.drafts.confirm(first.item,record.pending);
     await this.receipts.put(id,{key:first.key,attempt:record.attempt,result:record.result,fileId:file});
     await this.handoff(first);return;
    }
  }
  if(visible&&record?.fileId!==visible){this.log({event:'draft_manual_edit',itemId:id});return}
  if(state.result&&state.result===hash(existing)&&!state.pending){
    if((state.fileId||'')!==visible)return;
    await this.handoff(first);return;
  }
  if(state.pending&&state.result===hash(existing)&&!visible){
    // A partial update must never claim a nonexistent draft.
    const corrected=unavailable+'\n\n'+existing.split('\n\n').slice(1).join('\n\n');
    if(!await this.deliver(first,corrected))return;
    first.item[output]=corrected;
    await this.receipts.put(id,{key:first.key,attempt:state.attempt,result:hash(corrected)});
    await this.handoff(first);return;
  }
  if(state.retryAt>this.now())return;
  if(existing&&existing!==stale&&record?.result!==hash(existing)){
    // Do not overwrite a manual correction.
    this.log({event:'intake_manual_edit',itemId:id});return;
  }
  if((existing||visible)&&(record?.key!==first.key||reply)&&existing!==stale){
    if(!await this.deliver(first,stale))return;
    first.item[output]=stale;
  }
  const attempt=state.attempt+1;
  await this.receipts.put(id,{key:first.key,attempt,retryAt:this.now()+210000,previous:state.previous});
  let body,draft,missing;
  try{
    const answer=attempt>3?failed:await this.analyze(first);
    if(answer&&typeof answer==='object')({body,draft,missing}=answer);
    else body=answer;
    if(!body)return;
  }catch(e){
    this.log({event:'intake_retry',itemId:id,attempt,reason:['INVALID_RESPONSE','PROVIDER','INVALID_INPUT'].includes(e.message)?e.message:'PROCESSING'});
    if(attempt<3){await this.receipts.put(id,{key:first.key,attempt,previous:state.previous,retryAt:this.now()+(attempt===1?60000:300000)});return}
    body=failed;
  }
  let wait;
  if(this.clarify&&Number(first.item.stageId)===311&&missing?.length&&!draft){
   const next=roundFor(state.previous,missing,first.key);
   const stop=next.stalls>=2;
   if(!stop)wait={...next,returned:first.returned};
   const lead=stop?'После двух ответов без уточнения фактов вопрос передан юристу. Открытые вопросы':
       'Менеджеру нужно дополнить заявку';
   body=clip(lead+'\n'+questionText(missing)+'\n\n'+body,14500);
  }
  const saved={key:first.key,attempt,result:hash(cardText(body)),...(wait?{wait}:{})};
  if(!await this.current(first))return;
  if(draft)saved.pending=draft.staged;
  await this.receipts.put(id,saved);
  try{
   if(!await this.deliver(first,body,draft))return;
  }catch(e){
   if(!draft||e.message!=='WRITE_NOT_CONFIRMED'||!await this.current(first))throw e;
   // If the card rejected the whole attachment update, retain the original
   // verified report and a clear fallback for the reviewer. Never retry an
   // ambiguous file write after a concurrent user change.
   body=unavailable+'\n\n'+body.split('\n\n').slice(1).join('\n\n');
   draft=null;
   await this.receipts.put(id,{key:first.key,attempt,result:hash(cardText(body))});
   if(!await this.deliver(first,body))return;
   this.log({event:'draft_write_rejected',itemId:id});
  }
  if(draft){
   const file=await this.drafts.confirm(first.item,draft.staged);
   await this.receipts.put(id,{key:saved.key,attempt,result:saved.result,fileId:file});
   this.log({event:'draft_verified',itemId:id,form:draft.kind});
  }
  this.log({event:body===failed?'intake_manual_review':'intake_saved',itemId:id,attempt});
  first.item[output]=body;
  await this.handoff(first);
 }
 async poll(){
  if(!await this.lease.acquire())return;
  let start=0;
  const ids=new Set();
  for(;;){
    const page=await this.api.call('rpa.item.list',{typeId:57,filter:{stageId:[311,313]},start,order:{id:'ASC'}});
    for(const i of page.result.items)if([311,313].includes(Number(i.stageId))&&Number(i.id)>=this.minId)ids.add(i.id);
    if(page.next===undefined)break;
    if(Number(page.next)<=start)throw Error('PAGINATION');
    start=Number(page.next);
  }
  for(const id of ids){
    if(this.stopped())return;
    try{await this.process(id)}catch{this.log({event:'intake_unavailable',itemId:id})}
  }
 }
}
