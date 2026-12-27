// Restore only this release's reviewed, self-contained rule modules at build time.
// Never load code from an application, file upload, API response or model output.
import {createHash} from 'node:crypto';
import {gunzipSync} from 'node:zlib';
import {mkdirSync,writeFileSync} from 'node:fs';
const pin='d1e58285bdafec22c678caede25848b054d560c06564ca147ec018319843f246';
if (process.env.LEGAL_INTAKE_ENABLED === 'true') {
  const bytes=gunzipSync(Buffer.from((process.env.LEGAL_INTAKE_RULES_D1E58285_1||'')+(process.env.LEGAL_INTAKE_RULES_D1E58285_2||''),'base64'),{maxOutputLength:180000});
  if(createHash('sha256').update(bytes).digest('hex')!==pin) throw Error('Intake rule release mismatch');
  const files=JSON.parse(bytes);
  const review=gunzipSync(Buffer.from(process.env.LEGAL_INTAKE_REVIEW_B64||'','base64'),{maxOutputLength:160000});
  const reviewPin='502ce4c0985fe0d008f07aa7dd0f5eb7fe85abb8c8a3e2e71151c84c769f9699';
  if(createHash('sha256').update(review).digest('hex')!==reviewPin) throw Error('Intake review release mismatch');
  const extension=JSON.parse(review);
  const dest=new URL('../.intake-rules/',import.meta.url);
  mkdirSync(new URL('private/',dest),{recursive:true,mode:0o700});
  for(const name of ['agent.mjs','extraction.mjs','nda.mjs','policy.mjs','sla.mjs','terms.mjs','private/sla-data.mjs']){
    writeFileSync(new URL(name,dest),files[name],{mode:0o600});
  }
  for(const name of ['legal-intake-evidence.mjs','legal-intake-review.mjs','legal-review-bind.mjs']){
    writeFileSync(new URL(name,dest),extension[name],{mode:0o600});
  }
}

// Restore a pinned, private legal release. A checkout without the release
// variables retains its normal behavior. Only reviewed module names qualify.
import {brotliDecompressSync} from 'node:zlib';
import {existsSync, readFileSync, lstatSync, renameSync} from 'node:fs';
const releaseKeys=Array.from({length:7},(_,n)=>'LEGAL_RELEASE_D971C59D_'+(n+1));
if(process.env.LEGAL_INTAKE_ENABLED==='true'){
  const digest=b=>createHash('sha256').update(b).digest('hex');
  const chunks=releaseKeys.map(k=>process.env[k]);
  if(chunks.some(p=>!p||p.length>34000))throw Error('Incomplete legal release');
  const base=brotliDecompressSync(Buffer.from(chunks.join(''),'base64'),{maxOutputLength:706246});
  if(digest(base)!=='d971c59df9acf4b0e2828aa83748c1468c5598055b83fbe8bf0a647050d630c0')throw Error('Unexpected base legal release');
  const parts=Array.from({length:7},(_,n)=>process.env['LEGAL_RELEASE_09CAF6C8_'+(n+1)]);
  if(parts.some(p=>!p||p.length>4096))throw Error('Incomplete legal update');
  const delta=brotliDecompressSync(Buffer.from(parts.join(''),'base64'),{maxOutputLength:5103});
  if(digest(delta)!=='7f0a634cae2dbe1af887a6d9f6c30a952de5b9d9a7698c5f4ca431ec6512c4db')throw Error('Unexpected legal update');
  const source=base.toString('utf8'),result=[];
  let start=0;
  for(const [a,b,text] of JSON.parse(delta)){
    if(!Number.isSafeInteger(a)||!Number.isSafeInteger(b)||a<start||b<a||b>source.length||typeof text!=='string')throw Error('Invalid legal update');
    result.push(source.slice(start,a),text);
    start=b;
  }
  const bundle=Buffer.from(result.join('')+source.slice(start));
  if(digest(bundle)!=='09caf6c8ee7bb0887e24faf679e2d6a85fdb2021a781c89f9ae6d66f90a71e69')throw Error('Unexpected legal release');
  const modules=Object.entries(JSON.parse(bundle));
  if(modules.length!==50)throw Error('Missing legal modules');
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
  for(const {target,content} of writes){
    const tmp=new URL(target.href+'.tmp-'+process.pid);
    writeFileSync(tmp,content,{mode:0o600,flag:'wx'});
    renameSync(tmp,target);
  }
  console.info('Verified private legal release. Modules applied:',writes.length);
}
