import {AsyncLocalStorage} from 'node:async_hooks';

// One rate-limited queue; urgent handoffs overtake queued background reads.
// A request already in flight is never interrupted or blindly retried.
export class ArchiveRequestQueue {
  constructor({intervalMs=1250,now=Date.now,sleep=ms=>new Promise(r=>setTimeout(r,ms))}={}) {
    this.intervalMs=intervalMs;this.now=now;this.sleep=sleep;this.pending=[];this.running=false;this.lastCall=0;this.sequence=0;this.lastPriority=null;this.burst=0;this.context=new AsyncLocalStorage();
  }
  run(priority,fn){return this.context.run(priority,fn);}
  enqueue(fn){return new Promise((resolve,reject)=>{this.pending.push({fn,resolve,reject,priority:this.context.getStore()??0,sequence:this.sequence++});if(!this.running){this.running=true;queueMicrotask(()=>this.drain());}});}
  async drain(){
    try{while(this.pending.length){await this.sleep(Math.max(0,this.intervalMs-(this.now()-this.lastCall)));this.pending.sort((a,b)=>a.priority-b.priority||a.sequence-b.sequence);let index=0;
      if(this.burst>=4&&this.pending[0].priority===this.lastPriority){const lower=this.pending.map((j,i)=>({j,i})).filter(x=>x.j.priority>this.lastPriority).sort((a,b)=>a.j.sequence-b.j.sequence)[0];if(lower)index=lower.i;}
      const [job]=this.pending.splice(index,1);this.burst=job.priority===this.lastPriority?this.burst+1:1;this.lastPriority=job.priority;this.lastCall=this.now();try{job.resolve(await job.fn());}catch(e){job.reject(e);}}}
    finally{this.running=false;if(this.pending.length){this.running=true;queueMicrotask(()=>this.drain());}}
  }
}

// This is an operation-local view, never a cross-handoff trust cache. Every new
// transfer (and every restart) re-reads archive contents and verifies PDF hashes.
export class ArchiveReadScope {
  constructor(){this.context=new AsyncLocalStorage();}
  run(fn){return this.context.getStore()?fn():this.context.run({folders:new Map(),metadata:new Map(),json:new Map(),jsonBytes:0},fn);}
  get(){return this.context.getStore();}
}
