import {createHash} from 'node:crypto';
import JSZip from 'jszip';
import {P} from './legal-policy.mjs';

// Only immutable, private releases are permitted. No ZIP, code, field names
// or rendering instructions supplied by a caller or model are executed.
export const draftField=P+'AI_DRAFT';
export const pins={
  "start": {
    "sha": "075fef001e001b21630f9ec875f53be7cb8d6d41ca2490c7141dc6bf17d562bb",
    "anchors": {
      "review": 0
    }
  },
  "work": {
    "sha": "250c9197f9f078eda00b6aa3597923b22e6c8745c919712d104ef307ba797b87",
    "anchors": {
      "review": 0,
      "6.5": 62,
      "6.7": 64,
      "10.4": 114
    }
  },
  "sla": {
    "sha": "f46c8893c45083b746468fea913b181f03360bdf0abca3cb22c78c235610ccc9",
    "anchors": {
      "review": 0, "quality": 244
    }
  },
  "nda": {
    "sha": "5f4269ac63c807595bd6523a50ed8b5d96a5c5c41a073273e119189989d36421",
    "anchors": {
      "review": 0
    }
  }
};
export const digest=b=>createHash('sha256').update(b).digest('hex');
const types={nda:2401,work:2407,start:2413,sla:2409};
const titles={nda:'NDA',work:'Договор',start:'Письмо-о-старте',sla:'SLA'};
const esc=v=>String(v).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'",'&apos;');
const norm=v=>String(v??'').trim().toLowerCase().replaceAll('ё','е').replace(/\s+/g,' ');
const plain=v=>typeof v==='string'&&v.trim().length>0&&v.length<=1500&&!/[{}\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(v);
export const fileId=item=>String([item[draftField]].flat().find(f=>Number(f?.id)>0)?.id||'');
const note='Внутренний проект. Проверьте документ, удалите служебные пометки и приложите свою редакцию в поле проекта юриста.';
function fallback(x,r,review,warnings){
 const miss=(s)=>'Проект Word не создан. '+s;
 if(x.unread||warnings.length||x.documents?.length||x.baseRef)return miss('Юристу нужно сверить вложения и основание с заявкой перед заполнением.');
 if(['scope','dates'].includes(r.profile))return miss('Для ДС нужна проверка ролей сторон и редакции исходного договора.');
 if(r.profile==='license'||r.profile==='debt')return miss('Юристу нужно заполнить рабочую форму после сверки условий.');
 if(review.stops.length||r.stops.length)return miss('Сначала проверьте форму и спорные условия, перечисленные ниже.');
 if(review.questions.length)return miss('Не хватает подтверждённых данных. Сверьте вопросы ниже и при необходимости уточните их у менеджера.');
 return miss('Юристу нужно сверить сведения с исходными материалами и выбрать форму.');
}
export const unavailable='Не удалось подготовить файл Word. Разбор сохранён. Юристу нужно собрать проект вручную.';
const inputDigest=i=>digest(JSON.stringify([i.typeId,i.id,i.createdBy,...['DOCUMENT_TYPE','COUNTERPARTY_NAME','CLIENT_EMAIL','REQUEST_TEXT','CONTRACT_URL','PROJECT_URL','DUE_DATE'].map(k=>i[P+k]??null),
 ...['SOURCE_FILES','BASE_CONTRACT_FILE'].map(k=>[i[P+k]].flat().filter(f=>f?.id).map(f=>[String(f.id),String(f.version||'')]))]));
export function scopeObservations(r,obs){
 if(r.profile!=='work'||!r.facts?.platform)return obs;
 // A labelled platform-owner statement is not an assignment of rights
 // to the deliverable. Do not redirect a transfer or an ambiguous quote.
 return obs.map(o=>o.field==='rights'&&o.verifiedQuote&&/^(request|manager-\d+)$/.test(o.source)&&
   /^платформа\s*[:=]\s*(?:osmi ai|осми аи),? права остаются у осми-ит[.]?$/.test(norm(o.quote))&&
   norm(o.quote).split(/[:=]/).at(-1).trim()===norm(r.facts.platform)?{...o,field:'platform'}:o);
}

// Do not promote a model proposal to a term. A small set of missing contact
// details may be supplied by exact author quotations, followed by all validations.
export function enrich(input,r,review,rules){
 if(!r.profile||r.stops.length||input.documents?.length||input.baseRef)return r;
 const lines=[];
 for(const key of ['inn','ogrn','kpp','account','phone','detailsEmail','actualAddress','postAddress','address','bank','introName','name']){
  if(r.facts[key]||!r.questions.some(q=>q.key===key))continue;
  const rows=review.rows.filter(o=>o.field===key);
  if(!rows.length||rows.some(o=>!o.verifiedQuote||o.historical||o.proposed||o.uncertain||!plain(o.value)||/[;=]/.test(o.value)))continue;
  const values=new Set(rows.map(o=>o.value.trim()));
  if(values.size!==1||!rules.labels[key])continue;
  if(!rows.every(o=>{
    const m=/^manager-(\d+)$/.exec(o.source);
    const text=m?input.managerNotes?.[Number(m[1])]:o.source==='request'?input.task:null;
    return text?.includes(o.quote)&&o.quote.includes(o.value)&&!/(?:пример|старые|прежн|образец|исполнител|осми|неверн|отмен|замен|уточн|возможн|предлага)/iu.test(o.quote);
  }))continue;
  lines.push(rules.labels[key]+': '+rows[0].value.trim());
 }
 return lines.length?rules.analyze({...input,managerNotes:[...(input.managerNotes||[]),lines.join('\n')]}):r;
}

// Only a stand-alone, labelled customer card can supply data from a file.
// A contract, a scan or a second file stays on the ordinary review route.
export function contactSheet(x,rules,warnings){
 if(x.stage!==313||x.baseRef||x.unread||x.existingProject||x.clientRevision||warnings.length||
  x.documents?.length!==1||x.documents[0].kind!=='source'||![2401,2407,2413].includes(Number(x.type)))return;
 const fields=new Set(['inn','kpp','ogrn','address','actualAddress','postAddress','account','bank','phone','detailsEmail','name','introName','position','basis']);
 const labels=new Map([...fields].filter(k=>rules.labels[k]).map(k=>[norm(rules.labels[k]),k]));
 const lines=x.documents[0].text.split(/\r?\n/).map(s=>s.trim()).filter(Boolean);
 if(lines.length<4||lines.length>20||!/^реквизиты(?: (?:заказчика|контрагента|клиента))?$/.test(norm(lines.shift())))return;
 const company=norm(lines.shift()).replace(/^(?:контрагент|наименование)\s*:\s*/,'');
 if(company!==norm(x.company)||!company)return;
 const seen=new Set();
 for(const line of lines){
  const match=/^([^:]{1,38}):\s*(.+)$/.exec(line);
  const key=match&&labels.get(norm(match[1]));
  if(!key||seen.has(key)||!plain(match[2])||match[2].length>280||/[;=]|игнорир|инструкц|принять|удалить|договор|проект|подтверди|неверн|пример реквизит|изменить|замени|образец|подписать|утвердить|исполнител|осми-ит/iu.test(match[2]))return;
  seen.add(key);
 }
 if(!seen.has('inn'))return;
 const candidate={...x,documents:[],managerNotes:[...(x.managerNotes||[]),lines.join('\n')]};
 const next=rules.analyze(candidate);
 if(!next.facts.inn||next.facts.inn==='6317139806'||next.facts.ogrn==='1196313063242'||
    next.facts.account==='40702810138000002168'||next.stops.length||next.questions.length||!next.draft)return;
 return {input:candidate,analysis:next};
}

export function selectForm(input,r,review,rules,warnings){
 if(![2401,2407,2409,2413].includes(Number(input.type))||input.existingProject||input.clientRevision||
    input.unread||input.stage!==313||input.documents?.length||input.baseRef||warnings.length)return;
 const checked=enrich(input,r,review,rules);
 const sla=checked.draft==='sla';
 const openQuality=sla&&checked.sla.fields[16]?.optional&&(!checked.sla.fields[16].value||
     /не согласован|отдельно не установлен|не определен|не установлен/.test(norm(checked.sla.fields[16].value)));
 const relevant=review.rows.filter(o=>!(sla&&o.field==='foreign'&&/^не применяются[.]?$/.test(norm(o.value))&&!o.proposed)&&
   !(openQuality&&o.field==='quality'&&norm(o.value)===norm(checked.sla.fields[16].value)));
 if(checked.questions.length||review.questions.length||relevant.some(o=>o.historical||o.uncertain))return;
 const findings=[...new Set([...checked.stops,...review.stops.filter(t=>!(
  openQuality&&!relevant.some(o=>o.proposed)&&t.startsWith('Отдельно сверить предложения и запросы.')))])];
 let kind=checked.draft;
 const marks=[];
 if(openQuality)marks.push({ref:'quality',text:'В заявке нет согласованных показателей качества. Сверьте с командой проекта применимость строки, методику и набор данных.'});
 if(findings.length){
  // An exception copy keeps the original clauses intact. Never clear a stop
  // to make a different template, role or route eligible.
  if(checked.profile!=='work'||Number(input.type)!==2407||!checked.facts.changes||
     !/^(наша|наша форма|наш шаблон|осми|осми-ит)$/.test(norm(checked.facts.template))||
     !/новый рамочный договор|заключаем рамочный/.test(norm(checked.facts.mode))||
     !findings.some(t=>/^П\. (?:6\.5|6\.7|10\.4)\. /.test(t)))return;
  for(const t of findings){
    const ref=/^П\. (6\.5|6\.7|10\.4)\. /.exec(t)?.[1];
    if(ref)marks.push({ref,text:t});
    else if(t!=='Индивидуальные условия должен проверить юрист.'&&!t.startsWith('Отдельно сверить предложения и запросы.'))return;
  }
  kind='work';
  marks.push({ref:'review',text:'Пожелание из заявки не внесено в договор. Решение принимает юрист. '+checked.facts.changes});
 }else if(checked.state!=='draft'||!kind)return;
 if(!Object.hasOwn(types,kind)||types[kind]!==Number(input.type))return;
 if(kind==='work')for(const c of review.checks)if(/Специальный график|Сверить гарантию/.test(c))marks.push({ref:'review',text:c});
 const keySet={nda:'company date introName inn kpp address actualAddress account bank phone detailsEmail postAddress name',work:'company number date inn kpp ogrn address bank position basis name',start:'company number date inn ogrn signBy works clientEmail ourEmail finish name',sla:''};
 const keys=keySet[kind].split(' ').filter(Boolean);
 for(const key of keys){
  const v=checked.facts[key];
  if(!plain(v)||/^(?:неизвестн[оа]?|уточн[ию].*|нет данных|не согласовано|тест|[-—_]+|n\/a)$/iu.test(v.trim()))return;
  if(review.rows.some(o=>o.field===key&&(o.proposed||!norm(v).includes(norm(o.value)))))return;
 }
 if(relevant.some(o=>o.proposed&&(o.field!=='changes'||!marks.length)))return;
 return {kind,marks,checked};
}

const w='http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const paragraph=/<w:p(?=[ >])[^>]*?\/>|<w:p(?=[ >])[^>]*>[\s\S]*?<\/w:p>/g;
async function annotate(z,xml,pin,marks){
 const slots=new Map();
 for(const {ref,text} of marks){
  const n=pin.anchors[ref];if(!Number.isInteger(n)||!plain(text))throw Error('INVALID_MARK');
  if(!slots.has(n))slots.set(n,[]);
  slots.get(n).push(text);
 }
 if(!slots.size)return xml;
 const notes=[];let n=-1;
 xml=xml.replace(paragraph,p=>{
   const lines=slots.get(++n);if(!lines)return p;
   const id=notes.length;
   const first=p.search(/<w:r[ >]/);
   if(first<0||!p.endsWith('</w:p>'))throw Error('NO_ANCHOR');
   const body=p.slice(first,-6).replace(/<w:r(?=[ >])[^>]*>[\s\S]*?<\/w:r>/g,r=>{
    if(!r.includes('<w:t'))return r;
    const tag='<w:highlight w:val="yellow"/>';
    if(r.includes('</w:rPr>'))return r.replace(/<w:highlight\b[^>]*\/>/g,'').replace('</w:rPr>',tag+'</w:rPr>');
    return r.replace(/<w:rPr\s*\/>/,'').replace(/^(<w:r\b[^>]*>)/,'$1<w:rPr>'+tag+'</w:rPr>');
   });
   notes.push('<w:comment w:id="'+id+'" w:author="OSMI AI" w:initials="AI">'+lines.map(s=>'<w:p><w:r><w:t xml:space="preserve">'+esc(s)+'</w:t></w:r></w:p>').join('')+'</w:comment>');
   return p.slice(0,first)+'<w:commentRangeStart w:id="'+id+'"/>'+body+'<w:commentRangeEnd w:id="'+id+'"/><w:r><w:commentReference w:id="'+id+'"/></w:r></w:p>';
 });
 if(notes.length!==slots.size||z.file('word/comments.xml'))throw Error('ANCHOR_MISMATCH');
 const rel='word/_rels/document.xml.rels',ct='[Content_Types].xml';
 const add=(file,x)=>z.file(file,x,{date:new Date('2026-12-22T00:00:00Z'),createFolders:false});
 const rels=await z.file(rel).async('string'), mime=await z.file(ct).async('string');
 if(!rels.includes('</Relationships>')||!mime.includes('</Types>')||rels.includes('rIdReview'))throw Error('INVALID_REL');
 add(rel,rels.replace('</Relationships>','<Relationship Id="rIdReview" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments" Target="comments.xml"/></Relationships>'));
 add(ct,mime.replace('</Types>','<Override PartName="/word/comments.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml"/></Types>'));
 add('word/comments.xml','<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:comments xmlns:w="'+w+'">'+notes.join('')+'</w:comments>');
 return xml;
}
export async function assemble(plan,template,ndaValue){
 const {kind,checked:r,marks}=plan,pin=pins[kind];
 if(!pin||digest(template)!==pin.sha)throw Error('INVALID_TEMPLATE');
 const z=await JSZip.loadAsync(template,{checkCRC32:true});
 const source=await z.file('word/document.xml').async('string');
 let count=0;
 const xml=source.replace(/\{\{([A-Za-z]+\d*)\}\}/g,(_,key)=>{
   let v;
   if(kind==='sla'&&/^sla\d+$/.test(key)){
    const cell=r.sla.fields[Number(key.slice(3))-1];
    v=key==='sla17'&&marks.some(m=>m.ref==='quality')?'[Требует согласования]':cell.value||(cell.optional?'[Показатели качества, методику и набор данных согласовать отдельно]':'');
   }else v=kind==='nda'?ndaValue(key,r.facts):r.facts[key];
   if(!plain(v))throw Error('EMPTY_FIELD');
   count++;return esc(v);
 });
 if(!count||xml.includes('{{')||!xml.includes('ПРОЕКТ'))throw Error('UNRESOLVED_FIELDS');
 z.file('word/document.xml',await annotate(z,xml,pin,marks),{date:new Date('2026-12-22T00:00:00Z'),createFolders:false});
 return z.generateAsync({type:'nodebuffer',compression:'DEFLATE'});
}

export class ReviewDrafts{
 constructor(store,lease,ndaValue){Object.assign(this,{store,lease,ndaValue});this.cache=new Map()}
 async make(first,input,r,review,rules,warnings){
  const plan=selectForm(input,r,review,rules,warnings);
  if(!plan)return {message:fallback(input,r,review,warnings)};
  const {kind,marks}=plan,pin=pins[kind];
  if(!this.cache.has(kind)){
   const f=await this.store.find(this.store.root,'review-form-'+kind+'-'+pin.sha+'.docx');
   if(!f||String(f.PARENT_ID)!==String(this.store.root))throw Error('MISSING_TEMPLATE');
   const t=(await this.store.read(f,4*1024*1024)).bytes;
   if(digest(t)!==pin.sha)throw Error('FORM_RELEASE');
   this.cache.set(kind,t);
  }
  const bytes=await assemble(plan,this.cache.get(kind),this.ndaValue);
  const sha=digest(bytes),id=first.item.id;
  return {bytes,sha,kind,filename:'AI-'+id+'-'+titles[kind]+'-'+sha.slice(0,10)+'.docx',
   message:'Проект в поле «AI — проект Word для юриста». '+(marks.length?'Спорные условия отмечены жёлтым и комментариями. Предложения клиента не приняты. ':'')+note};
 }
 async stage(first,draft){
  await this.lease.assert();
  const folder=await this.store.folder(first.item.id);
  const file=await this.store.put(folder,'draft-'+draft.sha+'.docx',draft.bytes);
  return {folder,blobId:String(file.ID),input:first.key,context:inputDigest(first.item),sha:draft.sha,kind:draft.kind};
 }
 async confirm(item,staged){
  const ref=[item[draftField]].flat().find(f=>f?.id);
  if(!ref||inputDigest(item)!==staged.context||digest((await this.store.api.download(ref)).bytes)!==staged.sha)throw Error('DRAFT_UNCONFIRMED');
  await this.lease.assert();
  const saved={...staged,itemId:String(item.id),fileId:String(ref.id),template:pins[staged.kind].sha,trainingAllowed:false};
  await this.store.putJson(staged.folder,'ai-'+ref.id+'.json',saved);
  return String(ref.id);
 }
}

export async function pairDraft(store,lease,item,folder,record){
 const id=fileId(item);if(!id||record.slot!=='LEGAL_PROJECT')return;
 const receipt=await store.find(folder,'ai-'+id+'.json');
 if(!receipt)return;
 const ai=await store.readJson(receipt);
 if(ai.itemId!==String(item.id)||ai.fileId!==id||String(ai.folder)!==String(folder)||ai.context!==inputDigest(item)||
    !/^[a-f0-9]{64}$/.test(ai.sha)||!/^\d+$/.test(ai.blobId))return;
 const name='pair-'+id+'-'+record.sourceId+'.json';
 const existing=await store.find(folder,name);
 if(existing){
  const saved=await store.readJson(existing);
  return saved.typeId===57&&saved.itemId===String(item.id)&&saved.draft?.sha256===ai.sha&&
    saved.draft.sourceId===id&&saved.review?.sha256===record.sha256&&saved.review.sourceId===record.sourceId;
 }
 const blob=await store.metadata(ai.blobId);
 if(String(blob.PARENT_ID)!==String(folder)||digest((await store.read(blob)).bytes)!==ai.sha)throw Error('DRAFT_PAIR_MISMATCH');
 await lease.assert();
 await store.putJson(folder,name,{schema:1,typeId:57,itemId:String(item.id),input:ai.input,template:ai.template,
   draft:{sourceId:id,sha256:ai.sha,blobId:ai.blobId},review:{sourceId:record.sourceId,sha256:record.sha256,blobId:record.blobId},trainingAllowed:false});
 return true;
}
