// Restore only this release's reviewed, self-contained rule modules at build time.
// Never load code from an application, file upload, API response or model output.
import {createHash} from 'node:crypto';
import {gunzipSync} from 'node:zlib';
import {mkdirSync,writeFileSync} from 'node:fs';
import {brotliDecompressSync} from 'node:zlib';
import {existsSync, readFileSync, lstatSync, renameSync} from 'node:fs';
const releaseKeys=Array.from({length:7},(_,n)=>'LEGAL_RELEASE_D971C59D_'+(n+1));
const pin='d1e58285bdafec22c678caede25848b054d560c06564ca147ec018319843f246';
if (process.env.LEGAL_INTAKE_ENABLED === 'true') {
  const bytes=gunzipSync(Buffer.from((process.env.LEGAL_INTAKE_RULES_D1E58285_1||'')+(process.env.LEGAL_INTAKE_RULES_D1E58285_2||''),'base64'),{maxOutputLength:180000});
  if(createHash('sha256').update(bytes).digest('hex')!==pin) throw Error('Intake rule release mismatch');
  const review=gunzipSync(Buffer.from(process.env.LEGAL_INTAKE_REVIEW_B64||'','base64'),{maxOutputLength:160000});
  const reviewPin='502ce4c0985fe0d008f07aa7dd0f5eb7fe85abb8c8a3e2e71151c84c769f9699';
  if(createHash('sha256').update(review).digest('hex')!==reviewPin) throw Error('Intake review release mismatch');
  const digest=b=>createHash('sha256').update(b).digest('hex');
  const chunks=releaseKeys.map(k=>process.env[k]);
  if(chunks.some(p=>!p||p.length>34000))throw Error('Incomplete legal release');
  const base=brotliDecompressSync(Buffer.from(chunks.join(''),'base64'),{maxOutputLength:706246});
  if(digest(base)!=='d971c59df9acf4b0e2828aa83748c1468c5598055b83fbe8bf0a647050d630c0')throw Error('Unexpected base legal release');
  const parts=Array.from({length:3},(_,n)=>process.env['LEGAL_RELEASE_AE222981_'+(n+1)]);
  if(parts.some(p=>!p||p.length>4096))throw Error('Incomplete legal update');
  const delta=brotliDecompressSync(Buffer.from(parts.join(''),'base64'),{maxOutputLength:20684});
  if(digest(delta)!=='e27b3f91495e74ffb86f9c6cc968b1c1efded1cc8472d9f548fed9f022c325b8')throw Error('Unexpected legal update');
  function patched(source,delta){
    const result=[];
    let start=0;
    for(const [a,b,text] of JSON.parse(delta)){
      if(!Number.isSafeInteger(a)||!Number.isSafeInteger(b)||a<start||b<a||b>source.length||typeof text!=='string')throw Error('Invalid legal update');
      result.push(source.slice(start,a),text);
      start=b;
    }
    return result.join('')+source.slice(start);
  }
  const bundle=patched(base.toString('utf8'),delta);
  if(digest(bundle)!=='ae22298193eb9b737099b02ffbe6584444283661f263e32207d3b63fa179189f')throw Error('Unexpected legal release');
  const update=Array.from({length:3},(_,n)=>process.env['LEGAL_RELEASE_9A957480_'+(n+1)]);
  if(update.some(p=>!p||p.length>4096))throw Error('Missing rule update');
  const changes=brotliDecompressSync(Buffer.from(update.join(''),'base64'),{maxOutputLength:26201});
  if(digest(changes)!=='efec9a600f96f18358f6e6159de7dcdd4ff790cb43bebcede3f3bfa694cd96fe')throw Error('Unexpected rule update');
  const all=patched([bytes,review,bundle].join('\n'),changes);
  if(digest(all)!=='9a957480f51c8abfd552ced4173c29989fe34edfe014446765618fef4d62b71e')throw Error('Unexpected combined release');
  const overlay=Array.from({length:8},(_,n)=>process.env['LEGAL_RELEASE_FDDB5CAF_'+(n+1)]);
  if(overlay.some(p=>!p||p.length>4096))throw Error('Missing private update');
  const patch=brotliDecompressSync(Buffer.from(overlay.join(''),'base64'),{maxOutputLength:102257});
  if(digest(patch)!=='e4db5e1f964cb63fba4610fc77bc0df67f8bbf7ced16a91a682c407f8501eb75')throw Error('Private update hash mismatch');
  const current=patched(all,patch);
  if(digest(current)!=='fddb5caf9e82cffc5bca49118f68da57b6d3ed89abc23231f8194c10a7f2fbc4')throw Error('Combined release hash mismatch');
  const [files,extension,release]=current.split('\n').map(s=>JSON.parse(s));
  const modules=Object.entries(release);
  if(modules.length!==54)throw Error('Missing legal modules');
  const writes=[];
  for(const [name,entry] of modules){
    if(!/^(?:legal-[a-z-]+|docx-review)\.mjs$/.test(name))throw Error('Unexpected module name');
    const target=new URL('../src/src/'+name,import.meta.url);
    if(existsSync(target)&&!lstatSync(target).isFile())throw Error('Invalid release target');
    const prior=existsSync(target)?digest(readFileSync(target)):null;
    if(prior===digest(entry.content))continue;
    if(prior!==entry.from)throw Error('Base module changed. Refresh the legal release.');
    writes.push({target,content:entry.content});
  }
  const dest=new URL('../.intake-rules/',import.meta.url);
  mkdirSync(new URL('private/',dest),{recursive:true,mode:0o700});
  for(const name of ['agent.mjs','extraction.mjs','nda.mjs','policy.mjs','sla.mjs','terms.mjs','private/sla-data.mjs']){
    writeFileSync(new URL(name,dest),files[name],{mode:0o600});
  }
  for(const name of ['legal-intake-evidence.mjs','legal-intake-review.mjs','legal-review-bind.mjs']){
    writeFileSync(new URL(name,dest),extension[name],{mode:0o600});
  }
  for(const {target,content} of writes){
    const tmp=new URL(target.href+'.tmp-'+process.pid);
    writeFileSync(tmp,content,{mode:0o600,flag:'wx'});
    renameSync(tmp,target);
  }
  console.info('Verified private legal release. Modules applied:',writes.length);
}

