import {digest} from './engine.mjs';
import {sourceText,validateAnalysis,ANALYSIS_VERSION} from './analysis.mjs';
import {FIELDS,ENUMS,calculateScoring,calculateScoringInputHash,buildUpdateFields} from '../scoring.mjs';
import {currentBody,preferredBody,bindingText} from './mail-text.mjs';
import {confirmedMeeting,NEXT_ACTION} from './mail-confirmation.mjs';
import {indexMailCopies} from './mail-identity.mjs';

const fail=code=>Object.assign(Error(code),{code});
const positive=value=>/^[1-9]\d*$/.test(String(value));
const norm=value=>String(value||'').normalize('NFC').replace(/\s+/gu,' ').trim();
const address=value=>{const s=String(value||'').trim(),m=s.match(/^[^<>]*<([^<>]+)>\s*$/);const out=(m?m[1]:s).toLowerCase();return /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(out)?out:null;};
export const KEY_REQUEST='UF_CRM_1761827478615';
export function plainActivity(value){return norm(String(value||'').replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi,'').replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi,'').replace(/<[^>]+>/g,' ').replace(/&nbsp;|&#160;/g,' ').replace(/&amp;/g,'&').replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&quot;/g,'"').replace(/&#39;/g,"'"));}
function header(source,name){const values=(source.data?.payload?.headers||[]).filter(h=>h.name?.toLowerCase()===name);return values.length===1?String(values[0].value||''):'';}
function preferredMail(payload){
  if(!payload||payload.filename)return null;
  if(payload.mimeType==='text/plain'&&payload.body?.data)return{text:Buffer.from(payload.body.data,'base64url').toString('utf8'),plain:true};
  if(payload.mimeType==='text/html'&&payload.body?.data)return{text:plainActivity(Buffer.from(payload.body.data,'base64url').toString('utf8')),plain:false};
  if(payload.mimeType==='message/rfc822')return null;
  const parts=(payload.parts||[]).map(preferredMail).filter(Boolean);return parts.find(p=>p.plain)||parts[0]||null;
}
export function currentMailBody(source){
  return currentBody(source);
}
export function externalMail(source,store){
  if(source.duplicateOf)return null;
  if(source.source!=='gmail'||(source.data?.labelIds||[]).includes('SENT'))return null;
  if((source.data?.payload?.headers||[]).some(h=>['list-unsubscribe','list-id'].includes(h.name?.toLowerCase())||h.name?.toLowerCase()==='precedence'&&/bulk|list/i.test(h.value)))return null;
  const sender=address(header(source,'from'));
  const staff=(store.get('staffDirectory','current')?.users||[]).map(u=>u.email);
  if(!sender||sender===source.accountId||staff.includes(sender)||/@(?:osmi-it\.ru|osmi-ai\.ru|myosminozhka\.ru)$/.test(sender))return null;
  return {sender,subject:header(source,'subject'),body:preferredMail(source.data?.payload)?.text||'',occurredAt:new Date(Number(source.data?.internalDate)).toISOString()};
}

export async function resolveMailDeal(store,api,source){
  const mail=externalMail(source,store);
  if(!mail||!mail.subject||plainActivity(mail.body).length<40)return {state:'not_external_client_mail'};
  const matches=[];let last=0;
  for(let page=0;page<4;page++){
    const rows=await api.call('crm.activity.list',{filter:{TYPE_ID:4,'=SUBJECT':mail.subject,'>=CREATED':new Date(Date.parse(mail.occurredAt)-86400000).toISOString(),'<=CREATED':new Date(Date.parse(mail.occurredAt)+7*86400000).toISOString(),'>ID':last},order:{ID:'ASC'},select:['ID','OWNER_TYPE_ID','OWNER_ID','SUBJECT','DESCRIPTION','SETTINGS','DIRECTION'],start:-1});
    if(!Array.isArray(rows))throw fail('CRM_ACTIVITY_FORMAT_INVALID');
    for(const row of rows){
      const fullMatch=plainActivity(row.DESCRIPTION)===plainActivity(mail.body);
      const current=bindingText(preferredBody(source.data?.payload)?.text||'');
      const prefixMatch=current.length>=40&&current===bindingText(row.DESCRIPTION,{html:true});
      if(String(row.DIRECTION)!=='1'||address(row.SETTINGS?.EMAIL_META?.from)!==mail.sender||norm(row.SUBJECT)!==norm(mail.subject)||!fullMatch&&!prefixMatch)continue;
      const bindings=await api.call('crm.activity.binding.list',{activityId:row.ID});
      if(!Array.isArray(bindings))throw fail('CRM_BINDINGS_FORMAT_INVALID');
      for(const binding of bindings)if(String(binding.entityTypeId)==='2'&&positive(binding.entityId))matches.push({dealId:String(binding.entityId),activityId:String(row.ID)});
    }
    if(rows.length<50)break;
    const next=Math.max(...rows.map(r=>Number(r.ID)));if(!Number.isSafeInteger(next)||next<=last||page===3)return {state:'activity_scan_incomplete'};last=next;
  }
  const ids=[...new Set(matches.map(m=>m.dealId))];
  if(ids.length!==1)return {state:ids.length?'multiple_bound_deals':'awaiting_crm_email_binding',candidateDealIds:ids};
  const deal=await api.call('crm.deal.get',{id:ids[0]});
  if(String(deal?.ID)!==ids[0])throw fail('CRM_DEAL_ID_MISMATCH');
  const identities=await api.call('crm.duplicate.findbycomm',{type:'EMAIL',values:[mail.sender]});
  let contactVerified=(identities.CONTACT||[]).some(id=>String(id)===String(deal.CONTACT_ID))||(identities.COMPANY||[]).some(id=>String(id)===String(deal.COMPANY_ID));
  if(!contactVerified&&(identities.CONTACT||[]).length){const contacts=await api.call('crm.deal.contact.items.get',{id:deal.ID});if(!Array.isArray(contacts))throw fail('CRM_CONTACT_LINKS_FORMAT_INVALID');contactVerified=contacts.some(c=>(identities.CONTACT||[]).some(id=>String(id)===String(c.CONTACT_ID)));}
  if(!contactVerified)return {state:'client_contact_not_linked',candidateDealIds:ids};
  const link={state:'bound',sourceId:source.id,sourceVersion:source.sourceVersion,threadId:source.threadId,accountId:source.accountId,dealId:ids[0],companyId:deal.COMPANY_ID||null,contactId:deal.CONTACT_ID||null,responsibleId:deal.ASSIGNED_BY_ID,activityIds:matches.filter(m=>m.dealId===ids[0]).map(m=>m.activityId),basis:'exact_external_email_body_sender_subject_and_crm_binding'};
  store.put('crmContext',source.id,link);
  return {...link,deal};
}

function budgetFromQuote(quote){
  if(!/бюджет[а-я]*\s+(?:на\s+проект\s+)?(?:составляет\s*|выделен\s*|утвержд[её]н\s*|пересмотрен\s*|теперь\s*|[:—-]\s*)?\d|на\s+проект\s+выделено\s+\d/i.test(quote)||/пилот|этап|месяц|ежемесяч|от\s+\d|до\s+\d|примерн|ориентир|диапазон|предваритель|возможно|не\s+(?:согласован|утвержд)|\$|€|доллар|евро/i.test(quote))return null;
  const amounts=[...quote.matchAll(/(\d+(?:[.,]\d+)?)\s*(млн|миллион[а-я]*|тыс\.?|тысяч[а-я]*)\s*(?:₽|руб[а-я.]*|р\.)?/gi)];
  if(amounts.length!==1)return null;
  const amount=Number(amounts[0][1].replace(',','.'))*(/^(млн|миллион)/i.test(amounts[0][2])?1000000:1000);
  return Number.isFinite(amount)&&amount>0?amount:null;
}
export function planCRMFields(deal,analysis,source,schema){
  const extracted=sourceText(source);if(!extracted.text)throw fail('CRM_EVIDENCE_SOURCE_UNAVAILABLE');validateAnalysis(analysis.value,extracted.text);
  if(!['sales_inquiry','project'].includes(analysis.value.category)||analysis.value.requiresContext)return {fields:{},facts:[],held:['MORE_CONTEXT_REQUIRED']};
  const body=norm(currentMailBody(source)),facts=analysis.value.facts.filter(f=>body.includes(norm(f.quote))),fields={},held=[];
  const set=(key,value)=>{const def=schema[key];if(!def||def.isReadOnly||def.isMultiple||def.type==='enumeration'&&!def.items?.some(i=>String(i.ID)===String(value)))throw fail('CRM_SCHEMA_CHANGED');if(key===FIELDS.budget&&!['От 3 млн ₽','Ниже 3 млн ₽','Неизвестен'].every((label,i)=>def.items.some(item=>String(item.ID)===[ENUMS.budget.from3m,ENUMS.budget.below3m,ENUMS.budget.unknown][i]&&item.VALUE===label)))throw fail('CRM_SCORING_RULES_CHANGED');fields[key]=value;};
  const needs=facts.filter(f=>f.kind==='need'&&f.quote.length<=1000);
  if(needs.length===1&&!deal[KEY_REQUEST])set(KEY_REQUEST,needs[0].quote.trim());
  const budgets=facts.filter(f=>f.kind==='budget_client').map(f=>({fact:f,amount:budgetFromQuote(f.quote)})).filter(b=>b.amount!==null);
  if(budgets.length===1){const next=budgets[0].amount>=3000000?ENUMS.budget.from3m:ENUMS.budget.below3m,current=String(deal[FIELDS.budget]||'');
    if(!current||current===ENUMS.budget.unknown)set(FIELDS.budget,next);
    else if(current!==next)held.push('BUDGET_CHANGED_REQUIRES_FULL_CONTEXT');
  }else if(budgets.length>1)held.push('MULTIPLE_CLIENT_BUDGETS');
  if(Object.keys(fields).some(k=>[FIELDS.budget,FIELDS.direction,FIELDS.companyType,FIELDS.lpr,FIELDS.interest,FIELDS.request].includes(k))){
    const projected={...deal,...fields};Object.assign(fields,buildUpdateFields(calculateScoring(projected),calculateScoringInputHash(projected)));
    for(const key of [FIELDS.recommendation,FIELDS.reason,FIELDS.inputHash])if(!schema[key]||schema[key].isReadOnly)throw fail('CRM_SCHEMA_CHANGED');
  }
  // No manager decision, money amount, owner, stage or company/contact mutation.
  const changed=Object.fromEntries(Object.entries(fields).filter(([k,v])=>String(deal[k]||'')!==String(v)));
  return {fields:changed,facts:facts.filter(f=>['need','budget_client','role','requirement','ai_experience','task_stage'].includes(f.kind)),held};
}

export async function previewCRM(store,api,sourceId){
  const source=store.get('sourceInbox',sourceId),analysis=source?.analysisId&&store.get('sourceAnalysis',source.analysisId);
  if(!source||!analysis||analysis.sourceVersion!==source.sourceVersion)throw fail('CRM_ACCEPTED_ANALYSIS_REQUIRED');
  if(!['sales_inquiry','project'].includes(analysis.value.category))return {state:'not_client_work',sourceId,category:analysis.value.category};
  if(analysis.version!==ANALYSIS_VERSION)return {state:'analysis_refresh_required',sourceId};
  const context=await resolveMailDeal(store,api,source);
  if(context.state!=='bound')return {...context,sourceId};
  const schema=await api.call('crm.deal.fields',{}),plan=planCRMFields(context.deal,analysis,source,schema);
  const before=Object.fromEntries(Object.keys(plan.fields).map(k=>[k,context.deal[k]??null]));
  const label=(key,value)=>schema[key]?.items?.find(i=>String(i.ID)===String(value))?.VALUE||String(value||'не заполнено');
  const changes=Object.entries(plan.fields).map(([field,value])=>({field,label:schema[field]?.formLabel?.trim()||schema[field]?.title||field,before:label(field,before[field]),after:label(field,value)}));
  return {state:context.deal.CLOSED==='Y'?'closed_deal_context_only':'preview',sourceId,sourceVersion:source.sourceVersion,analysisId:analysis.id,dealId:context.deal.ID,responsibleId:context.deal.ASSIGNED_BY_ID,companyId:context.deal.COMPANY_ID,contactId:context.deal.CONTACT_ID,activityIds:context.activityIds,before,...plan,changes,sourceRef:source.sourceRef,planId:digest([source.id,source.sourceVersion,context.deal.ID,before,plan.fields])};
}
export async function previewConfirmedMail(store,api,sourceId,{now=Date.now()}={}){
  const source=store.get('sourceInbox',sourceId),confirmation=source&&confirmedMeeting(source);
  if(!confirmation||!externalMail(source,store))return {state:'not_meeting_confirmation',sourceId};
  const context=await resolveMailDeal(store,api,source);if(context.state!=='bound')return {...context,sourceId};
  const deal=context.deal;if(deal.CLOSED==='Y')return {state:'closed_deal_context_only',sourceId};
  if(Date.parse(confirmation.start)<=now)return {state:'past_meeting_context_only',sourceId};
  const current=deal[NEXT_ACTION]||'',prior=store.get('crmFieldEvidence',`${deal.ID}:${NEXT_ACTION}`),at=Number(source.data.internalDate);
  if(current&&(!prior||prior.value!==current||at<=prior.occurredAt))return {state:'next_action_preserved',sourceId};
  const schema=await api.call('crm.deal.fields',{});if(schema[NEXT_ACTION]?.type!=='string'||schema[NEXT_ACTION]?.isReadOnly)throw fail('CRM_NEXT_ACTION_SCHEMA_CHANGED');
  const fields=current===confirmation.value?{}:{[NEXT_ACTION]:confirmation.value},before={[NEXT_ACTION]:current};
  return {kind:'mail_confirmation',state:'preview',sourceId,sourceVersion:source.sourceVersion,dealId:deal.ID,responsibleId:deal.ASSIGNED_BY_ID,companyId:deal.COMPANY_ID,contactId:deal.CONTACT_ID,before,fields,facts:[{kind:'meeting_confirmation',quote:confirmation.quote}],held:[],changes:Object.keys(fields).map(field=>({field,label:'Следующее действие',before:current||'не заполнено',after:fields[field]})),sourceRef:source.sourceRef,occurredAt:at,planId:digest(['mail_confirmation',source.id,source.sourceVersion,deal.ID,before,fields])};
}

export async function appendCRMComment(store,api,plan){
  const prior=store.get('crmComment',plan.planId);if(prior)return prior;
  const safe=value=>String(value).replace(/\[/g,'［').replace(/\]/g,'］');
  const comment=`OSMI: обновление по письму клиента\n${plan.changes.map(c=>`${c.label}: ${c.before} → ${c.after}`).join('\n')}\n\nОснование:\n${plan.facts.filter(f=>['need','budget_client','meeting_confirmation'].includes(f.kind)).map(f=>'«'+safe(f.quote)+'»').join('\n')}\n${plan.sourceRef}\nOSMI:${plan.planId}`;
  const operation={id:plan.planId,state:'writing',dealId:plan.dealId};store.put('crmComment',plan.planId,operation);
  try{
    const id=await api.call('crm.timeline.comment.add',{fields:{ENTITY_ID:plan.dealId,ENTITY_TYPE:'deal',COMMENT:comment}});
    if(!positive(id))throw fail('CRM_COMMENT_ID_UNCONFIRMED');
    const saved=await api.call('crm.timeline.comment.get',{id});
    if(String(saved.ID)!==String(id)||String(saved.ENTITY_ID)!==String(plan.dealId)||saved.ENTITY_TYPE!=='deal'||!saved.COMMENT?.includes('OSMI:'+plan.planId))throw fail('CRM_COMMENT_RESULT_UNCONFIRMED');
    const result={...operation,state:'verified',commentId:String(id)};store.put('crmComment',plan.planId,result);return result;
  }catch(error){const result={...operation,state:'unknown',code:error.code||'CRM_COMMENT_RESULT_UNKNOWN'};store.put('crmComment',plan.planId,result);return result;}
}

export async function applyCRM(engine,api,plan){
  const {store}=engine;
  if(plan.state!=='preview'||!Object.keys(plan.fields).length)return {state:'no_changes'};
  const id=plan.planId,prior=store.get('crmUpdate',id);
  if(prior){if(prior.state==='fields_verified')await appendCRMComment(store,api,plan);return prior;}
  const fresh=await (plan.kind==='mail_confirmation'?previewConfirmedMail:previewCRM)(store,api,plan.sourceId,{now:Date.parse(engine.now())});
  if(fresh.planId!==id||fresh.state!=='preview')return {state:'stale_plan'};
  const operation={id,state:'writing',sourceId:plan.sourceId,sourceVersion:plan.sourceVersion,dealId:plan.dealId,responsibleId:plan.responsibleId,before:plan.before,fields:plan.fields,sourceRef:plan.sourceRef,at:engine.now()};
  store.transaction(()=>{store.put('crmPlan',id,plan);store.put('crmUpdate',id,operation);});
  try{
    await api.call('crm.deal.update',{id:plan.dealId,fields:plan.fields});
    const after=await api.call('crm.deal.get',{id:plan.dealId});
    if(String(after.ID)!==String(plan.dealId)||Object.entries(plan.fields).some(([k,v])=>String(after[k]??'')!==String(v)))throw fail('CRM_RESULT_UNCONFIRMED');
    const done={...operation,state:'fields_verified',verifiedAt:engine.now()};store.transaction(()=>{
      store.put('crmUpdate',id,done);
      if(plan.kind==='mail_confirmation')for(const [field,value]of Object.entries(plan.fields))store.put('crmFieldEvidence',`${plan.dealId}:${field}`,{field,dealId:plan.dealId,value,occurredAt:plan.occurredAt,sourceId:plan.sourceId,planId:id});
      engine.audit('crm.fields_updated',id,{dealId:plan.dealId,before:plan.before,after:plan.fields,sourceRef:plan.sourceRef});
      engine.enqueue('crm-report:'+id,{kind:'notify',recipientId:String(after.ASSIGNED_BY_ID),message:`Обновил сделку №${plan.dealId}:\n${plan.changes.filter(c=>c.field!==FIELDS.inputHash).map(c=>`${c.label}: ${c.before} → ${c.after}`).join('\n')}\nОснование: письмо клиента.\n${plan.sourceRef}`});
    });
    await appendCRMComment(store,api,plan);
    return done;
  }catch(error){const held={...operation,state:'unknown',code:error.code||'CRM_WRITE_RESULT_UNKNOWN'};store.put('crmUpdate',id,held);return held;}
}

export async function processCRM(engine,api,{now=Date.now(),limit=2,apply=false}={}){
  indexMailCopies(engine.store);
  if(apply)for(const done of engine.store.list('crmUpdate').filter(x=>x.state==='fields_verified'&&!engine.store.get('crmComment',x.id)).slice(0,limit)){const plan=engine.store.get('crmPlan',done.id);if(plan)await appendCRMComment(engine.store,api,plan);}
  const rows=engine.store.sourceMetadata().filter(s=>s.source==='gmail'&&s.analysisId&&s.state==='analyzed_context_pending').slice().sort((a,b)=>String(b.observedAt).localeCompare(String(a.observedAt)));
  let processed=0,changed=0;
  const confirmations=engine.store.sourceMetadata().filter(s=>s.source==='gmail'&&Date.parse(s.observedAt)>=now-7*86400000).sort((a,b)=>String(b.observedAt).localeCompare(String(a.observedAt)));
  for(const meta of confirmations){
    if(processed>=limit)break;const source=engine.store.get('sourceInbox',meta.id);
    if(!confirmedMeeting(source)||!externalMail(source,engine.store))continue;
    const previous=engine.store.get('crmConfirmationJob',source.id);if(previous?.sourceVersion===source.sourceVersion&&(previous.terminal||Date.parse(previous.retryAt)>now))continue;
    processed++;
    try{const plan=await previewConfirmedMail(engine.store,api,source.id,{now});engine.store.put('crmPreview',source.id,plan);const result=apply?await applyCRM(engine,api,plan):{state:'preview_only'};
      if(result.state==='fields_verified')changed++;
      engine.store.put('crmConfirmationJob',source.id,{sourceId:source.id,sourceVersion:source.sourceVersion,state:result.state==='preview_only'?plan.state:result.state,terminal:['fields_verified','unknown'].includes(result.state)||['closed_deal_context_only','past_meeting_context_only','next_action_preserved'].includes(plan.state),retryAt:new Date(now+900000).toISOString()});
    }catch(error){engine.store.put('crmConfirmationJob',source.id,{sourceId:source.id,sourceVersion:source.sourceVersion,state:'held',code:error.code||'CRM_CONFIRMATION_FAILED',retryAt:new Date(now+900000).toISOString()});}
  }
  for(const source of rows){
    const previous=engine.store.get('crmJob',source.id);
    if(previous?.sourceVersion===source.sourceVersion&&previous.analysisId===source.analysisId&&(previous.terminal||Date.parse(previous.retryAt)>now))continue;
    if(processed>=limit)break;processed++;
    try{
      const plan=await previewCRM(engine.store,api,source.id);engine.store.put('crmPreview',source.id,plan);
      const result=apply?await applyCRM(engine,api,plan):{state:'preview_only'};
      if(result.state==='fields_verified')changed++;
      const terminal=['not_client_work','not_external_client_mail','closed_deal_context_only'].includes(plan.state)||['fields_verified','unknown'].includes(result.state);
      engine.store.put('crmJob',source.id,{sourceId:source.id,sourceVersion:source.sourceVersion,analysisId:source.analysisId,state:result.state==='preview_only'?plan.state:result.state,terminal,retryAt:new Date(now+900000).toISOString()});
    }catch(error){engine.store.put('crmJob',source.id,{sourceId:source.id,sourceVersion:source.sourceVersion,analysisId:source.analysisId,state:'held',code:error.code||'CRM_CONTEXT_READ_FAILED',retryAt:new Date(now+900000).toISOString()});}
  }
  const health={source:'crm-context',state:apply?'evidence_field_sync_active':'preview_only',processed,changed,checkedAt:new Date(now).toISOString()};engine.store.put('sourceHealth',health.source,health);return health;
}
