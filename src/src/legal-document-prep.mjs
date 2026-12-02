import {renderPdfPage} from './legal-raster.mjs';
import {recognizePage} from './legal-ocr.mjs';
import {createHash} from 'node:crypto';
import {mkdtemp,readFile,writeFile,rm,access} from 'node:fs/promises';
import {tmpdir} from 'node:os';import path from 'node:path';import {execFile} from 'node:child_process';import {promisify} from 'node:util';
import {PDFDocument,degrees} from 'pdf-lib';import {PNG} from 'pngjs';import JSZip from 'jszip';import xml from 'xml-js';
const exec=promisify(execFile), hash=x=>createHash('sha256').update(x).digest('hex');
export class PreparationError extends Error{constructor(code){super(code);this.code=code;}}
const ownDomain=e=>/@(?:osmi-it\.ru|osmi-ai\.ru)$/i.test(e);
export function extractRecipient(pages,fallback){
 const found=[]; for(const p of pages){const matches=[...p.text.matchAll(/[A-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Z0-9](?:[A-Z0-9.-]*[A-Z0-9])?\.[A-Z]{2,}/ig)];for(const m of matches){const email=m[0].toLowerCase().replace(/[.,;:]+$/,'');if(ownDomain(email))continue;found.push({email,page:p.number,context:p.text.slice(Math.max(0,m.index-150),m.index+email.length+150),method:p.ocr?'OCR':'текст документа'});}}
 const unique=[...new Set(found.map(r=>r.email))];
 const ranked=found.filter(x=>/уведомлен|документооборот|корреспонден|направл|для обмена|электронн.*почт/i.test(x.context));
 const preferred=[...new Set(ranked.map(r=>r.email))];
 const selected=preferred.length===1?preferred[0]:unique.length===1?unique[0]:null;
 // OCR addresses are never treated as certain merely because OCR returned them.
 const evidence=selected&&found.find(x=>x.email===selected&&!x.method.includes('OCR'));
 if(evidence)return{email:selected,status:'found',page:evidence.page,method:evidence.method};
 return{email:String(fallback||'').trim().toLowerCase(),status:unique.length?'ambiguous_or_ocr':'not_found',method:'email представителя клиента из заявки'};
}
export function recipientList(...values){return [...new Set(values.flat().flatMap(v=>String(v||'').split(/[;,\s]+/)).map(v=>v.trim().toLowerCase()).filter(v=>/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(v)))];}
export function cropMark(bytes){const src=PNG.sync.read(bytes);let x0=src.width,y0=src.height,x1=0,y1=0;for(let y=0;y<src.height;y++)for(let x=0;x<src.width;x++){const i=(y*src.width+x)*4;if(src.data[i+3]>16&&Math.min(...src.data.subarray(i,i+3))<245){x0=Math.min(x0,x);y0=Math.min(y0,y);x1=Math.max(x1,x);y1=Math.max(y1,y);}}if(x0>x1)throw new PreparationError('MARK_ASSET_EMPTY');const out=new PNG({width:x1-x0+1,height:y1-y0+1});PNG.bitblt(src,out,x0,y0,out.width,out.height,0,0);return PNG.sync.write(out);}
export async function acceptedDocx(bytes){const zip=await JSZip.loadAsync(bytes);for(const n of Object.keys(zip.files).filter(n=>/^word\/(document|header\d*|footer\d*)\.xml$/.test(n))){let tree=xml.xml2js(await zip.file(n).async('string'));const clean=nodes=>nodes.flatMap(node=>{if(['w:del','w:moveFrom','w:commentRangeStart','w:commentRangeEnd','w:commentReference'].includes(node.name))return[];if(node.elements)node.elements=clean(node.elements);if(['w:ins','w:moveTo'].includes(node.name))return node.elements||[];return[node];});tree.elements=clean(tree.elements||[]);zip.file(n,xml.js2xml(tree));}return zip.generateAsync({type:'nodebuffer'});}
export async function convertToPdf(bytes,name,{loBin=process.env.LEGAL_SOFFICE_BIN||'soffice',execImpl=exec}={}){
 if(bytes.subarray(0,5).toString()==='%PDF-')return Buffer.from(bytes);
 if(!/\.docx$/i.test(name))throw new PreparationError('DOCUMENT_FORMAT_UNSUPPORTED');
 const dir=await mkdtemp(path.join(tmpdir(),'osmi-legal-'));try{const input=path.join(dir,'source.docx');await writeFile(input,await acceptedDocx(bytes));await execImpl(loBin,[`-env:UserInstallation=file://${dir}/profile`,'--headless','--nologo','--nodefault','--nofirststartwizard','--convert-to','pdf:writer_pdf_Export','--outdir',dir,input],{timeout:90000,maxBuffer:1024*1024,env:process.env});const out=await readFile(path.join(dir,'source.pdf'));if(out.subarray(0,5).toString()!=='%PDF-')throw new Error();return out;}catch(e){if(e instanceof PreparationError)throw e;throw new PreparationError('DOCUMENT_CONVERSION_UNAVAILABLE');}finally{await rm(dir,{recursive:true,force:true});}}
