export function processBotEvent(engine, event, { botId, live = false }) {
  return engine.store.transaction(() => {
    const key = String(event.eventId);
    if (!/^\d+$/.test(key)) throw new Error('BOT_EVENT_ID_REQUIRED');
    if (engine.store.get('botReceipt', key)) return;
    const d = event.data || {}, actorId = String(d.user?.id || '');
    const verifiedPrivate = String(d.bot?.id) === String(botId) && d.chat?.type === 'private' && /^[1-9]\d*$/.test(actorId) && String(d.message?.authorId) === actorId && !d.user?.bot && !d.user?.extranet && !d.message?.isSystem;
    if (!verifiedPrivate || !['ONIMBOTV2COMMANDADD', 'ONIMBOTV2MESSAGEADD'].includes(event.type)) {
      engine.store.put('botReceipt', key, { id: key, ignored: true }); return;
    }
    const raw = d.command ? `/${String(d.command.command).replace(/^\//, '')} ${d.command.params || ''}` : d.message?.text || '';
    const [command, ...args] = raw.trim().split(/\s+/);
    let message;
    try {
      if (command === '/pm') {
        if (args.length !== 3 || !args.every(x => /^[1-9]\d*$/.test(x))) throw new Error('FORMAT_PM_PROJECT_USER_HEAD');
        engine.assignPM({ projectId: args[0], pmId: args[1], headId: args[2], actorId });
        message = `PM проекта ${args[0]} назначен: ${args[1]}. Руководитель: ${args[2]}.`;
      } else if (command === '/approve') {
        if (!live) throw new Error('OBSERVATION_MODE_NO_EXECUTION');
        const action = engine.approve({ actionId: args[0], version: args[0], actorId });
        message = `Подтверждение принято. Статус: ${action.status}. Результат выполнения придёт отдельно.`;
      } else if (command === '/reject') {
        engine.reject({ actionId: args[0], actorId }); message = 'Предложение отклонено.';
      } else if (command === '/pending') {
        const actions = engine.store.list('action').filter(a => a.status === 'awaiting_approval' && a.approverId === actorId && engine.valid({ kind: 'notify', purpose: 'approval', actionId: a.id }));
        message = actions.length ? actions.map(a => `${a.params.title || a.params.text}\n/approve ${a.id}`).join('\n\n') : 'Карточек на подтверждение нет.';
      } else message = 'OSMI: /pending — мои подтверждения. Подтвердить или отклонить можно в карточке. Назначение PM доступно только Михаилу.';
    } catch (error) {
      engine.audit('bot.command_rejected', key, { actorId, code: error.message });
      message = `Команда не выполнена: ${error.message}`;
    }
    engine.enqueue(`bot-answer:${key}`, { kind: 'notify', recipientId: actorId, message });
    engine.store.put('botReceipt', key, { id: key, processedAt: engine.now() });
  });
}

export async function pollBot(engine, api, options) {
  const cursor = engine.store.get('cursor', 'work-bot')?.offset || 0;
  const result = await api.events(cursor);
  if (!Array.isArray(result?.events) || !Number.isInteger(result.nextOffset) || result.nextOffset < cursor) throw new Error('BOT_CURSOR_INVALID');
  for (const event of result.events) processBotEvent(engine, event, options);
  // Persist only after the whole received batch is durably handled; the next fetch acknowledges it.
  engine.store.put('cursor', 'work-bot', { offset: result.nextOffset });
}
