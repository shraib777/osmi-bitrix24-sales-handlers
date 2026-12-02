// Isolated document parser. A malformed PDF/native converter cannot crash CRM HTTP handling.
import fs from 'node:fs/promises';import {createHash}from'node:crypto';
import{prepareDocument,inspectPdf,convertToPdf,PreparationError}from'./legal-document-prep.mjs';
const dir=process.argv[2];if(!dir)process.exit(2);
try{const manifest=JSON.parse(await fs.readFile(dir+'/input.json','utf8')),bytes=await fs.readFile(dir+'/source'),stamp=await fs.readFile(dir+'/stamp.png'),signature=await fs.readFile(dir+'/signature.png');const result=await prepareDocument(bytes,manifest.name,{stamp,signature,loBin:manifest.loBin,fallbackEmail:manifest.fallbackEmail,ocr:true,ocrBin:manifest.ocrBin});
 if(manifest.approvedName&&!bytes.equals(await fs.readFile(dir+'/approved'))){const approved=await inspectPdf(await convertToPdf(await fs.readFile(dir+'/approved'),manifest.approvedName,{loBin:manifest.loBin}),{ocr:true,ocrBin:manifest.ocrBin});const text=approved.map(p=>p.text).join('').normalize('NFC').replace(/\s+/g,'');const h=createHash('sha256').update(text).digest('hex');if(h!==result.textHash)throw new PreparationError('PREPARED_TEXT_DIFFERS');}
 await fs.writeFile(dir+'/email.pdf',result.email);await fs.writeFile(dir+'/edo.pdf',result.clean);const{clean,email,...meta}=result;await fs.writeFile(dir+'/result.json',JSON.stringify(meta));
}catch(e){await fs.writeFile(dir+'/error.json',JSON.stringify({code:e instanceof PreparationError?e.code:'DOCUMENT_PROCESSING_UNAVAILABLE'}));process.exitCode=1;}
