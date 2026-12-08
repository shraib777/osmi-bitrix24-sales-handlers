import {digest} from './engine.mjs';import {preferredBody,htmlText} from './mail-text.mjs';
const AI=/(?<![\p{L}\p{N}])(?:ИИ|AI|LLM|GPT|RAG)(?![\p{L}\p{N}])|искусственн[\p{L}]*\s+интеллект[\p{L}]*|нейросет[\p{L}]*|машинн[\p{L}]*\s+обучен[\p{L}]*|компьютерн[\p{L}]*\s+зрен[\p{L}]*/iu;
const text=v=>htmlText(v).replace(/&laquo;|&#171;/g,'«').replace(/&raquo;|&#187;/g,'»').replace(/\s+/gu,' ').trim();
function platformOf(source){const h=(source.data?.payload?.headers||[]).filter(h=>h.name?.toLowerCase()==='from');if(h.length!==1)return null;const m=String(h[0].value).match(/(?:^|<)([^<>\s]+@(?:b2b-center\.ru|bidzaar\.com))>?(?:\s*)$/i);return m?/bidzaar\.com$/i.test(m[1])?'bidzaar':'b2b-center':null;}
function links(html,platform){const result=[];for(const m of html.matchAll(/<a\b[^>]*href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)){
 try{const u=new URL(m[1].replace(/&amp;/g,'&'));if(u.protocol!=='https:'||u.port||u.username||u.password)continue;let nativeId=null;
  if(platform==='bidzaar'&&u.hostname==='bidzaar.com')nativeId=/^\/app\/process\/light\/([a-f0-9-]{36})\/?$/i.exec(u.pathname)?.[1];
  if(platform==='b2b-center'&&['b2b-center.ru','www.b2b-center.ru'].includes(u.hostname))nativeId=/\/(?:[^/]+\/)*tender-(\d+)\/?$/i.exec(u.pathname)?.[1];
  if(nativeId)result.push({nativeId,url:u.origin+u.pathname,anchor:text(m[2]),at:m.index});
 }catch{continue;}}
 return result;
}
export function parseTenderNotice(source){
 const platform=platformOf(source);if(!platform)return null;const body=preferredBody(source.data?.payload);if(!body)return{platform,candidates:[],unparsed:true};
 const html=body.plain?null:body.raw;if(!html)return{platform,candidates:[],unparsed:true};
 const blocks=platform==='b2b-center'?html.split(/(?=<strong[^>]*>\s*Организатор закупки\s*<\/strong>)/iu):[...html.matchAll(/<tr\b[^>]*>[\s\S]*?<\/tr>/gi)].map(m=>m[0]);
 if(platform==='bidzaar'&&text(html).includes('Приглашение в запрос'))blocks.push(html);
 const byId=new Map();let parsed=0;
 for(const block of blocks){const urls=links(block,platform);if(!urls.length)continue;parsed++;
  const visible=text(block),title=platform==='b2b-center'?/Предмет закупки\s*:\s*([\s\S]+?)(?:Актуально до|Куратор закупки|Посмотреть процедуру)/iu.exec(visible)?.[1]?.trim():/Закупка\s*:\s*(.+?)(?:Организатор\s*:|Прием предложений\s*:)/iu.exec(visible)?.[1]?.trim()||urls[0].anchor;
  if(!title||!AI.test(title))continue;
  const relevant=urls.filter(l=>platform==='b2b-center'||AI.test(l.anchor)||/ознакомиться\s+с\s+запросом/iu.test(l.anchor));const unique=[...new Map(relevant.map(l=>[l.nativeId,l])).values()];
  // One body section must identify one procedure; do not attach neighbour facts to it.
  if(unique.length!==1)continue;const item=unique[0];
  const organiser=platform==='b2b-center'?/Организатор закупки\s*:\s*(.+?)\s*Предмет закупки/iu.exec(visible)?.[1]:/Организатор\s*:\s*(.+?)(?:Прием предложений|Место поставки)/iu.exec(visible)?.[1]||(/<td\b[^>]*>([\s\S]*?)<\/td>/i.exec(block)?.[1]&&text(/<td\b[^>]*>([\s\S]*?)<\/td>/i.exec(block)[1]));
  const deadline=/Актуально до\s*:\s*(\d{2}\.\d{2}\.\d{4}\s+\d{2}:\d{2})/iu.exec(visible)?.[1]||/Прием предложений\s*:\s*до\s*(\d{2}\.\d{2}\.\d{4},?\s+\d{2}:\d{2})/iu.exec(visible)?.[1]||[...visible.matchAll(/\d{2}\.\d{2}\.\d{4},\s*\d{2}:\d{2}/g)].at(-1)?.[0]||null;
  byId.set(item.nativeId,{id:digest([platform,item.nativeId]),platform,nativeId:item.nativeId,url:item.url,title,organiser:organiser?.trim()||null,deadlineText:deadline,noticeText:visible,sourceId:source.id,sourceRef:source.sourceRef,version:digest([title,organiser||null,deadline,visible]),state:'awaiting_document_access',coverage:'email_notice_only; procurement_documents_not_reviewed'});
 }
 return {platform,candidates:[...byId.values()],unparsed:parsed===0};
}
export function routeTenderNotices(store,{limit=40}={}){
 let notices=0,candidates=0;
 const rows=store.sourceMetadata().filter(s=>s.source==='gmail'&&!s.duplicateOf&&!s.tenderRouteVersion&&s.serializedBytes<2_000_000).sort((a,b)=>String(b.observedAt).localeCompare(String(a.observedAt))).slice(0,limit);
 for(const meta of rows){const source=store.get('sourceInbox',meta.id),parsed=parseTenderNotice(source);if(!parsed){store.patchSource(meta.id,{tenderRouteVersion:'v1'});continue;}
  store.transaction(()=>{for(const candidate of parsed.candidates){const old=store.get('tenderCandidate',candidate.id),refs=[...new Set([...(old?.sourceRefs||[]),candidate.sourceRef].filter(Boolean))];store.put('tenderCandidate',candidate.id,{...old,...candidate,sourceRefs:refs,acl:{account:source.accountId},...(old?.version===candidate.version?{state:old.state}:{})});candidates++;}
   store.put('tenderNotice',meta.id,{id:meta.id,platform:parsed.platform,candidates:parsed.candidates.map(c=>c.id),state:parsed.unparsed?'notice_parse_pending':'notice_indexed'});
   store.patchSource(meta.id,{tenderRouteVersion:'v1',state:'tender_notice_routed'});notices++;
  });
 }
 return {notices,candidates};
}
