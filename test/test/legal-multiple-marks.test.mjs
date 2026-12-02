import test from 'node:test';import assert from 'node:assert/strict';
import {findPlacements,pdfImagePlacement,regionInk} from '../../src/src/legal-document-prep.mjs';
import {parseOcrTsv} from '../../src/src/legal-ocr.mjs';
const block=(x=45,y=230)=>[{text:'ООО ОСМИ-ИТ Генеральный директор',x,y:y+30,width:220,height:10},{text:'Шрайбман',x:x+100,y,width:60,height:10}];
const page=(n=1,items=block())=>({number:n,width:595,height:842,items});
test('marks cover each qualifying block on each page and two separate columns',()=>{
 const p=findPlacements([page(1),page(2),page(3,[...block(45),...block(340)])]);assert.deepEqual(p.map(x=>x.page),[1,2,3,3]);assert.equal(new Set(p.map(x=>`${x.page}:${x.stamp.x}`)).size,4);
 const twice=page();twice.items.push({...twice.items[1]});assert.equal(findPlacements([twice]).length,1);
});
test('one occupied or low-confidence location blocks the entire multi-page package',()=>{
 const bad=page(2);bad.items.push({text:'Условия',x:160,y:170,width:70,height:10});assert.throws(()=>findPlacements([page(1),bad]),/UNCERTAIN/);
 const scan={...page(),ocr:true};scan.items[1].confidence=79;assert.throws(()=>findPlacements([scan]),/UNCERTAIN/);scan.items[1].confidence=95;assert.equal(findPlacements([scan]).length,1);
});
test('OCR TSV geometry maps image words to PDF points and rejects malformed geometry',()=>{
 const t='level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext\n5\t1\t1\t1\t1\t1\t100\t200\t120\t20\t96\tШрайбман';
 assert.deepEqual(parseOcrTsv(t,{scale:2,width:595,height:842}),[{text:'Шрайбман',x:50,y:732,width:60,height:10,confidence:96}]);
 assert.throws(()=>parseOcrTsv(t.replace('\t100\t200','\t-100\t200'),{scale:2,width:595,height:842}),/INVALID_GEOMETRY/);
});
test('canonical PDF coordinates preserve crop offsets and user unit without flattening',()=>{
 const r=pdfImagePlacement({height:1684,transform:[2,0,0,-2,-20,1684],rotation:0},{x:100,y:120,width:80,height:80});assert.equal(r.x,60);assert.equal(r.y,60);assert.equal(r.width,40);assert.equal(r.rotate.angle,0);
});
test('scan mark detection ignores a printed rule but detects dark handwriting and blue stamps',()=>{
 const width=100,height=40,data=new Uint8ClampedArray(width*height*4).fill(255);
 for(let x=0;x<100;x++){const i=(10*width+x)*4;data[i]=data[i+1]=data[i+2]=0;}assert.equal(regionInk(data,width,height).other,0);
 for(let y=15;y<35;y++)for(let x=30;x<40;x++){const i=(y*width+x)*4;data[i]=data[i+1]=data[i+2]=0;}assert.equal(regionInk(data,width,height).other,200);
 data[0]=0;data[1]=0;data[2]=180;assert.equal(regionInk(data,width,height).blue,1);
});
