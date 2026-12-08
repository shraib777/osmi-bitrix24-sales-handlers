import test from 'node:test';import assert from 'node:assert/strict';
import{openStore}from'../../src/src/client-ops/store.mjs';import{GoogleMailSender,senderProbeMime,APPROVED_FROM}from'../../src/src/client-ops/mail-sender.mjs';
const account='owner@osmi.example';
async function setup(t,fetchImpl,from=APPROVED_FROM){const store=await openStore(':memory:');t.after(()=>store.close());store.put('googleAccount',account,{id:account,senderVerified:false});const read={messages:async()=>({messages:[{id:'m1'}]}),message:async()=>({id:'m1',labelIds:['SENT','INBOX'],payload:{headers:[{name:'From',value:`OSMI <${from}>`},{name:'To',value:account}]}})};return{store,read,api:new GoogleMailSender({accessToken:async()=> 'secret'},read,store,{fetchImpl})};}

test('probe MIME cannot inject headers or target an arbitrary recipient',()=>{assert.throws(()=>senderProbeMime('owner@osmi.example\r\nBcc: other@evil.example','<bad>'),/TARGET_INVALID/);});

test('sending uses fixed Google API origin and only the connected account receives the probe',async t=>{let captured,calls=0;const{api,store}=await setup(t,async(url,o)=>{calls++;captured={url,o};return{ok:true,json:async()=>({id:'m1'})};});assert.equal((await api.probe(account)).senderVerified,true);assert.equal(captured.url,'https://www.googleapis.com/gmail/v1/users/me/messages/send');assert.equal(captured.o.redirect,'error');const raw=Buffer.from(JSON.parse(captured.o.body).raw,'base64url').toString();assert.match(raw,/From: OSMI <info@osmi-it.ru>/);assert.match(raw,/To: <owner@osmi.example>/);assert.equal(/Cc:|Bcc:/.test(raw),false);await api.probe(account);assert.equal(calls,1);assert.equal(store.get('googleAccount',account).approvedSender,APPROVED_FROM);});

test('unconnected account is rejected before token acquisition or send',async t=>{const{api}=await setup(t,()=>{throw Error('MUST_NOT_SEND');});await assert.rejects(api.probe('stranger@elsewhere.example'),/ACCOUNT_NOT_CONNECTED/);});

test('Gmail rewriting From to primary address never verifies info alias',async t=>{const{api,store}=await setup(t,async()=>({ok:true,json:async()=>({id:'m1'})}),account);assert.equal((await api.probe(account)).senderVerified,false);assert.equal(store.get('googleAccount',account).senderVerified,false);});

test('unknown send is reconciled by Message-ID without repeating a POST',async t=>{let calls=0;const{api,store}=await setup(t,async()=>{calls++;throw Error('timeout');});assert.equal((await api.probe(account)).state,'unknown');assert.equal((await api.probe(account)).senderVerified,true);assert.equal(calls,1);assert.equal(store.get('googleAccount',account).senderVerified,true);});

test('definitive API rejection is retained without automatic retries',async t=>{let calls=0;const{api}=await setup(t,async()=>{calls++;return{ok:false,status:403};});assert.equal((await api.probe(account)).code,'GMAIL_SEND_ACCESS_REQUIRED');await api.probe(account);assert.equal(calls,1);});
