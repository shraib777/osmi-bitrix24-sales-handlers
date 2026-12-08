import {createHash} from 'node:crypto';
import {preferredBody} from './mail-text.mjs';

// Copies keep their own source/ACL. Only processing identity is shared.
export function mailIdentity(source){
 if(source.source!=='gmail')return null;
 const headers=source.data?.payload?.headers||[];
 const one=name=>{const values=headers.filter(h=>h.name?.toLowerCase()===name);return values.length===1?String(values[0].value||'').trim():'';};
 const messageId=one('message-id'),from=one('from'),subject=one('subject'),body=preferredBody(source.data?.payload);
 if(!/^<[^<>\s@]+@[^<>\s@]+>$/.test(messageId)||!from||!body?.raw)return null;
 const attachments=[];
 const visit=p=>{if(p.filename)attachments.push([p.filename,p.mimeType,p.body?.size??null]);for(const part of p.parts||[])visit(part);};visit(source.data.payload);
 // Delivery headers, account-local Gmail IDs and attachment IDs may differ.
 // A changed body, sender, subject or attachment set is never silently merged.
 return createHash('sha256').update(JSON.stringify([messageId,from,subject,body.plain,body.raw.replace(/\r\n?/g,'\n'),attachments])).digest('hex');
}

export function registerMailCopy(store,source){
 const key=mailIdentity(source);if(!key)return source;
 const prior=store.get('mailIdentity',key);
 if(prior&&prior.sourceId!==source.id&&store.sourceMetadata(prior.sourceId))return {...source,mailIdentity:key,duplicateOf:prior.sourceId,state:'duplicate_mail_copy'};
 store.put('mailIdentity',key,{id:key,sourceId:source.id});
 return {...source,mailIdentity:key};
}

export function indexMailCopies(store,{limit=50}={}){
 const pending=store.sourceMetadata().filter(s=>s.source==='gmail'&&!s.mailIdentity&&!s.mailIdentityChecked&&s.serializedBytes<2_000_000).sort((a,b)=>String(a.observedAt).localeCompare(String(b.observedAt))||a.id.localeCompare(b.id)).slice(0,limit);
 for(const meta of pending)store.transaction(()=>{
  const source=store.get('sourceInbox',meta.id),indexed=registerMailCopy(store,source);
  store.patchSource(source.id,{mailIdentityChecked:true,...indexed.mailIdentity?{mailIdentity:indexed.mailIdentity}:{},...indexed.duplicateOf?{duplicateOf:indexed.duplicateOf,state:indexed.state}:{}});
 });
 return pending.length;
}
