import { randomUUID } from 'node:crypto';

const validUsage = usage => Number.isSafeInteger(usage?.total) && usage.total >= 0;
export function reserveCall(store, { now, reservation, model, sourceId }) {
  if (!Number.isSafeInteger(reservation) || reservation <= 0) throw Error('MODEL_RESERVATION_INVALID');
  const day = new Date(now).toISOString().slice(0, 10), id = randomUUID();
  const call = { id, day, reservation, charged: reservation, model, sourceId, state: 'reserved', startedAt: new Date(now).toISOString() };
  store.put('modelCall', id, call);
  return call;
}

// A response with confirmed usage releases only that call's unused reservation.
// A timeout/crash retains the full amount and is never automatically replayed.
export function settleCall(store, callId, result) {
  if (!validUsage(result?.usage) || !result.responseId) return false;
  return store.transaction(() => {
    const call = store.get('modelCall', callId);
    if (!call || call.state !== 'reserved') return false;
    const delta = result.usage.total - call.charged;
    for (const [kind,id] of [['modelBudget',call.day],['modelBudgetTotal','all']]) {
      const ledger = store.get(kind,id);
      if (!ledger || ledger.reserved < call.charged) throw Error('MODEL_LEDGER_INCONSISTENT');
      store.put(kind,id,{...ledger,reserved:ledger.reserved+delta});
    }
    store.put('modelCall',call.id,{...call,state:'settled',charged:result.usage.total,responseId:result.responseId});
    return true;
  });
}

export function reconcileLegacyBudget(store,{legacyReservation}={}) {
  if (store.get('modelBudgetMigration','usage-v1')) return {state:'already_checked'};
  if (store.sourceMetadata().some(row=>row.state==='analysis_running') || store.count('modelCall')) return {state:'legacy_proof_incomplete'};
  const records = [...store.list('sourceAnalysis'),...store.list('rejectedAnalysis')];
  const responses = new Map();
  for (const record of records) {
    const at = record.analyzedAt || record.rejectedAt;
    if (!record.responseId || !validUsage(record.usage) || !Number.isFinite(Date.parse(at)) || responses.has(record.responseId)) return {state:'legacy_proof_incomplete'};
    responses.set(record.responseId,{day:new Date(at).toISOString().slice(0,10),total:record.usage.total});
  }
  const total = store.get('modelBudgetTotal','all');
  if (!total || !responses.size) return {state:'legacy_proof_incomplete'};
  if(total.calls!==responses.size){
    // Older evidence-v2 requests have a deterministic reservation contract.
    // Refund only individually reproducible accepted calls; leave every
    // unaccounted attempt fully reserved. The migration receipt prevents replay.
    const proven=records.map(record=>({record,reservation:legacyReservation?.(record)})).filter(({record,reservation})=>Number.isSafeInteger(reservation)&&reservation>=record.usage.total);
    if(!proven.length||total.calls<proven.length)return {state:'legacy_proof_incomplete'};
    const releases=new Map();for(const {record,reservation} of proven){const day=new Date(record.analyzedAt||record.rejectedAt).toISOString().slice(0,10);releases.set(day,(releases.get(day)||0)+reservation-record.usage.total);}
    const released=[...releases.values()].reduce((a,b)=>a+b,0);
    if(!released||total.reserved<released||[...releases].some(([day,amount])=>!store.get('modelBudget',day)||store.get('modelBudget',day).reserved<amount))return {state:'legacy_proof_incomplete'};
    return store.transaction(()=>{
      for(const [day,amount]of releases){const ledger=store.get('modelBudget',day);store.put('modelBudget',day,{...ledger,reserved:ledger.reserved-amount});}
      store.put('modelBudgetTotal','all',{...total,reserved:total.reserved-released});
      const result={state:'legacy_usage_partially_reconciled',confirmedCalls:proven.length,unresolvedCalls:total.calls-proven.length,released,charged:total.reserved-released};
      store.put('modelBudgetMigration','usage-v1',result);
      const health=store.get('sourceHealth','openai-analysis');if(['daily_budget_exhausted','lifetime_budget_exhausted'].includes(health?.state))store.put('sourceHealth','openai-analysis',{...health,state:'usage_reconciled',retryAt:null});
      return result;
    });
  }
  const days = new Map();
  for (const value of responses.values()) {const day=days.get(value.day)||{calls:0,total:0};day.calls++;day.total+=value.total;days.set(value.day,day);}
  const ledgers=store.list('modelBudget');
  const exactDays=[...days].every(([id,value])=>{const ledger=store.get('modelBudget',id);return ledger?.calls===value.calls && ledger.reserved>=value.total;});
  const actual=[...responses.values()].reduce((sum,r)=>sum+r.total,0);
  if (!exactDays || ledgers.reduce((sum,l)=>sum+l.calls,0)!==responses.size || total.reserved<actual) return {state:'legacy_proof_incomplete'};
  return store.transaction(()=>{
    for(const [id,value] of days){const before=store.get('modelBudget',id);store.put('modelBudget',id,{...before,reserved:value.total});}
    store.put('modelBudgetTotal','all',{...total,reserved:actual});
    const result={state:'legacy_usage_reconciled',calls:responses.size,released:total.reserved-actual,charged:actual};
    store.put('modelBudgetMigration','usage-v1',result);
    const health=store.get('sourceHealth','openai-analysis');
    if(['daily_budget_exhausted','lifetime_budget_exhausted'].includes(health?.state))store.put('sourceHealth','openai-analysis',{...health,state:'usage_reconciled',retryAt:null});
    return result;
  });
}
