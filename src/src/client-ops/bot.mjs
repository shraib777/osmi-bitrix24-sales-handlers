import { assignMeetingIdentity } from './meeting-delivery.mjs';
import { handleScheduling, schedulingError } from './scheduling.mjs';

export function processBotEvent(engine, event, { botId, live = false, googleOAuth = null }) {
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
    let message, keyboard;
    try {
      const scheduling = handleScheduling(engine,{actorId,key,command,args,raw,live});
      if(scheduling){message=scheduling.message;keyboard=scheduling.keyboard;}
      else if (command === '/connectgoogle') {
        if (actorId !== engine.ownerId) throw new Error('ONLY_OWNER_CAN_CONNECT_ACCOUNT');
        if (!googleOAuth) throw new Error('GOOGLE_CONFIGURATION_REQUIRED');
        message = `Подключение отдельного аккаунта Google для сервера (ссылка действует 10 минут):\n${googleOAuth.begin(actorId, args[0])}\nДоступ Codex не используется. Отправка клиентам этим действием не включается.`;
      } else if (command === '/slots') {
        if(actorId!==engine.ownerId)throw Error('CALENDAR_OWNER_MAPPING_REQUIRED');
        const accounts=engine.store.list('googleAccount').filter(a=>a.calendarEnabled!==false),account=args[0]|| (accounts.length===1?accounts[0].id:null);
        if(!account||!accounts.some(a=>a.id===account))throw Error('CONNECTED_CALENDAR_ACCOUNT_REQUIRED');
        engine.store.put('calendarRequest',key,{id:key,actorId,account,state:'pending',requestedAt:engine.now()});
        message='Проверяю календарь: пришлю все подходящие окна на неделю для встречи на60 минут, начиная минимум через день.';
      } else if (command === '/status') {
        if (actorId !== engine.ownerId) throw new Error('ONLY_OWNER_CAN_VIEW_SYSTEM_STATUS');
        const accounts = engine.store.list('googleAccount');
        message = `Рабочий бот: подключён.\nGoogle: ${accounts.length} подключённых аккаунтов.\nЗаписей источников, ожидающих обработки: ${engine.store.sourceMetadata().filter(x => x.state === 'pending_processing').length}.\nГотовых пересказов/протоколов из Толка: ${engine.store.count('nativeMeeting')}.\nИсточников разобрано OpenAI: ${engine.store.count('sourceAnalysis')}.\nСостояние источников:\n${engine.store.list('sourceHealth').map(x => `${x.source}: ${x.state}`).join('\n') || 'Непрерывные источники пока не подключены.'}\nАнализ сохраняет факты с цитатами; применение этих результатов к CRM и отправка клиентам ещё не включены.\nРПА для контроля сроков не используется.`;
      } else if (command === '/identity') {
        if (args.length !== 2 || !/^[a-zA-Z0-9-]{1,100}$/.test(args[0]) || !/^[1-9]\d*$/.test(args[1])) throw new Error('FORMAT_IDENTITY_TOLK_KEY_B24_USER');
        assignMeetingIdentity(engine, args[0], args[1], actorId);
        message = `Соответствие аккаунтов подтверждено для сотрудника Б24 ${args[1]}. Итоги доступны ему только по встречам, в которых он участвовал.`;
      } else if (command === '/pm') {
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
      } else {message = 'OSMI: «Календарь» — встречи и занятость, /pending — мои подтверждения. Подтвердить или отклонить можно в карточке. Назначение PM доступно только Михаилу.';keyboard=[{TEXT:'Календарь',COMMAND:'calendar',COMMAND_PARAMS:''}];}
    } catch (error) {
      engine.audit('bot.command_rejected', key, { actorId, code: error.message });
      message = error.scheduling ? schedulingError(error) : `Команда не выполнена: ${error.message}`;
    }
    engine.enqueue(`bot-answer:${key}`, { kind: 'notify', recipientId: actorId, message, ...(keyboard?{keyboard}:{}) });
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
