import {createHash} from 'node:crypto';
import {mkdir,readFile,writeFile,rename} from 'node:fs/promises';
import {join} from 'node:path';
import {P,requestIssues} from './legal-policy.mjs';
import {cancellationRequested} from './legal-email.mjs';
import {extractForIntake} from './legal-astra.mjs';
import {readAttachment} from './legal-intake-files.mjs';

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
 const [agent,extraction,policy]=await Promise.all([
   import('../../.intake-rules/agent.mjs'),import('../../.intake-rules/extraction.mjs'),import('../../.intake-rules/policy.mjs')]);
 return {...agent,...extraction,labels:policy.labels,profiles:policy.profiles};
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

function render(r,request,found,files,warnings){
 const evidence=[],seen=new Set();
 for(const o of found){
   const id=o.source, index=Number(id.split('-')[1]);
   const where=id==='request'?'задание':id.startsWith('manager-')?'ответ менеджера '+(index+1):
     'файл '+(index+1)+' · '+clip(clean(files[index]?.name),75);
   const line=clean(request.context.fields[o.field])+' — '+clip(clean(o.value),320)+' ('+where+')';
   if(!seen.has(line)){evidence.push(line);seen.add(line)}
 }
 const questions=r.questions.filter(q=>!found.some(o=>o.field===q.key)).map(q=>q.text).filter(Boolean);
 const conflicts=[];
 for(const k of new Set(found.map(o=>o.field))){
   const values=new Set(found.filter(o=>o.field===k).map(o=>clean(o.value).toLowerCase()));
   if(values.size>1)conflicts.push('Сверить разные значения поля «'+request.context.fields[k]+'».');
 }
 const section=(name,lines)=>lines.length?'\n\n'+name+'\n'+[...new Set(lines)].map(s=>'• '+clean(s)).join('\n'):'';
 const body='Предварительный разбор · '+clean(r.title)+'\n'+review+
    section('Ограничения проверки',warnings)+
    section('Сверить прежде всего',[...conflicts,...r.stops])+
    section('Сведения из заявки и документов',evidence.length?evidence:['Однозначные значения не найдены.'])+
    section('Возможные уточнения после сверки с оригиналами',questions)+
    section('Проверить юристу',r.checks);
 return body.length<=14500?body:body.slice(0,14350)+'\n\nПоказана часть разбора. Проверьте исходные материалы полностью.';
}

function inputKey(item,feed){
 const keys=['DOCUMENT_TYPE','REQUEST_TEXT','COUNTERPARTY_NAME','CLIENT_EMAIL','CONTRACT_URL','PROJECT_URL','DUE_DATE'];
 return hash([item.id,item.createdBy,...keys.map(k=>item[P+k]??null),...['BASE_CONTRACT_FILE','SOURCE_FILES'].map(k=>
   refs(item[P+k]).map(f=>[String(f.id),String(f.version||'')])),feed]);
}
function managerFeed(item,rows){
 return rows.filter(r=>r.action==='comment'&&Number(r.userId)===Number(item.createdBy))
   .sort((a,b)=>Number(a.id)-Number(b.id))
   .map(r=>({authorId:Number(r.userId),text:String(r.textDescription??r.description??'').trim()}))
   .filter(r=>r.text&&!/\[legal-[^\]]+\]/i.test(r.text));
}
export class LegalIntake {
 constructor({api,controls,lease,rules,receipts,infer=extractForIntake,parse=readAttachment,now=Date.now,
              allowed=new Set(),minId=1,log=()=>{},stopped=()=>false}){
  Object.assign(this,{api,controls,lease,rules,receipts,infer,parse,now,allowed,minId,log,stopped});
  this.pending=new Map();
 }
 async snapshot(id){
  if(this.stopped()||(this.allowed.size&&!this.allowed.has(String(id))))return;
  const item=await this.api.getItem(id);
  if(String(item?.id)!==String(id)||!eligible(item,this.minId))return;
  const rows=await this.controls.timeline(id);
  if(rows.some(r=>Number(r.typeId)!==57||Number(r.itemId)!==Number(id))||cancellationRequested(item,rows))return;
  const feed=managerFeed(item,rows);
  return {item,feed,key:inputKey(item,feed)};
 }
 async current(first){
  const latest=await this.snapshot(first.item.id);
  return latest&&first.key===latest.key&&Number(first.item.stageId)===Number(latest.item.stageId)&&
    cardText(first.item[output])===cardText(latest.item[output])?latest:null;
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
  if(!request)return [review,r.brief,...r.stops,...r.questions.map(q=>q.text)].filter(Boolean).map(clean).join('\n');
  if(request.context.sources.length>40||request.context.sources.some(s=>s.text.length>120000)||
    request.context.sources.reduce((n,s)=>n+s.text.length,0)>140000)
    return 'Объём источников превышает лимит разбора. Проверьте исходные материалы целиком.';
  if(!await this.current(first))return;
  const answer=await this.infer(request.context);
  const observations=this.rules.verifyExtraction(request,answer.result);
  return render(r,request,observations,documents,warnings);
 }
 async deliver(first,body){
  const id=first.item.id;
  await this.lease.assert();
  if(!await this.current(first)||this.stopped())return false;
  try{await this.api.updateItem(id,{[output]:body})}catch{/* Read back even after a timeout. */}
  const read=await this.api.getItem(id);
  if(cardText(read[output])!==cardText(body))throw Error('WRITE_NOT_CONFIRMED');
  return true;
 }
 async handoff(first){
  // Native preparation tasks are created by the stage, never duplicated here.
  if(Number(first.item.stageId)!==311)return;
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
  const first=await this.snapshot(id);
  if(!first)return;
  const record=await this.receipts.get(id);
  let state=record?.key===first.key?record:{key:first.key,attempt:0};
  const existing=cardText(first.item[output]);
  if(state.result&&state.result===hash(existing)){
    await this.handoff(first);return;
  }
  if(state.retryAt>this.now())return;
  if(existing&&existing!==stale&&record?.result!==hash(existing)){
    // Do not overwrite a manual correction.
    this.log({event:'intake_manual_edit',itemId:id});return;
  }
  if(existing&&record?.key!==first.key&&existing!==stale){
    if(!await this.deliver(first,stale))return;
    first.item[output]=stale;
  }
  const attempt=state.attempt+1;
  await this.receipts.put(id,{key:first.key,attempt,retryAt:this.now()+210000});
  let body;
  try{
    body=attempt>3?failed:await this.analyze(first);
    if(!body)return;
  }catch(e){
    this.log({event:'intake_retry',itemId:id,attempt,reason:['INVALID_RESPONSE','PROVIDER','INVALID_INPUT'].includes(e.message)?e.message:'PROCESSING'});
    if(attempt<3){await this.receipts.put(id,{key:first.key,attempt,retryAt:this.now()+(attempt===1?60000:300000)});return}
    body=failed;
  }
  const saved={key:first.key,attempt,result:hash(cardText(body))};
  if(!await this.current(first))return;
  await this.receipts.put(id,saved);
  if(!await this.deliver(first,body))return;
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
