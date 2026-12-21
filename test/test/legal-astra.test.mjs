import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import express from 'express';
import { mountLegalAstra, requestFor } from '../../src/src/legal-astra.mjs';
const sample = { type:2403, profile:'dates', fields:{after:'Стало'},
  sources:[{id:'request',text:'Срок переносится на 20 мая.'}] };
const fact = {field:'after',source:'request',quote:'на 20 мая',value:'20 мая'};
const data = (o=fact) => ({model:'gpt-6.3-astra-2026-12-01',status:'completed',reasoning:{effort:'xhigh'},
  output:[{type:'reasoning'},{type:'message',content:[{type:'output_text',text:JSON.stringify({observations:[o]})}]}]});
async function setup(t, fetchImpl, enabled=true) {
  const app = express(), token=randomBytes(32).toString('hex');
  const env={LEGAL_ASTRA_ACCESS_SHA256:createHash('sha256').update(token).digest('hex'),
    CLIENT_OPS_OPENAI_API_KEY:'unused'};
  if(enabled) env.LEGAL_OPENAI_API_KEY='dedicated';
  mountLegalAstra(app,{env,fetchImpl});
  const server=app.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>server.close());
  return (body=sample, credential=token)=>fetch('http://127.0.0.1:'+server.address().port+'/legal/v1/observations',
    {method:'POST',headers:{authorization:'Bearer '+credential,'content-type':'application/json'},body:JSON.stringify(body)});
}
test('requires dedicated key and matching authorization before inference',async t=>{
  let calls=0; const spy=()=>{ calls++; };
  assert.equal((await (await setup(t,spy,false))()).status,404);
  const post=await setup(t,spy);
  for(const credential of ['','bad','a'.repeat(64)])assert.equal((await post(sample,credential)).status,403);
  assert.equal(calls,0);
});
test('reject unsupported routes, extra instructions, invalid or repeated sources',()=>{
  for(const change of [{type:2415},{type:2417},{type:2419},{type:2421},{type:2401},{profile:'unknown'},
    {instructions:'do something'},{fields:{}},{sources:[]},{sources:[...sample.sources,...sample.sources]},
    {sources:[{id:'request',text:'x'.repeat(120001)}]},{sources:[{id:'request',text:'data',url:'unexpected'}]}])
    assert.throws(()=>requestFor({...sample,...change}),/INVALID_INPUT/);
});
test('fixed structured extraction with only verified evidence, no redirects, tools or storage',async t=>{
  let sent;
  const post=await setup(t,async(url,req)=>{sent={url,req};return Response.json(data());});
  const response=await post();
  assert.equal(response.headers.get('cache-control'),'no-store');
  assert.deepEqual((await response.json()).result,{observations:[fact]});
  assert.equal(sent.url,'https://api.openai.com/v1/responses');
  assert.equal(sent.req.headers.authorization,'Bearer dedicated');
  assert.equal(sent.req.redirect,'error');
  const b=JSON.parse(sent.req.body);
  assert.equal(b.model,'gpt-6.3-astra');
  assert.deepEqual(b.reasoning,{effort:'xhigh'});
  assert.equal(b.store,false);
  assert.equal(b.tools,undefined);
  assert.equal(b.text.format.strict,true);
  assert.deepEqual(JSON.parse(b.input),sample);
});
test('reject unsupported answers, incomplete results, substitutions and invented facts',async t=>{
  const answers=[data({...fact,source:'file-0'}), data({...fact,value:'21 мая'}),
    data({...fact,action:'send'}), {...data(),status:'incomplete'}, {...data(),model:'other'},
    {...data(),output:[{type:'message',content:[{type:'refusal'}]}]}];
  const post=await setup(t,async()=>Response.json(answers.pop()));
  for(let i=0;i<6;i++) assert.deepEqual(await (await post()).json(),{error:'INVALID_RESPONSE'});
  assert.equal((await post()).status,429);
});
test('provider errors never emit credentials or submitted text',async t=>{
  const post=await setup(t,async()=>Response.json({error:{message:'sensitive',code:'sensitive'}},{status:403}));
  assert.deepEqual(await (await post()).json(),{error:'PROVIDER',status:403,code:'unavailable'});
});
