import {formatErrorMessage} from './legal-error-message.mjs';
import {createHash} from 'node:crypto';
import {P,validEmail} from './legal-policy.mjs';

const hash=v=>createHash('sha256').update(v).digest('hex');
const canonical=v=>JSON.stringify(v,(_k,x)=>x&&typeof x==='object'&&!Array.isArray(x)?Object.fromEntries(Object.keys(x).sort().map(k=>[k,x[k]])):x);
const refs=v=>(Array.isArray(v)?v:[v]).filter(x=>x&&Number(x.id)>0);
export class EmailError extends Error{constructor(code){super(code);this.code=code;}}
export function cancellationRequested(item,rows){
 return rows.some(r=>r.action==='comment'&&[1,Number(item.createdBy)].includes(Number(r.userId))&&/^\s*ОТМЕНИТЬ ЗАЯВКУ:\s*\S[\s\S]{2,999}\s*$/iu.test(String(r.textDescription??r.description)));
}
export function emailStage(item){
 const stage=Number(item.stageId),from=Number(item.previousStageId),billing=['2417','2419','2421'].includes(String(item[P+'DOCUMENT_TYPE']));
 const sending=billing?335:345,channel=String(item[P+'SIGNING_CHANNEL']);
 // EDO email follows Anna's upload confirmation; email-only is automatic.
 return ([sending].includes(stage)&&['2425','2427'].includes(channel))||(stage===341&&from===sending);
}
export function makeEmailEnvelope(item,receipt,input,{sender='notifications@osmi-ai.ru'}={}){
 if(!emailStage(item)||!['2423','2425','2427'].includes(String(item[P+'SIGNING_CHANNEL']))||sender!=='notifications@osmi-ai.ru')throw new EmailError('EMAIL_ROUTE_INVALID');
 const billing=['2417','2419','2421'].includes(String(item[P+'DOCUMENT_TYPE'])),from=billing?333:327,target=billing?335:345;
 if(receipt?.schema!==1||Number(receipt.typeId)!==57||String(receipt.itemId)!==String(item.id)||receipt.from!==from||receipt.target!==target||receipt.input!==input)throw new EmailError('EMAIL_APPROVAL_CHANGED');
 if(!item[P+'PACKAGE_VERSION_KEY']||item[P+'PACKAGE_APPROVED_KEY']!==item[P+'PACKAGE_VERSION_KEY'])throw new EmailError('EMAIL_APPROVAL_REQUIRED');
 if(!billing&&(!item[P+'VERSION_KEY']||item[P+'HEAD_APPROVED_KEY']!==item[P+'VERSION_KEY']||item[P+'CLIENT_APPROVED_KEY']!==item[P+'VERSION_KEY']))throw new EmailError('EMAIL_APPROVAL_REQUIRED');
 const raw=[item[P+'MANAGER_EMAIL'],item[P+'CLIENT_EMAIL'],item[P+'CONTRACT_EMAIL']||item[P+'CLIENT_EMAIL'],'buhgalter@osmi-it.ru'].map(x=>String(x||'').trim().toLowerCase());
 if(raw.some(x=>!validEmail(x)))throw new EmailError('EMAIL_RECIPIENT_INVALID');
 const recipients=[...new Set(raw)],to=[...new Set([raw[1],raw[2]])],cc=[...new Set([raw[0],raw[3]])].filter(a=>!to.includes(a)),files=refs(item[P+'EMAIL_FILES']);
 const expected=String(item[P+'DOCUMENT_TYPE'])==='2421'?2:1;
 if(files.length!==expected||new Set(files.map(x=>String(x.id))).size!==expected)throw new EmailError('EMAIL_FILES_REQUIRED');
 const attachments=files.map(f=>{const r=(receipt.files||[]).filter(r=>r.slot==='EMAIL_FILES'&&String(r.sourceId)===String(f.id));if(r.length!==1||!/^[a-f0-9]{64}$/.test(r[0].sha256)||!Number(r[0].blobId))throw new EmailError('EMAIL_FILES_NOT_APPROVED');return{sourceId:String(f.id),blobId:String(r[0].blobId),sha256:r[0].sha256};});
 const kind=({'2417':'Счёт','2419':'Акт','2421':'Счёт и акт'})[String(item[P+'DOCUMENT_TYPE'])]||'Документы';
 const counterparty=String(item[P+'COUNTERPARTY_NAME']||'').replace(/[\r\n]/g,' ').slice(0,200);
 const subject=`${kind} — ОСМИ-ИТ — ${counterparty} — заявка №${item.id}`;
 const text='Добрый день!\n\nНаправляем согласованный комплект документов во вложении.\n\nПожалуйста, отвечайте всем участникам переписки и сохраняйте адресатов в копии. Этот адрес используется для автоматической отправки и не обслуживается сотрудником. Для ответа используйте «Ответить всем»; в поле ответа указаны все участники переписки.\n\nС уважением,\nООО «ОСМИ-ИТ»\nbuhgalter@osmi-it.ru';
 const envelope={schema:1,typeId:57,itemId:String(item.id),sender,to,cc,recipients,replyTo:recipients.filter(a=>a!==sender),subject,text,approvalInput:input,packageVersion:item[P+'PACKAGE_VERSION_KEY'],channel:String(item[P+'SIGNING_CHANNEL']),attachments};
 const key=hash(canonical(envelope));return{...envelope,key,messageId:`<legal57-${item.id}-${key}@osmi-ai.ru>`};
}
export function knownNotSent(error){
 if(['CONN','EHLO','HELO','STARTTLS','AUTH PLAIN','AUTH LOGIN','AUTH XOAUTH2'].includes(String(error.command)))return true;
 return Number(error.responseCode)>=400&&Number(error.responseCode)<=599&&['MAIL FROM','RCPT TO','DATA'].includes(String(error.command));
}
const messages={
 EMAIL_ROUTE_INVALID:'Отправка остановлена: проверьте способ обмена и текущий этап заявки.',
 EMAIL_APPROVAL_CHANGED:'После проверки менеджером изменились документы, адресаты или данные отправки. Нужна повторная проверка комплекта.',
 EMAIL_APPROVAL_REQUIRED:'Перед отправкой менеджер должен проверить текущий комплект.',
 EMAIL_RECIPIENT_INVALID:'Проверьте email менеджера и представителя клиента: для отправки нужны корректные адреса.',
 EMAIL_FILES_REQUIRED:'Для отправки нужен полный комплект PDF с подписью и печатью.',
 EMAIL_FILES_NOT_APPROVED:'Файлы для письма не совпадают с проверенным менеджером комплектом. Повторите проверку комплекта.',
 EMAIL_FILE_CHANGED:'Контрольная копия вложения изменилась. Письмо не отправлено; передайте комплект на повторную проверку.',
 EMAIL_NOT_CONFIGURED:'Автоматическая почта ещё не подключена. Отправка не выполнялась.',
 EMAIL_UNCERTAIN:'Почтовый сервер не подтвердил результат однозначно. Автоматический повтор остановлен, чтобы не отправить письмо дважды. Анне нужно проверить отправку по идентификатору письма.',
 EMAIL_RETRIES_EXHAUSTED:'Почтовый сервер отклонил отправку после трёх попыток. Анне нужно проверить подключение и адресатов. Уже принятые адресаты повторное письмо не получат.'
};

