const ACTIVE=[309,311,587,313,319,321,323,325,327,329,331,333,335,337,339,341,343,345];
// Separate REST queue: comments/cancellation never queue behind file conversion
// or the historical document archive sweep. Only active RPA57 items are read.
export class LegalControlWatcher{
 constructor(api,lease,{controls,conversations,cancelEnabled=true,allow=new Set(),onError=async()=>{}}){Object.assign(this,{api,lease,controls,conversations,cancelEnabled,allow,onError});this.cursors=new Map();}
 async poll(){
  if(!await this.lease.acquire())return;
  let start=0;
  for(;;){
   const page=await this.api.call('rpa.item.list',{typeId:57,filter:{stageId:ACTIVE},start,order:{id:'ASC'}});
   if(!Array.isArray(page.result?.items))throw new Error('INVALID_CONTROL_LIST');
   for(const item of page.result.items){
    if(!ACTIVE.includes(Number(item.stageId))||(this.allow.size&&!this.allow.has(String(item.id))))continue;
    try{
     const cursor=this.cursors.get(String(item.id))||0;
     const rows=await this.controls.timeline(item.id,{afterId:cursor,descending:true});
     if(!rows.length)continue;
     const result=this.cancelEnabled?await this.controls.cancel(item.id,{dryRun:false,timelineRows:rows}):{cancelled:false};
     if(!result.cancelled&&this.conversations)await this.conversations.process(item.id,{item,timelineRows:rows});
     const last=rows.reduce((n,r)=>Math.max(n,Number(r.id)||0),cursor);
     this.cursors.set(String(item.id),last);
    }catch(error){await this.onError(item.id,error);}
   }
   if(page.next===undefined)break;
   if(Number(page.next)<=start)throw new Error('INVALID_CONTROL_PAGINATION');start=Number(page.next);
  }
 }
}
