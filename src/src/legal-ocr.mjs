import {renderPdfPage} from './legal-raster.mjs';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdtemp,writeFile,rm,access} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
const exec=promisify(execFile);
export function parseOcrTsv(tsv,{scale,width,height}){
 const words=String(tsv).split(/\r?\n/).slice(1).map(line=>line.split('\t')).filter(c=>c.length>=12&&c[0]==='5'&&Number(c[10])>=40&&c.slice(11).join('\t').trim()).map(c=>({text:c.slice(11).join('\t').trim(),x:Number(c[6])/scale,y:height-(Number(c[7])+Number(c[9]))/scale,width:Number(c[8])/scale,height:Number(c[9])/scale,confidence:Number(c[10])}));
 if(words.some(w=>![w.x,w.y,w.width,w.height,w.confidence].every(Number.isFinite)||w.x<0||w.y<0||w.x+w.width>width+2||w.y+w.height>height+2))throw new Error('OCR_INVALID_GEOMETRY');
 return words;
}
export async function recognizePage(page,{scale=2.5,ocrBin,pdfBytes,execImpl=exec}={}){
 const vp=page.getViewport({scale,rotation:0});
 if(vp.width*vp.height>10000000)throw new Error('OCR_PAGE_TOO_LARGE');
 const png=await renderPdfPage(pdfBytes,page.pageNumber,{scale});
 const dir=await mkdtemp(join(tmpdir(),'osmi-ocr-'));
 try{
  const file=join(dir,'page.png');await writeFile(file,png);
  const bundled=join(process.cwd(),'.legal-libreoffice/tesseract');let bin=ocrBin||process.env.LEGAL_TESSERACT_BIN;
  if(!bin){try{await access(bundled);bin=bundled;}catch{bin='tesseract';}}
  const {stdout}=await execImpl(bin,[file,'stdout','-l','rus+eng','--psm','3','tsv'],{timeout:45000,maxBuffer:4*1024*1024,env:{...process.env,OMP_THREAD_LIMIT:'1'}});
  return parseOcrTsv(stdout,{scale,width:vp.width/scale,height:vp.height/scale});
 }finally{await rm(dir,{recursive:true,force:true});}
}
