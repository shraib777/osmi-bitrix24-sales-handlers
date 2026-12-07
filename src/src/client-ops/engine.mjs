import { createHash, randomUUID } from 'node:crypto';

const stable = value => {
  if (Array.isArray(value)) return value.map(stable);
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map(k => [k, stable(value[k])]));
  return value;
};
export const digest = value => createHash('sha256').update(JSON.stringify(stable(value))).digest('hex');
const date = value => { const result = new Date(value); if (!Number.isFinite(result.getTime())) throw new Error('INVALID_DATE'); return result.toISOString(); };
const id = value => { if (!value || !/^[\w:./@-]{1,250}$/u.test(String(value))) throw new Error('INVALID_ID'); return String(value); };

export class OperationsEngine {
  constructor(store, { ownerId, calendar, now = () => new Date().toISOString() }) {
    this.store = store; this.ownerId = id(ownerId); this.calendar = calendar; this.now = now;
  }
  audit(type, objectId, details = {}) {
    this.store.put('audit', randomUUID(), { type, objectId, at: this.now(), ...details });
  }
  once(event, fn) {
    const key = digest([id(event.source), id(event.accountId), id(event.id), id(event.version || '1')]);
    const fingerprint = digest(event);
    return this.store.transaction(() => {
      const prior = this.store.get('event', key);
      if (prior) {
        if (prior.fingerprint !== fingerprint) throw new Error('EVENT_VERSION_CONFLICT');
        return { ...prior.result, duplicate: true };
      }
      const result = fn();
      this.store.put('event', key, { id: key, source: event.source, sourceId: event.id, fingerprint, receivedAt: this.now(), result });
      return result;
    });
  }
  assignPM({ projectId, pmId, headId, actorId }) {
    return this.store.transaction(() => {
      projectId = id(projectId);
      if (String(actorId) !== this.ownerId) throw new Error('ONLY_OWNER_CAN_ASSIGN_PM');
      if (this.store.list('outbox').some(x => x.projectId === projectId && x.status === 'running' && x.kind === 'task.create')) throw new Error('PROJECT_ACTION_RUNNING');
      const prior = this.store.get('pm', projectId);
      const mapping = { projectId, pmId: id(pmId), headId: headId ? id(headId) : null, version: (prior?.version || 0) + 1, actorId: this.ownerId, at: this.now() };
      this.store.put('pm', projectId, mapping);
      this.audit('pm.assigned', projectId, { before: prior, after: mapping });
      for (const action of this.store.list('action').filter(a => a.projectId === projectId && ['awaiting_approval', 'queued'].includes(a.status))) {
        this.proposeAction({ kind: action.kind, requestId: action.requestId, params: action.params, sources: action.sources });
      }
      return mapping;
    });
  }
  enqueue(key, effect) {
    if (this.store.get('outbox', key)) return;
    this.store.put('outbox', key, { id: key, status: 'pending', createdAt: this.now(), ...effect });
  }
  incoming(event) {
    return this.once(event, () => {
      const requestId = id(event.requestId), projectId = event.projectId ? id(event.projectId) : null;
      const prior = this.store.get('request', requestId);
      if (prior && (prior.projectId !== projectId || prior.channel !== event.channel || prior.threadId !== String(event.threadId))) throw new Error('REQUEST_CONTEXT_CONFLICT');
      if (!['gmail', 'telegram', 'max'].includes(event.channel)) throw new Error('UNSUPPORTED_CHANNEL');
      if (!event.requiresAction) return { requestId, skipped: true };
      if (!event.sourceRef) throw new Error('SOURCE_REQUIRED');
      const newCycle = !prior || prior.state === 'resolved';
      const record = {
        ...prior, id: requestId, projectId, channel: event.channel, threadId: id(event.threadId),
        responsibleId: projectId ? null : (prior?.responsibleId || id(event.responsibleId || this.ownerId)),
        headId: prior?.headId || (event.headId ? id(event.headId) : null),
        cycle: newCycle ? (prior?.cycle || 0) + 1 : prior.cycle,
        state: newCycle ? 'awaiting_reaction' : prior.state,
        firstAt: newCycle ? date(event.occurredAt) : prior.firstAt,
        controlAt: newCycle ? this.calendar.addMinutes(event.occurredAt, 120) : prior.controlAt,
        sourceRef: event.sourceRef, updatedAt: this.now()
      };
      // Repeated "any news?" keeps the original timer and cycle.
      this.store.put('request', requestId, record);
      this.audit('client.message', requestId, { sourceRef: event.sourceRef, cycle: record.cycle });
      return { requestId, state: record.state, controlAt: record.controlAt };
    });
  }
  observedResponse(event) {
    return this.once(event, () => {
      const record = this.store.get('request', id(event.requestId));
      if (!record) throw new Error('REQUEST_NOT_FOUND');
      if (!event.sourceRef || !event.clientVisible || !['answered', 'clarification', 'acknowledged', 'postponed', 'delivered'].includes(event.result)) throw new Error('OBSERVED_RESPONSE_REQUIRED');
      record.history = [...(record.history || []), { at: date(event.occurredAt), sourceRef: event.sourceRef, result: event.result, previousControlAt: record.controlAt }];
      record.cycle++; // Cancel obsolete queued pings without erasing history.
      if (['answered', 'clarification', 'delivered'].includes(event.result)) record.state = 'resolved';
      else {
        record.state = 'awaiting_result';
        // "Tomorrow" must arrive with a sourced date or an explicitly marked internal control.
        if (event.controlAt) {
          record.controlAt = date(event.controlAt);
          if (record.controlAt <= date(event.occurredAt)) throw new Error('FUTURE_CONTROL_REQUIRED');
          record.controlBasis = event.controlBasis === 'client_exact' ? 'client_exact' : 'internal_interpretation';
        } else { record.state = 'awaiting_deadline'; record.controlAt = null; }
      }
      this.store.put('request', record.id, record);
      this.audit('client.response_observed', record.id, { state: record.state, sourceRef: event.sourceRef });
      return { requestId: record.id, state: record.state, controlAt: record.controlAt };
    });
  }
  promise(event) {
    return this.once(event, () => {
      if (!event.sourceRef || !event.quote || !event.projectId || !event.controlAt) throw new Error('PROMISE_SOURCE_REQUIRED');
      const key = id(event.requestId);
      const prior = this.store.get('request', key);
      if (prior && prior.projectId !== String(event.projectId)) throw new Error('REQUEST_CONTEXT_CONFLICT');
      const record = { ...prior, id: key, projectId: id(event.projectId), channel: event.channel, threadId: id(event.threadId), state: 'awaiting_result', cycle: (prior?.cycle || 0) + 1,
        controlAt: date(event.controlAt), precheckAt: event.precheckAt ? date(event.precheckAt) : null,
        tentative: Boolean(event.tentative), quote: String(event.quote), sourceRef: event.sourceRef,
        controlBasis: event.controlBasis === 'client_exact' ? 'client_exact' : 'internal_interpretation',
        history: [...(prior?.history || []), ...(prior ? [{ previousControlAt: prior.controlAt, sourceRef: prior.sourceRef }] : [])] };
      this.store.put('request', key, record); this.audit('promise.recorded', key, { controlBasis: record.controlBasis });
      return { requestId: key, state: record.state, controlAt: record.controlAt };
    });
  }
  proposeAction({ kind, requestId, params, sources }) {
    if (!['task.create', 'client.reply'].includes(kind)) throw new Error('UNSUPPORTED_ACTION');
    const request = this.store.get('request', id(requestId));
    if (!request || !sources?.length) throw new Error('ACTION_CONTEXT_REQUIRED');
    const mapping = request.projectId ? this.store.get('pm', request.projectId) : null;
    const approverId = request.projectId ? mapping?.pmId : request.responsibleId;
    if (!approverId) throw new Error('PM_NOT_ASSIGNED');
    if (kind === 'task.create' && (!request.projectId || !params.title || !params.description || !params.responsibleId || !params.doneWhen)) throw new Error('TASK_FIELDS_REQUIRED');
    if (kind === 'client.reply' && (!params.text || params.channel !== request.channel || params.threadId !== request.threadId)) throw new Error('REPLY_TARGET_MISMATCH');
    const snapshot = { kind, requestId, projectId: request.projectId, requestCycle: request.cycle, params, sources, approverId, mappingVersion: mapping?.version || 0 };
    const actionId = digest(snapshot), prior = this.store.get('action', actionId);
    if (prior) return prior;
    return this.store.transaction(() => {
      const action = { id: actionId, version: actionId, ...snapshot, status: 'awaiting_approval', createdAt: this.now() };
      const slot = `${requestId}:${kind}`;
      const previous = this.store.get('activeAction', slot);
      if (previous && previous.id !== actionId) {
        const old = this.store.get('action', previous.id);
        if (old?.status === 'running' || this.store.get('outbox', `execute:${old?.id}`)?.status === 'running') throw new Error('ACTION_RUNNING');
        if (old?.status === 'unknown') throw new Error('UNRESOLVED_EXTERNAL_RESULT');
        if (old?.status === 'succeeded' && kind === 'task.create') throw new Error('EXISTING_TASK_LINK_REQUIRED');
        if (['awaiting_approval', 'queued'].includes(old?.status)) this.store.put('action', old.id, { ...old, status: 'superseded' });
      }
      this.store.put('activeAction', slot, { id: actionId });
      this.store.put('action', actionId, action);
      this.enqueue(`proposal:${actionId}`, { kind: 'notify', projectId: request.projectId, recipientId: approverId, actionId, purpose: 'approval', message: `${kind === 'task.create' ? 'Предложена задача' : 'Подготовлен ответ'}: ${params.title || params.text}\nПодтвердить: /approve ${actionId}` });
      this.audit('action.proposed', actionId); return action;
    });
  }
  approve({ actionId, version, actorId }) {
    return this.store.transaction(() => {
      const action = this.store.get('action', id(actionId));
      if (!action || action.version !== version) throw new Error('ACTION_VERSION_MISMATCH');
      if (this.store.get('activeAction', `${action.requestId}:${action.kind}`)?.id !== action.id) throw new Error('ACTION_STALE');
      const map = action.projectId ? this.store.get('pm', action.projectId) : null;
      if (String(actorId) !== action.approverId || (action.projectId && (map?.pmId !== String(actorId) || map?.version !== action.mappingVersion))) throw new Error('CURRENT_PM_APPROVAL_REQUIRED');
      const request = this.store.get('request', action.requestId);
      if (!request || request.cycle !== action.requestCycle || request.state === 'resolved') throw new Error('ACTION_STALE');
      if (action.status !== 'awaiting_approval') return action;
      action.status = 'queued'; action.approvedBy = String(actorId); action.approvedAt = this.now();
      this.store.put('action', action.id, action);
      this.enqueue(`execute:${action.id}`, { kind: action.kind, actionId: action.id, projectId: action.projectId, params: action.params });
      this.audit('action.approved', action.id, { actorId: String(actorId), version }); return action;
    });
  }
  reject({ actionId, actorId }) {
    return this.store.transaction(() => {
      const a = this.store.get('action', id(actionId));
      if (!a || a.status !== 'awaiting_approval') throw new Error('ACTION_NOT_AWAITING_APPROVAL');
      const m = a.projectId ? this.store.get('pm', a.projectId) : null;
      if (a.approverId !== String(actorId) || (a.projectId && (m?.pmId !== String(actorId) || m?.version !== a.mappingVersion))) throw new Error('CURRENT_PM_APPROVAL_REQUIRED');
      a.status = 'declined'; this.store.put('action', a.id, a); this.audit('action.declined', a.id, { actorId: String(actorId) }); return a;
    });
  }
  valid(effect) {
    if (effect.actionId) {
      const a = this.store.get('action', effect.actionId), r = a && this.store.get('request', a.requestId);
      if (!a || !r || a.requestCycle !== r.cycle || r.state === 'resolved' || this.store.get('activeAction', `${a.requestId}:${a.kind}`)?.id !== a.id) return false;
      if (a.projectId) { const m = this.store.get('pm', a.projectId); if (m?.pmId !== a.approverId || m?.version !== a.mappingVersion) return false; }
      if (effect.kind !== 'notify' && a.status !== 'queued') return false;
      if (effect.purpose === 'approval' && a.status !== 'awaiting_approval') return false;
    }
    if (effect.requestId) {
      const r = this.store.get('request', effect.requestId);
      if (!r || r.cycle !== effect.cycle || r.state === 'resolved') return false;
      if (r.projectId && this.store.get('pm', r.projectId)?.version !== effect.mappingVersion) return false;
    }
    return true;
  }
  tick(at = this.now()) {
    return this.store.transaction(() => {
      if (!this.calendar.isWorking(at)) return;
      for (const r of this.store.list('request')) {
        if (r.state === 'resolved') continue;
        const mapping = r.projectId ? this.store.get('pm', r.projectId) : null;
        const owner = r.projectId ? mapping?.pmId : r.responsibleId;
        if (!owner) {
          this.enqueue(`pm-missing:${r.projectId}`, { kind: 'notify', recipientId: this.ownerId, purpose: 'setup', message: `Назначь PM проекта ${r.projectId} через /pm <проект> <сотрудник> <руководитель>.` });
          continue;
        }
        if (!r.controlAt) continue;
        const head = r.projectId ? mapping.headId : r.headId;
        const version = mapping?.version || 0;
        const base = { kind: 'notify', projectId: r.projectId, requestId: r.id, cycle: r.cycle, mappingVersion: version };
        const phases = [
          ...(r.precheckAt ? [['precheck', r.precheckAt, owner, 'Приближается ориентир отправки']] : []),
          ['first', r.controlAt, owner, r.state === 'awaiting_reaction' ? 'Клиент ждёт реакции два рабочих часа' : 'Ориентир прошёл, результат не подтверждён'],
          ['repeat', this.calendar.addMinutes(r.controlAt, 60), owner, 'Повтор: нужен статус по обращению клиента'],
          ['head', this.calendar.addMinutes(r.controlAt, 120), head, r.state === 'awaiting_reaction' ? 'Риск: клиент ждёт реакции четыре рабочих часа, статус не подтверждён' : 'Риск: ориентир прошёл два рабочих часа назад, статус не подтверждён']
        ];
        // After a downtime, one latest relevant notification per recipient, not a burst of old pings.
        const latest = new Map();
        for (const [phase, due, recipient, message] of phases) {
          if (date(at) < due || !recipient) continue;
          const key = `request:${r.id}:${r.cycle}:${version}:${phase}`;
          if (!this.store.get('outbox', key)) latest.set(recipient, { key, effect: { ...base, recipientId: recipient, phase, message: `${message}\nИсточник: ${r.sourceRef}` } });
        }
        for (const { key, effect } of latest.values()) {
          for (const pending of this.store.list('outbox')) {
            if (pending.status === 'pending' && pending.requestId === r.id && pending.cycle === r.cycle && pending.recipientId === effect.recipientId && pending.id !== key && pending.phase !== 'daily') {
              this.store.put('outbox', pending.id, { ...pending, status: 'superseded' });
            }
          }
          this.enqueue(key, effect);
        }
        // Mark older due phases as superseded, so they cannot reappear at the next tick.
        for (const [phase, due, recipient] of phases) {
          if (date(at) < due || !recipient) continue;
          const key = `request:${r.id}:${r.cycle}:${version}:${phase}`;
          if (!this.store.get('outbox', key)) this.store.put('outbox', key, { id: key, kind: 'notify', status: 'superseded' });
        }
        const escalationAt = this.calendar.addMinutes(r.controlAt, 120);
        if (!head && date(at) >= escalationAt) this.enqueue(`head-missing:${r.projectId || owner}`, { kind: 'notify', recipientId: this.ownerId, purpose: 'setup', message: `Не задан руководитель для эскалации по ${r.projectId || owner}. Требуется настроить адресата; эскалация руководителю не доставлена.` });
        if (date(at) >= this.calendar.nextWorkingDay(escalationAt)) {
          for (const recipientId of new Set([owner, head].filter(Boolean))) {
            this.enqueue(`daily:${r.id}:${r.cycle}:${version}:${this.calendar.day(at)}:${recipientId}`, { ...base, recipientId, phase: 'daily', message: `Обращение остаётся открытым: нужен статус и следующий шаг.\nИсточник: ${r.sourceRef}` });
          }
        }
      }
      for (const a of this.store.list('action')) {
        if (a.status !== 'awaiting_approval' || date(at) < this.calendar.addMinutes(a.createdAt, 60)) continue;
        if (this.valid({ actionId: a.id, purpose: 'approval', kind: 'notify' })) this.enqueue(`approval-reminder:${a.id}`, { kind: 'notify', actionId: a.id, purpose: 'approval', recipientId: a.approverId, message: `Карточка ждёт подтверждения: /approve ${a.id}` });
      }
    });
  }
  recordResult(effect, status, result) {
    if (!effect.actionId || effect.kind === 'notify') return;
    const a = this.store.get('action', effect.actionId);
    a.status = status; a.result = result; this.store.put('action', a.id, a);
    this.audit(`action.${status}`, a.id, { result });
    this.enqueue(`report:${effect.id}:${status}`, { kind: 'notify', recipientId: a.approverId, purpose: 'result', message: `${status === 'succeeded' ? 'Выполнено' : status === 'unknown' ? 'Результат не подтверждён, повтор удержан' : 'Действие не выполнено'}: ${a.kind}${result?.id ? `, ID ${result.id}` : ''}` });
  }
}

