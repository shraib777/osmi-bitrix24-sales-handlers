import {digest} from './engine.mjs';
import {sourceText,validateAnalysis,ANALYSIS_VERSION} from './analysis.mjs';
import {externalMail,resolveMailDeal,planCRMFields,KEY_REQUEST} from './crm-context.mjs';
import {currentBody} from './mail-text.mjs';
import {qualification} from './qualification.mjs';
import {FIELDS,ENUMS,calculateScoring} from '../scoring.mjs';
const fail=code=>Object.assign(Error(code),{code});
const ORIGIN='OSMI_CLIENT_OPS',positive=v=>/^[1-9]\d*$/.test(String(v));
const header=(m,name)=>(m.payload?.headers||[]).find(h=>h.name?.toLowerCase()===name)?.value||'';
const norm=v=>String(v||'').normalize('NFC').replace(/\s+/gu,' ').trim();
export function attachmentManifest(payload){const files=[];const visit=p=>{const cid=(p.headers||[]).some(h=>h.name?.toLowerCase()==='content-id'),inline=(p.headers||[]).some(h=>h.name?.toLowerCase()==='content-disposition'&&/^inline/i.test(h.value));if(p.filename&&!(p.mimeType?.startsWith('image/')&&(cid||inline)))files.push({name:p.filename,mimeType:p.mimeType,size:p.body?.size||0,attachmentId:p.body?.attachmentId||null});for(const part of p.parts||[])visit(part);};if(payload)visit(payload);return files;}
async function identities(api,sender){const found=await api.call('crm.duplicate.findbycomm',{type:'EMAIL',values:[sender]});for(const key of ['CONTACT','COMPANY','LEAD'])if(found[key]&&!Array.isArray(found[key]))throw fail('CRM_IDENTITIES_FORMAT_INVALID');return found;}
async function originLookup(api,entity,key){const rows=await api.call(`crm.${entity}.list`,{filter:{'=ORIGINATOR_ID':ORIGIN,'=ORIGIN_ID':key},select:['ID','ORIGINATOR_ID','ORIGIN_ID','CONTACT_ID','COMPANY_ID','ASSIGNED_BY_ID'],start:0});if(!Array.isArray(rows)||rows.some(r=>r.ORIGINATOR_ID!==ORIGIN||r.ORIGIN_ID!==key)||rows.length>1)throw fail('CRM_ORIGIN_CONFLICT');return rows[0]||null;}
function verifyContact(c,sender){return positive(c?.ID)&&(c.EMAIL||[]).some(e=>String(e.VALUE).toLowerCase()===sender);}
export async function appendIncomingNote(store,api,plan,dealId){
 const key=digest(['incoming-note',plan.key,plan.analysisId]),prior=store.get('incomingNote',key);if(prior)return prior;
 const safe=v=>String(v||'').replace(/\[/g,'［').replace(/\]/g,'］');
 const comment=`OSMI: входящий запрос и первичная квалификация\n${plan.qualification.facts.map(f=>`${f.kind}: «${safe(f.quote)}»`).join('\n')}\n\nНедостающие вопросы:\n${plan.qualification.missing.map(q=>q.question).join('\n')}\n\n${plan.qualification.revenueResearch}\nПисьмо клиенту не отправлено. Вложения и предыдущая переписка не считаются изученными этим разбором.\n${plan.sourceRef}\nOSMI-INCOMING:${key}`;
 store.put('incomingNote',key,{state:'writing',dealId:String(dealId)});
 try{const id=await api.call('crm.timeline.comment.add',{fields:{ENTITY_ID:String(dealId),ENTITY_TYPE:'deal',COMMENT:comment}});if(!positive(id))throw fail('CRM_NOTE_RESULT_UNCONFIRMED');const saved=await api.call('crm.timeline.comment.get',{id});if(String(saved.ENTITY_ID)!==String(dealId)||saved.ENTITY_TYPE!=='deal'||!saved.COMMENT?.includes(`OSMI-INCOMING:${key}`))throw fail('CRM_NOTE_RESULT_UNCONFIRMED');const result={state:'verified',id:String(id),dealId:String(dealId)};store.put('incomingNote',key,result);return result;}
 catch(error){const result={state:'unknown',dealId:String(dealId),code:error.code||'CRM_NOTE_OUTCOME_UNKNOWN'};store.put('incomingNote',key,result);return result;}
}
async function assertPolicy(api){const categories=await api.call('crm.category.list',{entityTypeId:2}),stages=await api.call('crm.status.list',{filter:{ENTITY_ID:'DEAL_STAGE'}}),sources=await api.call('crm.status.list',{filter:{ENTITY_ID:'SOURCE'}}),schema=await api.call('crm.deal.fields',{});
 if(!categories.categories?.some(c=>String(c.id)==='0'&&c.name==='Продажи')||!stages.some(s=>s.STATUS_ID==='NEW'&&s.NAME==='Лид')||!sources.some(s=>s.STATUS_ID==='EMAIL'&&s.NAME==='Электронная почта'))throw fail('CRM_INTAKE_POLICY_CHANGED');
 for(const field of ['ORIGINATOR_ID','ORIGIN_ID','SOURCE_DESCRIPTION',KEY_REQUEST,FIELDS.budget,'UF_CRM_SC_NEXT'])if(!schema[field]||schema[field].isReadOnly)throw fail('CRM_INTAKE_SCHEMA_CHANGED');
 if(!schema[FIELDS.budget].items?.some(i=>String(i.ID)===ENUMS.budget.unknown&&i.VALUE==='Неизвестен'))throw fail('CRM_SCORING_RULES_CHANGED');return schema;}
