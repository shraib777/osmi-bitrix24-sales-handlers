// Restore only this release's reviewed, self-contained rule modules at build time.
// Never load code from an application, file upload, API response or model output.
import {createHash} from 'node:crypto';
import {gunzipSync} from 'node:zlib';
import {mkdirSync,writeFileSync} from 'node:fs';
const pin='3b64f37a38e976e95519bc6c31e32740779094d428fd53d941a49977b7c7a88b';
if (process.env.LEGAL_INTAKE_ENABLED === 'true') {
  const bytes=gunzipSync(Buffer.from(process.env.LEGAL_INTAKE_RULES_B64||'','base64'),{maxOutputLength:180000});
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
const releaseKeys=Array.from({length:6},(_,n)=>'LEGAL_RELEASE_CCD5D870_'+(n+1));
if(process.env.LEGAL_INTAKE_ENABLED==='true'&&releaseKeys.some(k=>process.env[k])){
  const digest=b=>createHash('sha256').update(b).digest('hex');
  const chunks=releaseKeys.map(k=>process.env[k]);
  if(chunks.some(p=>!p||p.length>34000))throw Error('Incomplete legal release');
  const bundle=brotliDecompressSync(Buffer.from(chunks.join(''),'base64'),{maxOutputLength:583353});
  if(digest(bundle)!=='ccd5d8708c92ceda402c82d47050b5b6f70613759040a4db15c0dbdde901c460')throw Error('Unexpected legal release');
  const modules=Object.entries(JSON.parse(bundle));
  if(modules.length!==38)throw Error('Missing legal modules');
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