export async function drainOutbox(engine, transport, { limit = 50 } = {}) {
  const store = engine.store;
  for (const candidate of store.list('outbox').filter(x => x.status === 'pending').slice(0, limit)) {
    const effect = store.transaction(() => {
      const current = store.get('outbox', candidate.id);
      if (current.status !== 'pending') return null;
      if (!engine.valid(current)) { current.status = 'superseded'; store.put('outbox', current.id, current); return null; }
      current.status = 'running'; current.startedAt = engine.now(); store.put('outbox', current.id, current); return current;
    });
    if (!effect) continue;
    let status, result;
    try { result = await transport(effect); if (!result?.verified) throw Object.assign(new Error('UNVERIFIED_RESULT'), { uncertain: true }); status = 'succeeded'; }
    catch (error) { status = error.knownFailure ? 'failed' : 'unknown'; result = { code: error.code || 'EXTERNAL_RESULT_UNCONFIRMED' }; }
    store.transaction(() => {
      store.put('outbox', effect.id, { ...effect, status, result, finishedAt: engine.now() });
      engine.recordResult(effect, status, result);
    });
  }
}

export function recoverInterrupted(engine) {
  engine.store.transaction(() => {
    for (const effect of engine.store.list('outbox').filter(x => x.status === 'running')) {
      const result = { code: 'PROCESS_INTERRUPTED_RECONCILE_BEFORE_RETRY' };
      engine.store.put('outbox', effect.id, { ...effect, status: 'unknown', result });
      engine.recordResult(effect, 'unknown', result);
    }
  });
}
