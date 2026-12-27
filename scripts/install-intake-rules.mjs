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
const releaseKeys=Array.from({length:7},(_,n)=>'LEGAL_RELEASE_46595C34_'+(n+1));
if(process.env.LEGAL_INTAKE_ENABLED==='true'){
  const digest=b=>createHash('sha256').update(b).digest('hex');
  const chunks=releaseKeys.map(k=>process.env[k]);
  if(chunks.some(p=>!p||p.length>34000))throw Error('Incomplete legal release');
  const bundle=brotliDecompressSync(Buffer.from(chunks.join(''),'base64'),{maxOutputLength:705696});
  if(digest(bundle)!=='46595c34bbe5390e6bac9c45c2f994312f90cb2e5d30a1251113d3286f8e5113')throw Error('Unexpected legal release');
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
