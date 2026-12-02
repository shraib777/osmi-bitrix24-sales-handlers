import test from'node:test';import assert from'node:assert/strict';import{ArchiveRequestQueue}from'../../src/src/legal-archive-io.mjs';
const gate=()=>{let resolve;const promise=new Promise(r=>resolve=r);return{promise,resolve};};
test('handoff overtakes queued background calls without interrupting an in-flight call',async()=>{
 const q=new ArchiveRequestQueue({intervalMs:0}),started=gate(),release=gate(),order=[];
 const first=q.run(10,()=>q.enqueue(async()=>{order.push('inflight');started.resolve();await release.promise;}));await started.promise;
 const bg=q.run(10,()=>q.enqueue(async()=>order.push('background'))),handoff=q.run(-10,()=>q.enqueue(async()=>order.push('handoff'))),control=q.run(-20,()=>q.enqueue(async()=>order.push('cancel')));
 release.resolve();await Promise.all([first,bg,handoff,control]);assert.deepEqual(order,['inflight','cancel','handoff','background']);
});
test('one queue preserves spacing and continues after failures across async priority contexts',async()=>{
 let now=100;const starts=[],q=new ArchiveRequestQueue({intervalMs:800,now:()=>now,sleep:async ms=>{now+=ms;}});
 const jobs=[10,-10,-20].map((p,i)=>q.run(p,()=>q.enqueue(async()=>{starts.push(now);if(i===1)throw Error('synthetic');return i;})));
 const r=await Promise.allSettled(jobs);assert.equal(r.filter(x=>x.status==='rejected').length,1);assert.deepEqual(starts,[800,1600,2400]);
 assert.equal(await q.enqueue(async()=>true),true);assert.equal(now,3200);
});
test('a continuous urgent burst still lets a queued lower priority job progress',async()=>{
 const q=new ArchiveRequestQueue({intervalMs:0}),started=gate(),release=gate(),order=[];
 const first=q.run(-20,()=>q.enqueue(async()=>{order.push('first');started.resolve();await release.promise;}));await started.promise;
 const bg=q.run(10,()=>q.enqueue(async()=>order.push('background'))),jobs=Array.from({length:12},(_,i)=>q.run(-20,()=>q.enqueue(async()=>order.push(i))));
 release.resolve();await Promise.all([first,bg,...jobs]);assert.ok(order.indexOf('background')<=4);
});