export async function previewIncoming(store,api,google,sourceId,{since,now=Date.now(),ownerId='1'}={}){
 const source=store.get('sourceInbox',sourceId),analysis=source?.analysisId&&store.get('sourceAnalysis',source.analysisId);
 if(!source||source.duplicateOf)return {state:'not_primary_mail',sourceId};
 if(!analysis)return {state:'awaiting_current_analysis',sourceId};
 if(analysis.value.category!=='sales_inquiry')return {state:'not_sales_inquiry',sourceId};
 if(analysis.version!==ANALYSIS_VERSION||analysis.sourceVersion!==source.sourceVersion)return {state:'awaiting_current_analysis',sourceId};
 const text=sourceText(source);if(!text.text)return {state:'awaiting_source_text',sourceId};validateAnalysis(analysis.value,text.text);
 const mail=externalMail(source,store),body=currentBody(source);if(!mail||!body)return {state:'not_external_client_mail',sourceId};
 const occurred=Number(source.data.internalDate);
 if(!Number.isFinite(Date.parse(since))||occurred<Date.parse(since))return {state:'historical_context_only',sourceId};
 const need=analysis.value.facts.filter(f=>f.kind==='need'&&norm(body).includes(norm(f.quote))&&f.quote.length>=10&&f.quote.length<=1000);
 if(analysis.value.requiresContext||need.length!==1)return {state:'awaiting_request_context',sourceId};
 const key=digest(['incoming',source.accountId,source.threadId]),op=store.get('incomingOperation',key);
 const bound=await resolveMailDeal(store,api,source);
 let deal=bound.state==='bound'?bound.deal:null;
 if(!deal){const origin=await originLookup(api,'deal',key);if(origin)deal=await api.call('crm.deal.get',{id:origin.ID});}
 // A previously verified source in this exact mailbox thread can establish the link.
 if(!deal){const links=store.list('crmContext').filter(c=>c.accountId===source.accountId&&c.threadId===source.threadId&&c.state==='bound'),ids=[...new Set(links.map(c=>String(c.dealId)))];if(ids.length===1){const candidate=await api.call('crm.deal.get',{id:ids[0]}),idsByMail=await identities(api,mail.sender);if((idsByMail.CONTACT||[]).some(id=>String(id)===String(candidate.CONTACT_ID))||(idsByMail.COMPANY||[]).some(id=>String(id)===String(candidate.COMPANY_ID)))deal=candidate;}else if(ids.length>1)return{state:'multiple_thread_deals',sourceId};}
 if(deal){if(deal.CLOSED==='Y')return{state:'closed_request_context_pending',sourceId,dealId:deal.ID};
  const contact=deal.CONTACT_ID?await api.call('crm.contact.get',{id:deal.CONTACT_ID}):{},company=deal.COMPANY_ID?await api.call('crm.company.get',{id:deal.COMPANY_ID}):{};
  const q=qualification(source,analysis,deal,contact,company);let stageChange=null;
  if(deal.STAGE_ID==='NEW'&&String(deal.CATEGORY_ID||0)==='0'&&String(deal[FIELDS.decision]||'')!==ENUMS.decision.reject){
   const conversation=await google.thread(source.accountId,source.threadId),messages=conversation.messages||[];
   if(conversation.id===source.threadId&&messages.some(m=>m.id===source.sourceId)&&messages.some(m=>(m.labelIds||[]).includes('SENT')&&Number(m.internalDate)<Number(source.data.internalDate))){
    const next=calculateScoring(deal).recommendation===ENUMS.recommendation.take?'UC_6M9M15':'DORAZVEDKA';
    const stages=await api.call('crm.status.list',{filter:{ENTITY_ID:'DEAL_STAGE'}}),label=next==='DORAZVEDKA'?'Доразведка':'Целевой лид';
    if(!stages.some(s=>s.STATUS_ID===next&&s.NAME===label))throw fail('CRM_INTAKE_POLICY_CHANGED');
    stageChange={before:'NEW',after:next,label,basis:'client_need_confirmed_after_osmi_reply'};
   }
  }
  return {state:'existing_deal',stageChange,key,sourceId,sourceVersion:source.sourceVersion,analysisId:analysis.id,dealId:String(deal.ID),responsibleId:String(deal.ASSIGNED_BY_ID),sourceRef:source.sourceRef,qualification:q,reportId:digest([key,analysis.id,q])};
 }
 if(op&&['writing_contact','writing_deal','unknown'].includes(op.state))return {state:'unknown_create_outcome',sourceId,key};
 if(bound.state!=='awaiting_crm_email_binding'&&bound.state!=='not_external_client_mail')return {...bound,sourceId};
 // Let existing info/webform integrations materialise their own CRM bindings first.
 if(now-occurred<15*60000)return {state:'awaiting_native_intake',sourceId};
 const thread=await google.thread(source.accountId,source.threadId);
 if(thread.id!==source.threadId||!Array.isArray(thread.messages)||thread.messages.length!==1||thread.messages[0].id!==source.sourceId)return {state:'prior_conversation_context_pending',sourceId};
 if(norm(currentBody({data:thread.messages[0]}))!==norm(body))return {state:'source_changed',sourceId};
 const files=attachmentManifest(source.data.payload);if(files.length)return{state:'awaiting_document_review',sourceId,files};
 const ids=await identities(api,mail.sender);if((ids.CONTACT||[]).length>1||(ids.COMPANY||[]).length>1||(ids.LEAD||[]).length)return {state:'existing_client_context_pending',sourceId};
 let contact=(ids.CONTACT||[]).length?await api.call('crm.contact.get',{id:ids.CONTACT[0]}):null;
 if(contact&&!verifyContact(contact,mail.sender))throw fail('CRM_CONTACT_EMAIL_MISMATCH');
 if(contact?.COMPANY_ID&&(ids.COMPANY||[]).length&&!ids.COMPANY.some(id=>String(id)===String(contact.COMPANY_ID)))return{state:'company_identity_conflict',sourceId};
 const companyId=contact?.COMPANY_ID||(ids.COMPANY||[])[0]||null;
 for(const [field,id]of [['CONTACT_ID',contact?.ID],['COMPANY_ID',companyId]])if(id){const related=await api.call('crm.deal.list',{filter:{[field]:id},select:['ID','TITLE','CLOSED',KEY_REQUEST],start:0});if(!Array.isArray(related))throw fail('CRM_RELATED_FORMAT_INVALID');if(related.length)return {state:'related_projects_context_pending',sourceId,candidateDealIds:related.map(d=>String(d.ID))};}
 const schema=await assertPolicy(api);
 const fields={TITLE:`Входящий запрос — ${mail.sender.split('@')[1]}`,CATEGORY_ID:0,STAGE_ID:'NEW',ASSIGNED_BY_ID:String(ownerId),SOURCE_ID:'EMAIL',SOURCE_DESCRIPTION:`Письмо клиента: ${source.sourceRef}`,ORIGINATOR_ID:ORIGIN,ORIGIN_ID:key,[KEY_REQUEST]:need[0].quote.trim(),[FIELDS.budget]:ENUMS.budget.unknown,UF_CRM_SC_NEXT:'Уточнить недостающие данные по запросу клиента. Черновик вопросов — в личном рабочем боте.'};
 const proven=planCRMFields(fields,analysis,source,schema);for(const [field,value]of Object.entries(proven.fields))if(field===FIELDS.budget)fields[field]=value;
 const company=companyId?await api.call('crm.company.get',{id:companyId}):{},q=qualification(source,analysis,fields,contact||{},company);
 if(contact)fields.CONTACT_ID=String(contact.ID);if(companyId)fields.COMPANY_ID=String(companyId);
 const display=header(source.data,'from').replace(/<[^<>]+>/g,'').trim().replace(/^"|"$/g,'');
 return {state:'create_preview',key,sourceId,sourceVersion:source.sourceVersion,analysisId:analysis.id,sender:mail.sender,sourceRef:source.sourceRef,responsibleId:String(ownerId),contactId:contact?.ID?String(contact.ID):null,contactFields:contact?null:{NAME:display&&display.length<=120&&!/[<>@\r\n]/.test(display)?display:mail.sender,ASSIGNED_BY_ID:String(ownerId),EMAIL:[{VALUE:mail.sender,VALUE_TYPE:'WORK'}],ORIGINATOR_ID:ORIGIN,ORIGIN_ID:key},fields,qualification:q,planId:digest([key,source.sourceVersion,analysis.id,fields,contact?.ID||null])};
}
export async function applyIncoming(engine,api,google,plan,options){
 const {store}=engine;
 if(plan.state==='existing_deal'){
  const fresh=await previewIncoming(store,api,google,plan.sourceId,options);if(fresh.state!=='existing_deal'||fresh.dealId!==plan.dealId||fresh.reportId!==plan.reportId)return{state:'stale_plan'};
  let moved='';if(fresh.stageChange){const key=digest([plan.reportId,fresh.stageChange]),prior=store.get('incomingStage',key);
   if(prior?.state==='unknown'||prior?.state==='writing')return{state:'unknown_stage_outcome'};
   if(!prior){store.put('incomingStage',key,{state:'writing',dealId:plan.dealId,change:fresh.stageChange});
    try{engine.audit('incoming.stage_preview',key,{dealId:plan.dealId,...fresh.stageChange});await api.call('crm.deal.update',{id:plan.dealId,fields:{STAGE_ID:fresh.stageChange.after}});const after=await api.call('crm.deal.get',{id:plan.dealId});if(after.STAGE_ID!==fresh.stageChange.after)throw fail('CRM_STAGE_RESULT_UNCONFIRMED');store.put('incomingStage',key,{state:'verified',dealId:plan.dealId,change:fresh.stageChange});moved=`Перевёл на этап «${fresh.stageChange.label}» по подтверждённому ответу клиента.\n`;}
    catch(error){store.put('incomingStage',key,{state:'unknown',dealId:plan.dealId,code:error.code||'CRM_STAGE_OUTCOME_UNKNOWN'});return{state:'unknown_stage_outcome'};}
   }
  }
  await appendIncomingNote(store,api,plan,plan.dealId);
  store.put('incomingQualification',plan.sourceId,plan);engine.enqueue('qualification:'+plan.reportId,{kind:'notify',recipientId:plan.responsibleId,message:`Входящий запрос: сделка №${plan.dealId}.\n${moved}Подготовил вопросы, письмо клиенту не отправлено.\n\n${plan.qualification.clientDraft}\n\n${plan.sourceRef}`});return{state:'qualification_prepared',dealId:plan.dealId};
 }
 if(plan.state!=='create_preview')return{state:plan.state};
 const fresh=await previewIncoming(store,api,google,plan.sourceId,options);if(fresh.state==='existing_deal')return applyIncoming(engine,api,google,fresh,options);if(fresh.planId!==plan.planId||fresh.state!=='create_preview')return{state:'stale_plan'};
 let op=store.get('incomingOperation',plan.key)||{id:plan.key,sourceId:plan.sourceId,sourceVersion:plan.sourceVersion,state:'prepared',planId:plan.planId};
 store.put('incomingPlan',plan.key,plan);
 try{
  let contactId=plan.contactId;
  if(!contactId){const found=await originLookup(api,'contact',plan.key);if(found){const c=await api.call('crm.contact.get',{id:found.ID});if(!verifyContact(c,plan.sender))throw fail('CRM_CONTACT_EMAIL_MISMATCH');contactId=String(c.ID);}
   else{op={...op,state:'writing_contact'};store.put('incomingOperation',plan.key,op);engine.audit('incoming.create_preview',plan.key,{entity:'contact',fields:plan.contactFields});const id=await api.call('crm.contact.add',{fields:plan.contactFields});if(!positive(id))throw fail('CRM_CONTACT_CREATE_UNCONFIRMED');contactId=String(id);const c=await api.call('crm.contact.get',{id});if(!verifyContact(c,plan.sender)||c.ORIGINATOR_ID!==ORIGIN||c.ORIGIN_ID!==plan.key)throw fail('CRM_CONTACT_CREATE_UNCONFIRMED');}
  }
  op={...op,state:'contact_verified',contactId};store.put('incomingOperation',plan.key,op);
  // Recheck identity relations after the contact write, before the deal write.
  const duplicates=await api.call('crm.deal.list',{filter:{CONTACT_ID:contactId},select:['ID','ORIGINATOR_ID','ORIGIN_ID'],start:0});if(!Array.isArray(duplicates)||duplicates.length)throw fail('CRM_DEAL_APPEARED_DURING_INTAKE');
  const fields={...plan.fields,CONTACT_ID:contactId};op={...op,state:'writing_deal'};store.put('incomingOperation',plan.key,op);engine.audit('incoming.create_preview',plan.key,{entity:'deal',fields});
  const id=await api.call('crm.deal.add',{fields});if(!positive(id))throw fail('CRM_DEAL_CREATE_UNCONFIRMED');op={...op,dealId:String(id)};store.put('incomingOperation',plan.key,op);
  const after=await api.call('crm.deal.get',{id});if(String(after.ID)!==String(id)||after.ORIGINATOR_ID!==ORIGIN||after.ORIGIN_ID!==plan.key||String(after.CONTACT_ID)!==contactId||String(after.ASSIGNED_BY_ID)!==plan.responsibleId)throw fail('CRM_DEAL_CREATE_UNCONFIRMED');
  op={...op,state:'verified',verifiedAt:engine.now()};store.put('incomingOperation',plan.key,op);
  const source=store.get('sourceInbox',plan.sourceId);store.put('crmContext',plan.sourceId,{state:'bound',sourceId:plan.sourceId,sourceVersion:source.sourceVersion,accountId:source.accountId,threadId:source.threadId,dealId:String(id),responsibleId:plan.responsibleId,basis:'verified_incoming_origin_receipt'});
  store.put('incomingQualification',plan.sourceId,{...plan,dealId:String(id)});
  await appendIncomingNote(store,api,plan,String(id));
  engine.enqueue('incoming-created:'+plan.key,{kind:'notify',recipientId:plan.responsibleId,message:`Создал сделку №${id} по новому входящему запросу и связал контакт.\n${plan.fields[KEY_REQUEST]}\n\nВопросы для квалификации:\n${plan.qualification.clientDraft}\n\nПисьмо клиенту не отправлено.\n${plan.sourceRef}`});
  return{state:'created_verified',dealId:String(id)};
 }catch(error){store.put('incomingOperation',plan.key,{...op,state:'unknown',code:error.code||'INCOMING_CREATE_OUTCOME_UNKNOWN'});return{state:'unknown_create_outcome',code:error.code||'INCOMING_CREATE_OUTCOME_UNKNOWN'};}
}
export async function processIncoming(engine,api,google,{since,now=Date.now(),apply=false,limit=1}={}){
 const options={since,now,ownerId:engine.ownerId};let processed=0;
 for(const meta of engine.store.sourceMetadata().filter(s=>s.source==='gmail'&&s.state==='analyzed_context_pending'&&s.analysisId&&!s.duplicateOf).sort((a,b)=>String(b.observedAt).localeCompare(String(a.observedAt)))){
  if(processed>=limit)break;const prior=engine.store.get('incomingJob',meta.id);if(prior?.analysisId===meta.analysisId&&(prior.terminal||Date.parse(prior.retryAt)>now))continue;
  processed++;try{const plan=await previewIncoming(engine.store,api,google,meta.id,options);engine.store.put('incomingPreview',meta.id,plan);const result=apply?await applyIncoming(engine,api,google,plan,options):{state:plan.state};engine.store.put('incomingJob',meta.id,{id:meta.id,analysisId:meta.analysisId,state:result.state,dealId:result.dealId,terminal:['not_sales_inquiry','created_verified','qualification_prepared','not_primary_mail','unknown_create_outcome','unknown_stage_outcome','historical_context_only','not_external_client_mail'].includes(result.state),retryAt:new Date(now+15*60000).toISOString()});}
  catch(error){engine.store.put('incomingJob',meta.id,{id:meta.id,analysisId:meta.analysisId,state:'held',code:error.code||'INCOMING_READ_FAILED',retryAt:new Date(now+15*60000).toISOString()});}
 }
 engine.store.put('sourceHealth','incoming-inquiries',{source:'incoming-inquiries',state:apply?'intake_and_qualification_active':'preview_only',processed,checkedAt:new Date(now).toISOString()});return{processed};
}
