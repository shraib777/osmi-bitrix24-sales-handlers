import {mkdtemp,readFile,writeFile,rm}from'node:fs/promises';import{tmpdir}from'node:os';import{join}from'node:path';import{fileURLToPath}from'node:url';import{execFile}from'node:child_process';import{promisify}from'node:util';import{PreparationError}from'./legal-document-prep.mjs';
const exec=promisify(execFile);
export async function prepareDocumentIsolated(bytes,name,{stamp,signature,loBin,fallbackEmail,approved,execImpl=exec}={}){
 const dir=await mkdtemp(join(tmpdir(),'osmi-preparation-'));try{await Promise.all([writeFile(dir+'/source',bytes),writeFile(dir+'/stamp.png',stamp),writeFile(dir+'/signature.png',signature),writeFile(dir+'/input.json',JSON.stringify({name,loBin,fallbackEmail,approvedName:approved?.name})),...(approved?[writeFile(dir+'/approved',approved.bytes)]:[])]);
 try{await execImpl(process.execPath,['--max-old-space-size=256',fileURLToPath(new URL('./legal-document-prep-cli.mjs',import.meta.url)),dir],{timeout:120000,maxBuffer:1024*1024,env:process.env});}catch{let e;try{e=JSON.parse(await readFile(dir+'/error.json','utf8'));}catch{}throw new PreparationError(/^[A-Z_]{1,80}$/.test(e?.code||'')?e.code:'DOCUMENT_PROCESSING_UNAVAILABLE');}
 const result=JSON.parse(await readFile(dir+'/result.json','utf8'));return{...result,email:await readFile(dir+'/email.pdf'),clean:await readFile(dir+'/edo.pdf')};
 }finally{await rm(dir,{recursive:true,force:true});}
}
