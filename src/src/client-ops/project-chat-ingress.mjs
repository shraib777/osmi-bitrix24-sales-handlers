import {timingSafeEqual} from 'node:crypto';import {digest} from './engine.mjs';
const fail=code=>Object.assign(Error(code),{code});
const num=v=>(typeof v==='string'&&/^-?\d{1,20}$/.test(v)||Number.isSafeInteger(v))&&String(v)!=='0';
const str=(v,max=16000)=>typeof v==='string'&&v.length<=max;
export function verifyChatWebhook(channel,provided,expected){if(!['telegram','max'].includes(channel)||typeof expected!=='string'||expected.length<32||typeof provided!=='string')return false;const a=Buffer.from(provided),b=Buffer.from(expected);return a.length===b.length&&timingSafeEqual(a,b);}
export function normaliseChatUpdate(channel,update){
 if(channel==='telegram'){
  if(!Number.isSafeInteger(update?.update_id)||update.update_id<0)throw fail('TELEGRAM_UPDATE_INVALID');
  const m=update.message||update.edited_message;if(!m||!['group','supergroup'].includes(m.chat?.type)||m.from?.is_bot)return null;
  if(!num(m.chat.id)||!num(m.from?.id)||!Number.isSafeInteger(m.message_id)||m.message_id<=0||!Number.isSafeInteger(m.date)||m.date<=0)throw fail('TELEGRAM_MESSAGE_INVALID');
  const text=m.text||m.caption||'';if(!str(text))throw fail('CHAT_MESSAGE_TOO_LARGE');
  return{eventId:String(update.update_id),messageId:String(m.message_id),chatId:String(m.chat.id),actorId:String(m.from.id),title:str(m.chat.title,250)?m.chat.title:'',text,occurredAt:new Date(m.date*1000).toISOString(),revision:Number(m.edit_date||m.date)*1000,edited:Boolean(update.edited_message),threadId:m.message_thread_id?String(m.message_thread_id):null,attachments:m.document?[{type:'document',fileId:m.document.file_id,name:m.document.file_name||null,size:m.document.file_size||null}]:[]};
 }
 if(channel==='max'){
  if(!['message_created','message_edited'].includes(update?.update_type))return null;
  const m=update.message;if(m?.recipient?.chat_type!=='chat'||m.sender?.is_bot)return null;
  if(!num(m.recipient.chat_id)||!num(m.sender?.user_id)||!str(m.body?.mid,200)||!m.body.mid||!Number.isSafeInteger(update.timestamp)||update.timestamp<=0)throw fail('MAX_MESSAGE_INVALID');
  const text=m.body.text||'';if(!str(text))throw fail('CHAT_MESSAGE_TOO_LARGE');
  // Attachment tokens/URLs stay with the provider; ingestion retains type only.
  return{eventId:digest([update.update_type,m.recipient.chat_id,m.body.mid,update.timestamp]),messageId:m.body.mid,chatId:String(m.recipient.chat_id),actorId:String(m.sender.user_id),title:'',text,occurredAt:new Date(m.timestamp||update.timestamp).toISOString(),revision:update.timestamp,edited:update.update_type==='message_edited',threadId:null,attachments:(m.body.attachments||[]).slice(0,20).map(a=>({type:String(a.type||'unknown')}))};
 }
 throw fail('CHAT_CHANNEL_INVALID');
}
export function receiveChatUpdate(store,channel,update,{now=Date.now()}={}){
 const message=normaliseChatUpdate(channel,update);if(!message)return{state:'ignored'};
 const receiptId=digest([channel,message.eventId]),previous=store.get('chatIngressReceipt',receiptId);if(previous)return{state:'duplicate'};
 return store.transaction(()=>{
  const binding=store.get('projectChatBinding',`${channel}:${message.chatId}`);
  if(!binding||binding.state!=='active'){
   // An unknown chat cannot feed arbitrary customer text into corporate memory.
   store.put('chatOnboarding',`${channel}:${message.chatId}`,{channel,chatId:message.chatId,title:message.title,state:'awaiting_project_context',observedAt:new Date(now).toISOString()});
   store.put('chatIngressReceipt',receiptId,{id:receiptId,state:'unbound_chat'});return{state:'awaiting_project_context'};
  }
  const id=`${channel}:${message.chatId}:${message.messageId}`,old=store.sourceMetadata(id);
  if(old&&(old.sourceRevision>message.revision||old.sourceRevision===message.revision&&(channel!=='telegram'||Number(old.sourceEventId)>=Number(message.eventId)))){store.put('chatIngressReceipt',receiptId,{id:receiptId,state:'stale_revision'});return{state:'stale_revision'};}
  store.put('sourceInbox',id,{id,source:channel,sourceId:message.messageId,sourceVersion:digest([message.revision,message.text,message.attachments]),sourceRevision:message.revision,sourceEventId:message.eventId,threadId:message.threadId||message.chatId,observedAt:new Date(now).toISOString(),acl:{channel,chatId:message.chatId,projectId:String(binding.projectId),requiresProjectAccess:true},data:{message},state:'pending_project_processing'});
  store.put('chatIngressReceipt',receiptId,{id:receiptId,state:'stored',sourceId:id});return{state:'stored',sourceId:id};
 });
}