// Every SMTP attempt has an immutable intent and result on Bitrix Disk.
// An intent without a result is deliberately NOT retried after a crash.
export class LegalEmailWorker{
 constructor(api,store,lease,controls,{transport,approvedInput,packageReady,now=Date.now,retryMs=300000}={}){Object.assign(this,{api,store,lease,controls,transport,approvedInput,packageReady,now,retryMs});this.locks=new Map();}
 process(id){const next=(this.locks.get(String(id))||Promise.resolve()).catch(()=>{}).then(()=>this.perform(id));this.locks.set(String(id),next);return next.finally(()=>{if(this.locks.get(String(id))===next)this.locks.delete(String(id));});}
 async approval(item,folder){
  let key=String(item[P+'HANDOFF_RECEIPT_KEY']||'');
  for(let n=0;n<2;n++){
   if(!/^[a-f0-9]{64}$/.test(key))throw new EmailError('EMAIL_APPROVAL_REQUIRED');
   const file=await this.store.find(folder,`handoff-${key}.json`);if(!file)throw new EmailError('EMAIL_APPROVAL_REQUIRED');
   const r=await this.store.readJson(file);
   if(r.managerApprovalReceipt){key=r.managerApprovalReceipt;continue;}
   return r;
  }
  throw new EmailError('EMAIL_APPROVAL_CHANGED');
 }
 async stillCurrent(id,key){
  await this.lease.assert();const item=await this.api.getItem(id);
  if([315,317].includes(Number(item.stageId))||cancellationRequested(item,await this.controls.timeline(id)))return{cancelled:true};
  if(!this.packageReady(item))throw new EmailError('EMAIL_FILES_REQUIRED');
  const folder=await this.store.folder(id),receipt=await this.approval(item,folder),envelope=makeEmailEnvelope(item,receipt,this.approvedInput(item));
  if(key&&envelope.key!==key)throw new EmailError('EMAIL_APPROVAL_CHANGED');
  return{item,folder,receipt,envelope};
 }
 async status(id,code,text){
  const item=await this.api.getItem(id);if([315,317].includes(Number(item.stageId)))return;
  const display=code?formatErrorMessage(item,{problem:text,next:code==='EMAIL_UNCERTAIN'?'Анне нужно проверить результат отправки по идентификатору письма. Автоматический повтор остановлен, чтобы избежать дубля.':code==='EMAIL_NOT_CONFIGURED'?'Администратору нужно проверить почтовое подключение. Автоматическая отправка пока не подтверждена.':'Исправьте указанную причину в текущей заявке; затем продолжите её обработку.',responsible:code==='EMAIL_NOT_CONFIGURED'?'Администратор автоматизации':/APPROVAL|RECIPIENT/.test(code)?'Менеджер заявки':'Анна — документооборот'}).content:text;
  if(item[P+'EMAIL_STATUS']===display)return;
  await this.lease.assert();await this.api.updateItem(id,{[P+'EMAIL_STATUS']:display});
  if(code)for(const user of new Set([17,1,Number(item.createdBy)].filter(x=>x>0))){await this.lease.assert();await this.api.call('im.notify.system.add',{USER_ID:user,MESSAGE:`${display}\n[URL=https://myosminozhka.bitrix24.ru/rpa/item/57/${id}/]Открыть заявку[/URL]`});}
 }
 async perform(id){
  const item=await this.api.getItem(id);if(!emailStage(item))return{skipped:true};
  try{return await this.send(id);}catch(e){if(!(e instanceof EmailError))throw e;await this.status(id,e.code,messages[e.code]||messages.EMAIL_UNCERTAIN);return{held:true,code:e.code};}
 }
 async send(id){
  const checked=await this.stillCurrent(id);if(checked.cancelled)return{cancelled:true};
  const {folder,envelope}=checked,key=envelope.key,prefix=`email-${key}`;
  const stored=await this.store.find(folder,`${prefix}-envelope.json`);
  if(stored){if(canonical(await this.store.readJson(stored))!==canonical(envelope))throw new EmailError('EMAIL_APPROVAL_CHANGED');}
  else{await this.lease.assert();await this.store.putJson(folder,`${prefix}-envelope.json`,envelope);}
  const accepted=new Set();let attempt=0;
  for(let n=1;n<=3;n++){
   const intent=await this.store.find(folder,`${prefix}-${n}-intent.json`);if(!intent){attempt=n;break;}
   const prior=await this.store.readJson(intent),resultFile=await this.store.find(folder,`${prefix}-${n}-result.json`);
   if(!resultFile)throw new EmailError('EMAIL_UNCERTAIN');
   const result=await this.store.readJson(resultFile);
   if(prior.key!==key||result.key!==key||!Array.isArray(result.accepted)||result.accepted.some(x=>!envelope.recipients.includes(x)))throw new EmailError('EMAIL_UNCERTAIN');
   for(const a of result.accepted)accepted.add(a);
   if(accepted.size===envelope.recipients.length)return this.confirm(id,envelope);
   if(result.retryAt>this.now())return{waiting:true};
  }
  if(!attempt)throw new EmailError('EMAIL_RETRIES_EXHAUSTED');
  if(!this.transport)throw new EmailError('EMAIL_NOT_CONFIGURED');
  // Verify authentication before writing a send intent; no message is sent here.
  if(this.verifyAfter&&this.verifyAfter>this.now())return{waiting:true};
  try{if(!this.transportVerified){await this.transport.verify();this.transportVerified=true;}}catch{this.verifyAfter=this.now()+this.retryMs;await this.status(id,'EMAIL_NOT_CONFIGURED',messages.EMAIL_NOT_CONFIGURED);return{waiting:true};}
  const content=[];let total=0;
  for(const [index,a]of envelope.attachments.entries()){
   const {bytes}=await this.store.read({ID:a.blobId},20*1024*1024);
   if(hash(bytes)!==a.sha256||bytes.subarray(0,5).toString()!=='%PDF-')throw new EmailError('EMAIL_FILE_CHANGED');
   total+=bytes.length;if(total>20*1024*1024)throw new EmailError('EMAIL_FILES_REQUIRED');
   content.push({filename:`OSMI-${id}-${index+1}.pdf`,content:bytes,contentType:'application/pdf'});
  }
  const current=await this.stillCurrent(id,key);if(current.cancelled)return{cancelled:true};
  const pending=envelope.recipients.filter(a=>!accepted.has(a));
  await this.lease.assert();await this.store.putJson(folder,`${prefix}-${attempt}-intent.json`,{schema:1,key,attempt,pending,startedAt:this.now(),messageId:envelope.messageId});
  // The intent is durable. Last cancellation/context check immediately before SMTP.
  const last=await this.stillCurrent(id,key);
  if(last.cancelled){await this.store.putJson(folder,`${prefix}-${attempt}-result.json`,{schema:1,key,attempt,accepted:[],notSent:true,cancelled:true,retryAt:this.now()});return{cancelled:true};}
  await this.lease.assert();let info;
  try{info=await this.transport.send({...envelope,recipients:pending,attachments:content});}
  catch(e){
   if(!knownNotSent(e))throw new EmailError('EMAIL_UNCERTAIN');
   await this.lease.assert();await this.store.putJson(folder,`${prefix}-${attempt}-result.json`,{schema:1,key,attempt,accepted:[],notSent:true,retryAt:this.now()+this.retryMs});
   await this.status(id,undefined,'Почтовый сервер отклонил отправку. Повторим попытку через пять минут.');return{retry:true};
  }
  const normalize=xs=>(xs||[]).map(x=>String(typeof x==='string'?x:x.address||'').toLowerCase());
  const ok=normalize(info.accepted),rejected=normalize(info.rejected);
  if(ok.some(x=>!pending.includes(x))||rejected.some(x=>!pending.includes(x))||new Set([...ok,...rejected]).size!==pending.length||ok.some(x=>rejected.includes(x)))throw new EmailError('EMAIL_UNCERTAIN');
  await this.lease.assert();await this.store.putJson(folder,`${prefix}-${attempt}-result.json`,{schema:1,key,attempt,accepted:ok,rejected,messageId:envelope.messageId,acceptedAt:this.now(),retryAt:this.now()+this.retryMs});
  ok.forEach(x=>accepted.add(x));
  if(accepted.size===envelope.recipients.length)return this.confirm(id,envelope);
  await this.status(id,undefined,'Письмо принято для части адресатов. Повторим отправку только оставшимся адресатам через пять минут.');return{partial:true};
 }
 async confirm(id,envelope){
  await this.lease.assert();const item=await this.api.getItem(id);
  const fields={[P+'EMAIL_STATUS']:'Почтовый сервер принял письмо для всех адресатов. Это подтверждает отправку, но не прочтение и не гарантирует доставку во входящие.',[P+'EMAIL_SEND_KEY']:envelope.key,[P+'EMAIL_MESSAGE_ID']:envelope.messageId};
  if(Object.entries(fields).some(([k,v])=>item[k]!==v))await this.api.updateItem(id,fields);
  return{sent:true,key:envelope.key,messageId:envelope.messageId,cancelled:Number(item.stageId)===317};
 }
}

