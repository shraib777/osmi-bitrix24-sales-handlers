import {execFile} from 'node:child_process';import {promisify} from 'node:util';
import {mkdtemp,readFile,writeFile,rm,access} from 'node:fs/promises';import {tmpdir} from 'node:os';import {join} from 'node:path';
import {PDFDocument,degrees} from 'pdf-lib';
const exec=promisify(execFile);
// Rasterization is isolated in Poppler. Native Canvas image rendering can crash
// the Node process on some image-only PDFs; parsing text never invokes it.
export async function renderPdfPage(bytes,number,{scale=2.5,rasterBin,execImpl=exec}={}){
 const dir=await mkdtemp(join(tmpdir(),'osmi-raster-'));
 try{
  const pdf=await PDFDocument.load(bytes);const page=pdf.getPage(number-1);page.setRotation(degrees(0));
  const size=page.getSize();if(size.width*size.height*scale*scale>10000000)throw Error('OCR_PAGE_TOO_LARGE');
  const source=join(dir,'source.pdf'),out=join(dir,'page');await writeFile(source,await pdf.save());
  const bundled=join(process.cwd(),'.legal-libreoffice/pdftoppm');let bin=rasterBin||process.env.LEGAL_PDFTOPPM_BIN;
  if(!bin){try{await access(bundled);bin=bundled;}catch{bin='pdftoppm';}}
  await execImpl(bin,['-f',String(number),'-l',String(number),'-singlefile','-cropbox','-png','-r',String(scale*72),source,out],{timeout:45000,maxBuffer:1024*1024,env:process.env});
  return await readFile(out+'.png');
 }finally{await rm(dir,{recursive:true,force:true});}
}
