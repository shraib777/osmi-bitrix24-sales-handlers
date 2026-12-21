// Isolate parsing from HTTP, cancellation polling and credentials.
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdtemp,writeFile,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

export async function readAttachment(bytes) {
  const dir=await mkdtemp(join(tmpdir(),'intake-'));
  try{
    await writeFile(join(dir,'source'),bytes,{mode:0o600});
    await promisify(execFile)(process.execPath,['--max-old-space-size=160',fileURLToPath(import.meta.url),dir],{
      timeout:120000,killSignal:'SIGKILL',maxBuffer:100000,env:{PATH:process.env.PATH,LANG:'C.UTF-8',HOME:dir,OMP_THREAD_LIMIT:'1'}
    });
    return JSON.parse(await readFile(join(dir,'parsed'),'utf8'));
  }finally{await rm(dir,{recursive:true,force:true});}
}

if(process.argv[1]===fileURLToPath(import.meta.url)){
  const dir=process.argv[2], bytes=await readFile(join(dir,'source'));
  let text,ocr=false;
  if(bytes.subarray(0,5).toString()==='%PDF-'){
    const {inspectPdf}=await import('./legal-document-prep.mjs');
    const pages=await inspectPdf(bytes,{ocr:true,maxPages:60});
    if(pages.some(p=>!p.text.trim()))throw Error('Incomplete text');
    text=pages.map(p=>p.text).join('\n');ocr=pages.some(p=>p.ocr);
  }else if(bytes[0]===80&&bytes[1]===75){
    const {intakeWordText}=await import('./docx-review.mjs');
    text=await intakeWordText(bytes);
  }else throw Error('Unknown attachment');
  if(!text?.trim()||text.length>120000)throw Error('Invalid attachment text');
  await writeFile(join(dir,'parsed'),JSON.stringify({text,ocr}),{mode:0o600});
}
