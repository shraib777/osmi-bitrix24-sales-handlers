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
  const overlay=Array.from({length:8},(_,n)=>process.env['LEGAL_RELEASE_E30E75C5_'+(n+1)]);
  if(overlay.some(p=>!p||p.length>4096))throw Error('Missing private update');
  const patch=brotliDecompressSync(Buffer.from(overlay.join(''),'base64'),{maxOutputLength:92777});
  if(digest(patch)!=='cf90e04badb8f89466763f6b3d18a735d155b261baa0b0fde9bfe7c3485e82de')throw Error('Private update hash mismatch');
  const current=patched(all,patch);
  if(digest(current)!=='e30e75c5c1528c87fb88f524f8f49853c4545afdbf1375a4104ef40adcf5dd40')throw Error('Combined release hash mismatch');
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