if(process.env.OSMI_ADDON_ENABLED==='true'){
 const {createHash}=await import('node:crypto');
 const {brotliDecompressSync}=await import('node:zlib');
 const {mkdirSync,writeFileSync,lstatSync,readFileSync,existsSync}=await import('node:fs');
 const parts=["OSMI_EXT_9C43F808_1","OSMI_EXT_9C43F808_2"].map(n=>process.env[n]);
 if(!parts.every(x=>typeof x==='string'&&x.length>0&&x.length<=3500))throw Error('Missing private modules');
 const body=brotliDecompressSync(Buffer.from(parts.join(''),'base64'),{maxOutputLength:11642});
 if(createHash('sha256').update(body).digest('hex')!=='9c43f808f068b789d24294bf9764fca1ba6ab9725953c711a46ea8de213f585e')throw Error('Wrong private modules');
 const modules=JSON.parse(body),names=["index.mjs","module1.mjs","module2.mjs","module3.mjs"];
 const dir=new URL('../src/src/.extension/',import.meta.url);
 if(!existsSync(dir))mkdirSync(dir,{mode:0o700});
 if(!lstatSync(dir).isDirectory())throw Error('Unsafe release target');
 for(let i=0;i<names.length;i++){
  const p=new URL(names[i],dir);
  if(!existsSync(p))writeFileSync(p,modules[i],{flag:'wx',mode:0o600});
  if(!lstatSync(p).isFile()||readFileSync(p,'utf8')!==modules[i])throw Error('Check private release');
 }
}