export function createSmtpEmailTransport(env,createTransport){
 if(env.LEGAL_SMTP_USER!=='notifications@osmi-ai.ru'||env.LEGAL_SMTP_HOST!=='mail.hosting.reg.ru'||String(env.LEGAL_SMTP_PORT)!=='465'||!env.LEGAL_SMTP_PASSWORD)throw new EmailError('EMAIL_NOT_CONFIGURED');
 let transport;
 const get=async()=>{if(!transport){const factory=createTransport||(await import('nodemailer')).default.createTransport;transport=factory({host:env.LEGAL_SMTP_HOST,port:465,secure:true,auth:{user:env.LEGAL_SMTP_USER,pass:env.LEGAL_SMTP_PASSWORD},tls:{minVersion:'TLSv1.2',rejectUnauthorized:true},connectionTimeout:15000,greetingTimeout:15000,socketTimeout:30000,disableFileAccess:true,disableUrlAccess:true,logger:false,debug:false});}return transport;};
 return{verify:async()=>{await(await get()).verify();},send:async e=>(await get()).sendMail({from:{name:'ОСМИ-ИТ — документооборот',address:e.sender},replyTo:e.replyTo,to:e.to,cc:e.cc,subject:e.subject,text:e.text,messageId:e.messageId,envelope:{from:e.sender,to:e.recipients},attachments:e.attachments,disableFileAccess:true,disableUrlAccess:true})};
}