export async function inspectPdf(bytes,{ocr=false,maxPages=80,ocrImpl=recognizePage,ocrBin}={}){
 const canvas=await import('@napi-rs/canvas');for(const k of ['DOMMatrix','ImageData','Path2D'])if(!globalThis[k])globalThis[k]=canvas[k];
 const {getDocument,OPS}=await import('pdfjs-dist/legacy/build/pdf.mjs');const doc=await getDocument({data:new Uint8Array(bytes),useSystemFonts:true,isEvalSupported:false}).promise;
 if(doc.numPages>maxPages){await doc.destroy();throw new PreparationError('DOCUMENT_TOO_MANY_PAGES');}
 const pages=[];
 try{for(let n=1;n<=doc.numPages;n++){const page=await doc.getPage(n);const viewport=page.getViewport({scale:1,rotation:0});const tc=await page.getTextContent();let items=tc.items.filter(i=>i.str).map(i=>{const[a,b,c,d,e,f]=viewport.transform,x=i.transform[4],y=i.transform[5],unit=Math.hypot(a,b);return{text:i.str,x:a*x+c*y+e,y:viewport.height-(b*x+d*y+f),width:i.width*unit,height:(i.height||Math.abs(i.transform[3]))*unit};});let text=items.map(x=>x.text).join(' '),usedOCR=false;
 const nativeText=text;let raster=false;
 if(ocr){
  const ops=await page.getOperatorList();const hasImage=ops.fnArray.some(x=>[OPS.paintImageXObject,OPS.paintInlineImageXObject,OPS.paintImageMaskXObject,OPS.paintImageXObjectRepeat,OPS.paintImageMaskXObjectGroup].includes(x));raster=hasImage;
  if(!items.length||(hasImage&&!/шра[йи]бман/i.test(text))){
   try{const recognized=await ocrImpl(page,{ocrBin,pdfBytes:bytes});if(recognized.length){items=recognized;text=items.map(x=>x.text).join(' ');usedOCR=true;}}
   catch{throw new PreparationError('DOCUMENT_OCR_UNAVAILABLE');}
  }
 }
 usedOCR=usedOCR||!items.length;
 pages.push({number:n,width:viewport.width,height:viewport.height,text,nativeText,items,ocr:usedOCR,raster,rotation:0,transform:viewport.transform});page.cleanup();}
 return pages;}finally{await doc.destroy();}
}
export function findPlacements(pages){
 const candidates=pages.flatMap(p=>p.items.filter(i=>/шра[йи]бман/i.test(i.text)).map(i=>({p,i})));
 const places=[];
 for(const{p,i}of candidates){
  const neighborhood=p.items.filter(t=>Math.abs(t.y-i.y)<160&&Math.abs(t.x-i.x)<260).map(t=>t.text).join(' ');
  if(!/генеральн|осми|директор/i.test(neighborhood)||i.y>p.height*.55)continue;
  if(p.ocr&&Number(i.confidence||0)<80)throw new PreparationError('SIGNATURE_POSITION_UNCERTAIN');
  const ownColumn=i.x<p.width/2?0:p.width/2,x=Math.min(ownColumn+145,p.width-140),y=i.y-132,size=40*72/25.4;
  if(y<36||x+size>p.width-20)throw new PreparationError('SIGNATURE_POSITION_UNCERTAIN');
  if(p.items.some(t=>t.text.trim()&&t.y>y-2&&t.y-t.height<y+size&&t.x+t.width>x&&t.x<x+size))throw new PreparationError('SIGNATURE_POSITION_UNCERTAIN');
  const place={page:p.number,stamp:{x,y,width:size,height:size},signature:{x:/_{3,}/.test(i.text)?i.x+5:Math.max(ownColumn+20,i.x-100),y:i.y+12,width:33.5*72/25.4},ocr:p.ocr,raster:p.raster};
  if(places.some(a=>a.page===place.page&&Math.abs(a.stamp.x-x)<5&&Math.abs(a.stamp.y-y)<5))continue;
  if(places.some(a=>a.page===place.page&&a.stamp.x<x+size&&a.stamp.x+size>x&&a.stamp.y<y+size&&a.stamp.y+size>y))throw new PreparationError('SIGNATURE_POSITION_UNCERTAIN');
  places.push(place);
 }
 if(!places.length)throw new PreparationError('SIGNATURE_POSITION_UNCERTAIN');
 return places;
}
export const findPlacement=pages=>findPlacements(pages)[0];
export function regionInk(data,width,height){
 let blue=0,other=0;
 for(let y=0;y<height;y++){
  let run=0;const dark=[];
  for(let x=0;x<width;x++){const i=(y*width+x)*4,r=data[i],g=data[i+1],b=data[i+2];
   if(b>70&&b>r*1.3&&b>g*1.05)blue++;
   if(Math.min(r,g,b)<150){run++;dark.push(x);}else run=0;
  }
  // Printed horizontal signing rules may cross the signature, unlike pen strokes.
  let maxRun=0,current=0,last=-2;for(const x of dark){current=x===last+1?current+1:1;maxRun=Math.max(maxRun,current);last=x;}
  if(maxRun<Math.max(40,width*.55))other+=dark.length;
 }
 return{blue,other};
}
async function existingMarks(bytes,placements){
 for(const n of new Set(placements.map(x=>x.page))){
  const scale=2,img=PNG.sync.read(await renderPdfPage(bytes,n,{scale}));
  for(const place of placements.filter(x=>x.page===n))for(const r of[place.stamp,place.signature]){
   const x=Math.floor(Math.max(0,r.x*scale)),y=Math.floor(Math.max(0,img.height-(r.y+r.height)*scale)),w=Math.ceil(Math.min(img.width-x,r.width*scale)),h=Math.ceil(Math.min(img.height-y,r.height*scale));
   if(w<1||h<1)throw new PreparationError('SIGNATURE_POSITION_UNCERTAIN');
   const crop=new PNG({width:w,height:h});PNG.bitblt(img,crop,x,y,w,h,0,0);const ink=regionInk(crop.data,w,h);
   if(ink.blue>30||((place.ocr||place.raster)&&ink.other>Math.max(80,w*h*.001)))throw new PreparationError('DOCUMENT_ALREADY_MARKED');
  }
 }
}
export async function prepareDocument(bytes,name,{stamp,signature,fallbackEmail,loBin,ocr=true,ocrBin}={}){
 if(!stamp||!signature)throw new PreparationError('MARK_ASSETS_UNAVAILABLE');
 const pdf=await convertToPdf(bytes,name,{loBin});
 if(/\/ByteRange\s*\[/.test(pdf.toString('latin1')))throw new PreparationError('DOCUMENT_ALREADY_DIGITALLY_SIGNED');
 const document=await PDFDocument.load(pdf);if(document.getSubject()?.includes('OSMI_AUTOMARK_'))throw new PreparationError('DOCUMENT_ALREADY_MARKED');
 const pages=await inspectPdf(pdf,{ocr,ocrBin}),recipient=extractRecipient(pages,fallbackEmail);if(pages.every(p=>!p.items.length))throw new PreparationError('SCANNED_SIGNATURE_REQUIRES_REVIEW');const placements=findPlacements(pages);
 const sigBytes=cropMark(signature),stampBytes=cropMark(stamp),sig=await document.embedPng(sigBytes),st=await document.embedPng(stampBytes);
 for(const place of placements){const sigHeight=place.signature.width*sig.height/sig.width;place.signature={...place.signature,y:place.signature.y-sigHeight,height:sigHeight};
 const collision=pages[place.page-1].items.some(t=>Math.abs(t.y-(place.signature.y+place.signature.height-12))>3&&t.text.trim()&&t.y>place.signature.y&&t.y-t.height<place.signature.y+place.signature.height&&t.x+t.width>place.signature.x&&t.x<place.signature.x+place.signature.width);if(collision)throw new PreparationError('SIGNATURE_POSITION_UNCERTAIN');
 }
 await existingMarks(pdf,placements);
 for(const place of placements){const page=document.getPage(place.page-1),meta=pages[place.page-1];for(const[asset,r]of[[st,place.stamp],[sig,place.signature]])page.drawImage(asset,pdfImagePlacement(meta,r));}
 document.setSubject(`OSMI_AUTOMARK_${hash(pdf)}_${hash(stampBytes)}_${hash(sigBytes)}`);
 const email=Buffer.from(await document.save());const after=await inspectPdf(email);
 if(pages.some((p,i)=>p.nativeText!==after[i]?.nativeText))throw new PreparationError('DOCUMENT_TEXT_CHANGED');
 return{clean:pdf,email,recipient,placement:placements[0],placements,sourceHash:hash(bytes),cleanHash:hash(pdf),emailHash:hash(email),textHash:hash(pages.map(p=>p.text).join('').normalize('NFC').replace(/\s+/g,''))};
}

export function pdfImagePlacement(page,rect){
 if(!page.transform)return rect;
 const[a,b,c,d,e,f]=page.transform,det=a*d-b*c,dx=rect.x-e,dy=page.height-rect.y-f,unit=Math.hypot(a,b);
 return{...rect,x:(dx*d-dy*c)/det,y:(dy*a-dx*b)/det,width:rect.width/unit,height:rect.height/unit,rotate:degrees(page.rotation||0)};
}
