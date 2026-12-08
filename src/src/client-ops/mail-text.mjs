// The original MIME message remains intact. These views separate authorship from quoted context.
const norm=v=>String(v||'').normalize('NFC').replace(/\s+/gu,' ').trim();
export function htmlText(value){return String(value||'').replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi,'').replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi,'').replace(/<(?:br|\/p|\/div|\/li|\/tr)\b[^>]*>/gi,'\n').replace(/<[^>]+>/g,' ').replace(/&nbsp;|&#160;/g,' ').replace(/&amp;/g,'&').replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&quot;/g,'"').replace(/&#39;/g,"'");}
export function preferredBody(payload){
 if(!payload||payload.filename||payload.mimeType==='message/rfc822')return null;
 if(['text/plain','text/html'].includes(payload.mimeType)&&payload.body?.data){const raw=Buffer.from(payload.body.data,'base64url').toString('utf8');return{raw,text:payload.mimeType==='text/plain'?raw:htmlText(raw),plain:payload.mimeType==='text/plain'};}
 const parts=(payload.parts||[]).map(preferredBody).filter(Boolean);return parts.find(p=>p.plain)||parts[0]||null;
}
export function authoredPrefix(value){
 const text=String(value||'').replace(/\r\n?/g,'\n');
 const lines=text.split('\n');let stop=lines.length;
 for(let i=0;i<lines.length;i++){
  const line=lines[i];
  if(/^\s*>/.test(line)||/^\s*On .+wrote:\s*$/i.test(line)||/^\s*.+(?:написал\(а\)|написал|пишет):\s*$/i.test(line)&&/(?:\d{1,2}[./]\d{1,2}|\d{4}|\b(?:пн|вт|ср|чт|пт|сб|вс)\b)/i.test(line)||/^\s*(?:_{5,}|-{3,}\s*(?:Original|Forwarded|Пересылаемое|Исходное))/i.test(line)) {stop=i;break;}
  if(/^\s*(?:From|От):\s*.+/i.test(line)&&/(?:Sent|Date|Дата|Отправлено):/i.test(lines.slice(i+1,i+5).join('\n'))&&/(?:Subject|Тема|To|Кому):/i.test(lines.slice(i+1,i+8).join('\n'))){stop=i;break;}
 }
 return lines.slice(0,stop).join('\n').trim();
}
export function currentBody(source){const body=preferredBody(source.data?.payload);return body?.plain?authoredPrefix(body.text):'';}
export function analysisMailBody(source){
 const body=preferredBody(source.data?.payload);if(!body)return '';
 if(body.plain)return authoredPrefix(body.text);
 // Do not infer field authorship from HTML. A bounded visible prefix still supports triage.
 const html=body.raw.split(/<blockquote\b|<[^>]+(?:class\s*=\s*["'][^"']*gmail_quote|id\s*=\s*["']divRplyFwdMsg)/i)[0];
 return authoredPrefix(htmlText(html));
}
export function bindingText(value,{html=false}={}){
 const raw=html?String(value||'').split(/<blockquote\b|<[^>]+(?:class\s*=\s*["'][^"']*gmail_quote|id\s*=\s*["']divRplyFwdMsg)/i)[0]:value;
 return norm(authoredPrefix(html?htmlText(raw):raw).split(/\n\s*(?:С уважением[,.!]?|Best regards[,.!]?|--\s*)\s*(?:\n|$)/i)[0].replace(/<https?:\/\/[^>]+>|https?:\/\/[^\s<>]+/g,' ').replace(/[*_]/g,'').replace(/\[cid:[^\]]+\]/gi,' '));
}
