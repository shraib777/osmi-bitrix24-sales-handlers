import { digest } from './engine.mjs';
import { availabilityRange, freeWindows, renderAvailability } from './availability.mjs';

const MINUTE=60000, DAY=86400000;
const email=v=>String(v||'').trim().toLowerCase();
const validEmail=v=>/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9.-]+\.[a-z]{2,}$/i.test(v)&&v.length<=254;
const safe=v=>String(v??'').replace(/[\[\]]/g,c=>c==='['?'(' : ')');
const stamp=at=>new Intl.DateTimeFormat('ru-RU',{timeZone:'Europe/Moscow',day:'2-digit',month:'2-digit',year:'numeric',hour:'2-digit',minute:'2-digit'}).format(new Date(at));
const millis=engine=>Date.parse(engine.now());
const button=(TEXT,COMMAND,COMMAND_PARAMS='')=>({TEXT,COMMAND,COMMAND_PARAMS});
export const CALENDAR_COMMANDS=['calendar','calpeople','calview','caljoint','meet','calconfirm','calcancel','mymeetings','calremove','caldelete','calmanage','calmove','calapply'];
const menu=()=>({message:'Календарь и встречи. Можно посмотреть занятость коллег, найти общее время или назначить встречу с приглашением в Google и ссылкой Толка.\nЧужие календари показываю только как занято / свободно.',keyboard:[button('Назначить встречу','meet'),button('Общие окна','caljoint'),button('Занятость','calview'),button('Мои встречи','mymeetings'),button('Сотрудники','calpeople')]});
export function schedulingAccount(engine,actorId){
  // The legacy connection belongs to the owner. Never lend its permissions to another bot user.
  const accounts=engine.store.list('googleAccount').filter(a=>a.calendarEnabled!==false&&(a.actorId?String(a.actorId)===String(actorId):String(actorId)===engine.ownerId));
  if(accounts.length!==1)throw Error('CALENDAR_ACCOUNT_MAPPING_REQUIRED');return accounts[0].id;
}
function staff(engine){
  const d=engine.store.get('staffDirectory','current');
  if(!d||!Number.isFinite(Date.parse(d.checkedAt))||millis(engine)-Date.parse(d.checkedAt)>3600000)throw Error('STAFF_DIRECTORY_STALE');
  return d.users.filter(u=>u.active&&u.type==='employee'&&validEmail(u.email));
}
export function resolveParticipants(engine,actorId,text){
  const account=schedulingAccount(engine,actorId),users=staff(engine),own=users.find(u=>u.id===String(actorId));
  if(!own)throw Error('CALENDAR_EMPLOYEE_IDENTITY_REQUIRED');
  const people=[{userId:own.id,name:own.name,email:account,calendarId:'primary',organizer:true}];
  if(/^(только я|я|сам|без участников)$/iu.test(text.trim()))return people;
  const entries=text.split(/[,;\n]+/).map(x=>x.trim()).filter(Boolean);
  if(!entries.length||entries.length>20)throw Error('PARTICIPANTS_REQUIRED');
  for(const entry of entries){
    const normalized=email(entry).replaceAll('ё','е'),matches=users.filter(u=>u.id===entry||email(u.email)===normalized||u.name.toLowerCase().replaceAll('ё','е')===normalized||u.name.toLowerCase().replaceAll('ё','е').split(/\s+/).includes(normalized));
    if(matches.length>1)throw Error('PARTICIPANT_AMBIGUOUS');
    const u=matches[0];
    if(!u&&!validEmail(entry))throw Error('PARTICIPANT_NOT_FOUND');
    if(u?.id===String(actorId)||email(entry)===account)continue;
    const address=u?email(u.email):email(entry);
    // An external address is explicit, never inferred, and its availability is not claimed.
    if(!people.some(p=>p.email===address))people.push(u?{userId:u.id,name:u.name,email:address,calendarId:address}:{name:address,email:address,external:true});
  }
  return people;
}
function checkedBusy(response,ids,timeMin,timeMax){
  if(!Number.isFinite(Date.parse(response?.timeMin))||!Number.isFinite(Date.parse(response?.timeMax))||Date.parse(response.timeMin)>Date.parse(timeMin)||Date.parse(response.timeMax)<Date.parse(timeMax))throw Error('CALENDAR_RANGE_UNCONFIRMED');
  const unavailable=ids.filter(id=>!Array.isArray(response.calendars?.[id]?.busy)||response.calendars[id].errors?.length);
  if(unavailable.length)throw Object.assign(Error('CALENDARS_UNAVAILABLE'),{calendarIds:unavailable});
  const result=Object.fromEntries(ids.map(id=>[id,response.calendars[id].busy]));
  for(const intervals of Object.values(result))for(const b of intervals)if(![b.start,b.end].every(v=>typeof v==='string'&&/(?:Z|[+-]\d\d:\d\d)$/.test(v)&&Number.isFinite(Date.parse(v)))||Date.parse(b.end)<=Date.parse(b.start))throw Error('CALENDAR_BUSY_INTERVAL_UNCONFIRMED');
  return result;
}
export async function collectJointAvailability(api,account,people,calendar,{now=Date.now()}={}){
  const range=availabilityRange(calendar,now),ids=[...new Set(people.filter(p=>p.calendarId).map(p=>p.calendarId))];
  const data=checkedBusy(await api.freebusy(account,range.timeMin,range.timeMax,ids),ids,range.timeMin,range.timeMax);
  return {...freeWindows(Object.values(data).flat(),calendar,{now}),checkedAt:new Date(now).toISOString()};
}
const participantsText=people=>people.map(p=>`${safe(p.name)} <${safe(p.email)}>${p.organizer?' — организатор':''}`).join('\n');
const guestWarning=people=>people.some(p=>p.external)?'\nВнешние участники: адреса указаны явно; их занятость не проверена. Время нужно согласовать с ними.':'';
function ownDraft(engine,actorId,id){
  if(!/^[a-f0-9]{64}$/.test(id||''))throw Error('BOOKING_NOT_FOUND');
  const draft=engine.store.get('bookingDraft',id);
  if(!draft||draft.actorId!==actorId)throw Error('BOOKING_NOT_FOUND');return draft;
}
function confirmText(d){return `Создать встречу?\n${safe(d.title)}\n${stamp(d.start)}–${new Intl.DateTimeFormat('ru-RU',{timeZone:'Europe/Moscow',hour:'2-digit',minute:'2-digit'}).format(new Date(d.end))} МСК, 60 минут.\n${participantsText(d.people)}\nБудет создана отдельная комната Толка. Приглашения получат все перечисленные участники, кроме организатора.${guestWarning(d.people)}\nПеред созданием ещё раз проверю занятость. Подтверждение действует 30 минут.`;}
function putSession(engine,actorId,value){engine.store.put('calendarSession',actorId,{...value,expiresAt:millis(engine)+3600000});}
const errors={
 CALENDAR_ACCOUNT_MAPPING_REQUIRED:'Для тебя ещё не подключён личный Google-календарь. Чужое подключение бот не использует.',
 STAFF_DIRECTORY_STALE:'Справочник сотрудников обновляется. Повтори запрос через минуту.',
 PARTICIPANT_NOT_FOUND:'Не нашёл сотрудника. Напиши фамилию, полный email или номер из списка «Сотрудники». Нескольких участников раздели запятыми.',
 PARTICIPANT_AMBIGUOUS:'Нашёл нескольких сотрудников. Укажи полный email или номер из списка «Сотрудники».',
 PARTICIPANTS_REQUIRED:'Перечисли до 20 участников через запятую или напиши «только я».',
 BOOKING_NOT_FOUND:'Эта карточка встречи недоступна.',
 BOOKING_EXPIRED:'Подтверждение устарело. Начни запись заново кнопкой «Назначить встречу».',
 BOOKING_STALE:'Эта карточка уже заменена. Используй последнюю карточку встречи.',
 BOOKING_TIME_REQUIRED:'Напиши дату и время: 10.12.2026 14:00, время московское.',
 BOOKING_TIME_OUTSIDE_WINDOWS:'Этот час не входит в предложенные свободные окна. Выбери время внутри окна целиком, на 60 минут.',
 BOOKING_DISABLED:'Создание встреч в этом режиме не включено.',
 BOOKING_TITLE_REQUIRED:'Напиши название встречи, от 1 до 128 символов.',
 BOOKING_MOVE_CHANGED:'Встреча уже изменилась. Выбери её заново в разделе «Мои встречи».',
 BOOKING_MOVE_UNAVAILABLE:'Сейчас эту встречу нельзя перенести. Проверь её состояние в разделе «Мои встречи».'
};
export function schedulingError(error){return errors[error.message]||'Не удалось выполнить запрос календаря. Попробуй ещё раз; если ошибка повторится, потребуется проверить подключение.';}
function handleSchedulingInput(engine,{actorId,key,command,args,raw,live}){
  const aliases={'календарь':'/calendar','назначить встречу':'/meet','назначь встречу':'/meet','мои встречи':'/mymeetings','общее время':'/caljoint','занятость':'/calview'};
  command=aliases[raw.trim().toLowerCase()]||command;
  const view=/^(?:покажи\s+)?(?:календарь|занятость)\s+(.+)$/iu.exec(raw.trim());
  const joint=/^(?:найди\s+)?(?:общее время|общие окна)\s+(.+)$/iu.exec(raw.trim());
  if(view){command='/calview';args=[view[1]];}else if(joint){command='/caljoint';args=[joint[1]];}
  const known=CALENDAR_COMMANDS.includes(command.replace(/^\//,''));
  let session=engine.store.get('calendarSession',actorId);
  if(!known&&(command.startsWith('/')||!session||session.expiresAt<millis(engine)||!['title','people','view_people','joint_people','start','move_start'].includes(session.stage)))return null;
  schedulingAccount(engine,actorId);
  if(command==='/calendar'){
    for(const job of engine.store.list('calendarJob').filter(j=>j.actorId===actorId&&j.state==='completed'&&(j.cancelIntentId||j.movePreviewId||j.moveRequestId)))engine.store.put('calendarJob',job.id,{...job,cancelIntentId:null,movePreviewId:null,moveRequestId:null});
    putSession(engine,actorId,{stage:'idle'});
    return menu();
  }
  if(command==='/calpeople')return {message:'Участники: напиши фамилию или email; однофамильцев выбирай по номеру.\n'+staff(engine).map(u=>`${u.id}: ${safe(u.name)} — ${safe(u.email)}`).join('\n')};
  if(command==='/calmanage'||command==='/calmove'){
    const d=ownDraft(engine,actorId,args[0]),job=engine.store.get('calendarJob',d.id);
    if(!job||job.state!=='completed'||Date.parse(d.start)<=millis(engine))throw Error('BOOKING_MOVE_UNAVAILABLE');
    if(command==='/calmanage')return {message:`Встреча «${safe(d.title)}»\n${stamp(d.start)} МСК, 60 минут.\n${participantsText(d.people)}\nТолк: ${job.roomUrl}\nВыбери действие.`,keyboard:[button('Перенести','calmove',d.id),button('Отменить встречу','calremove',d.id),button('Оставить как есть','calendar')]};
    engine.store.put('calendarJob',d.id,{...job,cancelIntentId:null,movePreviewId:null,moveRequestId:key});
    engine.store.put('calendarJob',key,{id:key,kind:'move_options',bookingId:d.id,actorId,account:job.account,state:'pending'});
    putSession(engine,actorId,{stage:'waiting',requestId:key});return {message:'Проверяю встречу и ищу все общие свободные окна для переноса. Текущее время пока остаётся забронированным.'};
  }
  if(command==='/calapply'){
    if(!live)throw Error('BOOKING_DISABLED');
    const intent=engine.store.get('calendarMoveIntent',args[0]);
    if(!intent||intent.actorId!==actorId)throw Error('BOOKING_NOT_FOUND');
    const d=ownDraft(engine,actorId,intent.bookingId),job=engine.store.get('calendarJob',d.id);
    if(intent.state==='applied')return {message:'Этот перенос уже выполнен. Повторно уведомления не отправляю.'};
    if(job?.moveIntentId===intent.id&&['move_pending','moving','move_unknown','move_needs_review'].includes(job.state))return {message:'Подтверждение уже принято. Результат переноса придёт отдельно.'};
    if(intent.expiresAt<millis(engine))throw Error('BOOKING_EXPIRED');
    if(intent.state!=='awaiting_confirmation'||job?.state!=='completed'||job.movePreviewId!==intent.id||session?.moveIntentId!==intent.id)throw Error('BOOKING_STALE');
    if(digest(d)!==intent.beforeDigest)throw Error('BOOKING_MOVE_CHANGED');
    engine.store.put('calendarMoveIntent',intent.id,{...intent,state:'confirmed'});
    engine.store.put('calendarJob',d.id,{...job,state:'move_pending',moveIntentId:intent.id,cancelIntentId:null,movePreviewId:null,retryAt:null,moveReconcileAttempts:0});
    putSession(engine,actorId,{stage:'moving',moveIntentId:intent.id});engine.audit('calendar.move_confirmed',intent.id,{actorId,bookingId:d.id});
    return {message:'Перенос подтверждён. Ещё раз проверяю занятость и обновляю существующую встречу. Результат пришлю сюда.'};
  }
  if(command==='/calremove'||command==='/caldelete'){
    const intent=command==='/caldelete'?engine.store.get('calendarCancelIntent',args[0]):null;
    if(command==='/caldelete'&&(!intent||intent.actorId!==actorId))throw Error('BOOKING_NOT_FOUND');
    const d=ownDraft(engine,actorId,intent?.draftId||args[0]),job=engine.store.get('calendarJob',d.id);
    if(job?.state==='cancelled')return {message:'Эта встреча уже отменена.'};
    if(!job||job.state!=='completed'||Date.parse(d.start)<=millis(engine))throw Error('BOOKING_NOT_FOUND');
    if(command==='/calremove'){
      const intentId=digest({key,actorId,booking:d.id,operation:'cancel'});
      engine.store.put('calendarCancelIntent',intentId,{id:intentId,actorId,draftId:d.id,expiresAt:millis(engine)+30*MINUTE});
      engine.store.put('calendarJob',d.id,{...job,cancelIntentId:intentId,movePreviewId:null,moveRequestId:null});
      return {message:`Отменить созданную ботом встречу «${safe(d.title)}»?\n${stamp(d.start)} МСК, 60 минут.\n${participantsText(d.people)}\nGoogle получит запрос отменить событие и уведомить приглашённых. Другие встречи и сама комната Толка останутся.`,keyboard:[button('Да, отменить встречу','caldelete',intentId),button('Оставить встречу','calendar')]};
    }
    if(!live)throw Error('BOOKING_DISABLED');
    if(intent.expiresAt<millis(engine))throw Error('BOOKING_EXPIRED');
    if(job.cancelIntentId!==intent.id)throw Error('BOOKING_STALE');
    engine.store.put('calendarJob',d.id,{...job,state:'cancel_pending',cancelApprovedAt:engine.now(),retryAt:null});
    engine.audit('calendar.cancel_confirmed',d.id,{actorId});return {message:'Отмена подтверждена. Проверяю запись и отменяю встречу. Результат пришлю сюда.'};
  }
  if(command==='/calcancel'){
    const d=ownDraft(engine,actorId,args[0]);
    if(engine.store.get('calendarJob',d.id))return {message:'Подтверждение уже передано на выполнение. Дождись результата; эта кнопка отменяет только черновик.'};
    engine.store.put('bookingDraft',d.id,{...d,state:'cancelled'});putSession(engine,actorId,{stage:'idle'});return {message:'Черновик встречи отменён. Приглашения не отправлялись.'};
  }
  if(command==='/calconfirm'){
    if(!live)throw Error('BOOKING_DISABLED');const d=ownDraft(engine,actorId,args[0]);
    const job=engine.store.get('calendarJob',d.id);
    if(job)return {message:job.state==='completed'?'Эта встреча уже создана. Повторных приглашений не отправляю.':'Подтверждение уже принято. Результат придёт отдельным сообщением.'};
    if(d.expiresAt<millis(engine))throw Error('BOOKING_EXPIRED');
    if(d.state!=='awaiting_confirmation'||session?.draftId!==d.id||session.stage!=='confirm')throw Error('BOOKING_STALE');
    engine.store.put('calendarJob',d.id,{id:d.id,kind:'book',actorId,account:d.account,draftId:d.id,state:'pending',createdAt:engine.now()});
    engine.store.put('bookingDraft',d.id,{...d,state:'confirmed'});putSession(engine,actorId,{stage:'booking',draftId:d.id});
    engine.audit('calendar.confirmed',d.id,{actorId});return {message:'Подтверждение принято. Проверяю занятость и создаю встречу. Результат пришлю сюда.'};
  }
  if(command==='/mymeetings'){
    engine.store.put('calendarJob',key,{id:key,kind:'agenda',actorId,account:schedulingAccount(engine,actorId),state:'pending'});return {message:'Проверяю твои встречи на ближайшие 7 дней.'};
  }
  if(command==='/meet'){
    putSession(engine,actorId,{stage:'title'});return {message:'Как назовём встречу? Напиши её тему.\nПо умолчанию: 60 минут, будни 10:00–18:00 МСК, начиная минимум через день.'};
  }
  if(command==='/calview'||command==='/caljoint'){
    session={stage:command==='/calview'?'view_people':'joint_people'};putSession(engine,actorId,session);
    if(!args.length)return {message:'Чьи календари проверить? Напиши фамилии или email через запятую, либо «только я». Для списка — кнопка «Сотрудники».',keyboard:[button('Сотрудники','calpeople')]};
    raw=args.join(' ');
  }
  if(session?.stage==='title'){
    const title=raw.trim();if(!title||title.length>128)throw Error('BOOKING_TITLE_REQUIRED');putSession(engine,actorId,{stage:'people',title});
    return {message:'Кого пригласить? Напиши фамилии сотрудников или email через запятую. Клиента добавь полным email. Для личной встречи — «только я».\nТвой календарь учитываю всегда.',keyboard:[button('Сотрудники','calpeople')]};
  }
  if(['people','view_people','joint_people'].includes(session?.stage)){
    let people=resolveParticipants(engine,actorId,raw);
    const kind=session.stage==='people'?'draft':session.stage==='view_people'?'busy':'joint';
    if(kind==='busy'&&!/^(только я|я|сам)$/iu.test(raw.trim()))people=people.filter(p=>!p.organizer);
    if(!people.length||kind==='busy'&&people.some(p=>p.external))throw Error('PARTICIPANT_NOT_FOUND');
    const job={id:key,kind,actorId,account:schedulingAccount(engine,actorId),people,title:session.title,state:'pending'};
    engine.store.put('calendarJob',key,job);putSession(engine,actorId,{stage:'waiting',requestId:key});
    return {message:kind==='busy'?'Проверяю занятость выбранных сотрудников на ближайшие 7 дней.':'Ищу все общие свободные окна на неделю, начиная минимум через день.'};
  }
  if(['start','move_start'].includes(session?.stage)){
    const match=/^(\d{2})\.(\d{2})\.(\d{4})\s+(\d{2}):(\d{2})$/.exec(raw.trim());if(!match)throw Error('BOOKING_TIME_REQUIRED');
    const start=Date.parse(`${match[3]}-${match[2]}-${match[1]}T${match[4]}:${match[5]}:00+03:00`),end=start+60*MINUTE;
    if(!Number.isFinite(start)||stamp(start).replace(',','')!==`${match[1]}.${match[2]}.${match[3]} ${match[4]}:${match[5]}`)throw Error('BOOKING_TIME_REQUIRED');
    if(!session.result.windows.some(w=>start>=Date.parse(w.start)&&end<=Date.parse(w.end)))throw Error('BOOKING_TIME_OUTSIDE_WINDOWS');
    if(session.stage==='move_start'){
      const d=ownDraft(engine,actorId,session.bookingId),job=engine.store.get('calendarJob',d.id);
      if(job?.state!=='completed'||job.moveRequestId!==session.requestId||digest(d)!==session.beforeDigest)throw Error('BOOKING_MOVE_CHANGED');
      const id=digest({key,actorId,booking:d.id,before:session.beforeDigest,start,end}),intent={id,bookingId:d.id,actorId,account:job.account,before:d,beforeDigest:session.beforeDigest,start:new Date(start).toISOString(),end:new Date(end).toISOString(),expiresAt:millis(engine)+30*MINUTE,state:'awaiting_confirmation'};
      engine.store.put('calendarMoveIntent',id,intent);engine.store.put('calendarJob',d.id,{...job,movePreviewId:id,cancelIntentId:null});putSession(engine,actorId,{stage:'move_confirm',moveIntentId:id});
      return {message:`Перенести встречу «${safe(d.title)}»?\nБыло: ${stamp(d.start)} МСК.\nСтанет: ${stamp(intent.start)} МСК, 60 минут.\n${participantsText(d.people)}\nСписок участников и ссылка Толка сохраняются. Google получит запрос уведомить приглашённых об изменении.${guestWarning(d.people)}\nПодтверждение действует 30 минут.`,keyboard:[button('Перенести и уведомить','calapply',id),button('Оставить прежнее время','calendar')]};
    }
    const id=digest({key,actorId,account:session.account,title:session.title,people:session.people,start,end}),draft={id,actorId,account:session.account,title:session.title,people:session.people,start:new Date(start).toISOString(),end:new Date(end).toISOString(),expiresAt:millis(engine)+30*MINUTE,state:'awaiting_confirmation'};
    engine.store.put('bookingDraft',id,draft);putSession(engine,actorId,{stage:'confirm',draftId:id});return {message:confirmText(draft),keyboard:[button('Создать и пригласить','calconfirm',id),button('Отменить черновик','calcancel',id)]};
  }
  return null;
}
export function handleScheduling(engine,input){
  try{return handleSchedulingInput(engine,input);}catch(error){error.scheduling=true;throw error;}
}
function notify(engine,job,suffix,message,keyboard){engine.enqueue(`calendar:${job.id}:${suffix}`,{kind:'notify',recipientId:job.actorId,message,...(keyboard?{keyboard}:{})});}
function unavailableText(error,people){
  const names=(error.calendarIds||[]).map(id=>safe(people.find(p=>p.calendarId===id)?.name||id));
  return names.length?`Не удалось получить занятость: ${names.join(', ')}. Нужно проверить календарный адрес или предоставить доступ «занято / свободно» организатору. Эти календари не считаю свободными. Встреча не создана.`:'Не удалось подтвердить занятость календарей. Встреча не создана. Повтори запрос позже.';
}
function validatePeople(engine,job){
  if(schedulingAccount(engine,job.actorId)!==job.account)throw Error('CALENDAR_ACCOUNT_CHANGED');
  const users=staff(engine);
  for(const p of job.people||[]){if(p.userId&&!users.some(u=>u.id===p.userId&&(p.organizer||email(u.email)===p.email)))throw Error('CALENDAR_EMPLOYEE_CHANGED');}
}
function roomMatches(room,d,roomName){return room?.roomName===roomName&&room.description===`OSMI calendar booking: ${d.id}`&&room.title===d.title;}
function eventMatches(event,d,roomUrl){
  const actual=(event?.attendees||[]).filter(a=>!a.organizer).map(a=>email(a.email)).sort(),expected=d.people.filter(p=>!p.organizer).map(p=>p.email).sort();
  return event?.id===d.id&&event.status!=='cancelled'&&!event.recurrence?.length&&!event.recurringEventId&&event.extendedProperties?.private?.osmiBookingId===d.id&&event.summary===d.title&&event.location===roomUrl&&Date.parse(event.start?.dateTime)===Date.parse(d.start)&&Date.parse(event.end?.dateTime)===Date.parse(d.end)&&JSON.stringify(actual)===JSON.stringify(expected);
}
function completed(engine,job,d,event){
  engine.store.transaction(()=>{engine.store.put('calendarJob',job.id,{...job,state:'completed',completedAt:engine.now(),eventId:event.id,eventUrl:event.htmlLink});engine.audit('calendar.created',job.id,{actorId:job.actorId,eventId:event.id});notify(engine,job,'completed',`Создана встреча «${safe(d.title)}».\n${stamp(d.start)} МСК, 60 минут.\n${participantsText(d.people)}\nТолк: ${job.roomUrl}\n${event.htmlLink?`Календарь: ${event.htmlLink}\n`:''}${d.people.length>1?'Приглашения переданы Google для отправки участникам.':'Личная запись, без рассылки приглашений.'}`,[button('Управлять встречей','calmanage',d.id)]);});
}
async function reconcileBooking(engine,api,job,d){
  if(job.retryAt&&Date.parse(job.retryAt)>millis(engine))return;
  let event;
  try{event=await api.calendarEvent(job.account,d.id);}catch{event=undefined;}
  if(eventMatches(event,d,job.roomUrl)){completed(engine,job,d,event);return;}
  const attempts=(job.reconcileAttempts||0)+1;
  engine.store.put('calendarJob',job.id,{...job,state:attempts>=6?'needs_review':'unknown',reconcileAttempts:attempts,retryAt:new Date(millis(engine)+180000).toISOString()});
  notify(engine,job,'unknown','Google не подтвердил результат создания встречи. Проверяю запись по её уникальному номеру. Повторно приглашения не отправляю; до выяснения не создавай ту же встречу ещё раз.');
  if(attempts>=6)notify(engine,job,'review','Результат записи встречи остаётся неподтверждённым. Нужна проверка календаря; автоматическую повторную рассылку остановил.');
}
async function book(engine,api,tolk,job){
  const d=engine.store.get('bookingDraft',job.draftId);if(!d||d.actorId!==job.actorId)throw Error('BOOKING_NOT_FOUND');
  if(['creating','unknown'].includes(job.state))return reconcileBooking(engine,api,job,d);
  validatePeople(engine,{...job,people:d.people});
  if(d.expiresAt<millis(engine)||Date.parse(d.start)<=millis(engine))throw Error('BOOKING_EXPIRED');
  if(!tolk)throw Error('TOLK_NOT_CONNECTED');
  const ids=d.people.filter(p=>p.calendarId).map(p=>p.calendarId);
  const check=async()=>{
    const busy=checkedBusy(await api.freebusy(job.account,d.start,d.end,ids),ids,d.start,d.end);
    if(Object.values(busy).flat().some(b=>Date.parse(b.start)<Date.parse(d.end)&&Date.parse(b.end)>Date.parse(d.start)))throw Error('BOOKING_CONFLICT');
  };
  await check();
  const roomName='osmi'+digest({installation:engine.store.get('installation','identity')?.id,booking:d.id}),roomUrl=`${tolk.base}/${roomName}`;
  let room=await tolk.room(roomName);
  if(!roomMatches(room,d,roomName)){
    if(room?.roomName!==roomName||room.title||room.description||room.usersOnline?.length||room.onlineUsers?.length)throw Error('TOLK_ROOM_COLLISION');
    engine.store.put('calendarJob',job.id,{...job,state:'preparing_room',roomName,roomUrl});
    // A restart in preparing_room may only read this exact room, never overwrite a configured room.
    try{await tolk.createBookingRoom(roomName,{title:d.title,description:`OSMI calendar booking: ${d.id}`,enableLobby:true,anonymousAccessExpirationDate:new Date(Date.parse(d.end)+60*MINUTE).toISOString()});}
    catch(error){if(error.knownFailure)throw error;}
    room=await tolk.room(roomName);
    if(!roomMatches(room,d,roomName))throw Error('TOLK_ROOM_UNCONFIRMED');
  }
  await check(); // Room creation may take time. Recheck all staff calendars immediately before insert.
  job={...job,state:'creating',roomName,roomUrl,attemptedAt:engine.now()};engine.store.put('calendarJob',job.id,job);
  const event={id:d.id,summary:d.title,start:{dateTime:d.start,timeZone:'Europe/Moscow'},end:{dateTime:d.end,timeZone:'Europe/Moscow'},location:roomUrl,description:`Видеовстреча в Контур.Толке: ${roomUrl}`,attendees:d.people.filter(p=>!p.organizer).map(p=>({email:p.email})),guestsCanModify:false,extendedProperties:{private:{osmiBookingId:d.id,osmiActorId:d.actorId}}};
  try{await api.createCalendarEvent(job.account,event);}catch(error){if(error.knownFailure)throw error;return reconcileBooking(engine,api,job,d);}
  return reconcileBooking(engine,api,job,d);
}
async function cancelBooking(engine,api,job){
  if(schedulingAccount(engine,job.actorId)!==job.account)throw Error('CALENDAR_ACCOUNT_CHANGED');
  const d=engine.store.get('bookingDraft',job.draftId);if(!d||d.actorId!==job.actorId)throw Error('BOOKING_NOT_FOUND');
  const complete=()=>engine.store.transaction(()=>{
    engine.store.put('calendarJob',job.id,{...job,state:'cancelled',cancelledAt:engine.now()});
    engine.audit('calendar.cancelled',job.id,{actorId:job.actorId,eventId:d.id});
    notify(engine,job,'cancelled',`Отменена встреча «${safe(d.title)}», ${stamp(d.start)} МСК. ${d.people.length>1?'Запрос уведомить приглашённых передан Google.':'Рассылки не было.'}`);
  });
  const reconcile=async()=>{
    let e;try{e=await api.calendarEvent(job.account,d.id);}catch{e=undefined;}
    if(e===null||e?.id===d.id&&e.status==='cancelled')return complete();
    const attempts=(job.cancelReconcileAttempts||0)+1;
    engine.store.put('calendarJob',job.id,{...job,state:attempts>=6?'cancel_needs_review':'cancel_unknown',cancelReconcileAttempts:attempts,retryAt:new Date(millis(engine)+180000).toISOString()});
    notify(engine,job,'cancel_unknown','Google пока не подтвердил отмену встречи. Проверяю запись; повторный запрос отмены автоматически не отправляю.');
    if(attempts>=6)notify(engine,job,'cancel_review','Отмена встречи осталась неподтверждённой. Нужно проверить событие в календаре.');
  };
  if(job.state!=='cancel_pending')return reconcile();
  const current=await api.calendarEvent(job.account,d.id);
  if(current===null||current?.status==='cancelled')return complete();
  if(!eventMatches(current,d,job.roomUrl)){
    engine.store.put('calendarJob',job.id,{...job,state:'completed',cancelIntentId:null});
    notify(engine,job,'cancel_changed','Встречу изменили в Google после создания ботом. Автоматическую отмену остановил, чтобы не удалить изменённую запись. Отмени её в Google-календаре.');return;
  }
  job={...job,state:'deleting',cancelAttemptedAt:engine.now()};engine.store.put('calendarJob',job.id,job);
  try{await api.removeCalendarEvent(job.account,d.id,current.etag);}catch(error){
    if(error.knownFailure){engine.store.put('calendarJob',job.id,{...job,state:'completed',cancelIntentId:null});notify(engine,job,'cancel_rejected','Google отклонил отмену. Встреча остаётся в календаре.');return;}
  }
  await reconcile();
}
function moveVerified(event,job,intent){
  return eventMatches(event,{...intent.before,start:intent.start,end:intent.end},job.roomUrl)&&event.extendedProperties?.private?.osmiMoveIntentId===intent.id;
}
function finishMove(engine,job,intent,event){
  engine.store.transaction(()=>{
    const d=engine.store.get('bookingDraft',job.draftId);if(digest(d)!==intent.beforeDigest)throw Error('BOOKING_MOVE_CHANGED');
    engine.store.put('bookingDraft',d.id,{...d,start:intent.start,end:intent.end,revision:(d.revision||0)+1,lastMoveIntentId:intent.id});
    engine.store.put('calendarMoveIntent',intent.id,{...intent,state:'applied',appliedAt:engine.now()});
    engine.store.put('calendarJob',job.id,{...job,state:'completed',lastMoveIntentId:intent.id,moveIntentId:null,moveRequestId:null,movePreviewId:null,cancelIntentId:null,retryAt:null,eventUrl:event.htmlLink||job.eventUrl});
    engine.audit('calendar.moved',intent.id,{actorId:job.actorId,eventId:d.id,before:{start:d.start,end:d.end},after:{start:intent.start,end:intent.end}});
    notify(engine,job,`moved:${intent.id}`,`Перенесена встреча «${safe(d.title)}».\nБыло: ${stamp(d.start)} МСК.\nСтало: ${stamp(intent.start)} МСК, 60 минут.\nУчастники и ссылка Толка сохранены: ${job.roomUrl}\n${d.people.length>1?'Уведомление об изменении передано Google для отправки участникам.':'Личная запись, без рассылки.'}`,[button('Управлять встречей','calmanage',d.id)]);
  });
}
async function reconcileMove(engine,api,job,intent){
  let event;try{event=await api.calendarEvent(job.account,intent.bookingId);}catch{event=undefined;}
  if(moveVerified(event,job,intent)){
    if(digest(engine.store.get('bookingDraft',job.draftId))!==intent.beforeDigest){
      engine.store.put('calendarJob',job.id,{...job,state:'move_needs_review'});
      notify(engine,job,`move_local_conflict:${intent.id}`,'Google подтвердил перенос, но локальная карточка изменилась параллельно. Нужна сверка; повторно изменение не отправляю.');return;
    }
    finishMove(engine,job,intent,event);return;
  }
  const attempts=(job.moveReconcileAttempts||0)+1;
  engine.store.put('calendarJob',job.id,{...job,state:attempts>=6?'move_needs_review':'move_unknown',moveReconcileAttempts:attempts,retryAt:new Date(millis(engine)+180000).toISOString()});
  notify(engine,job,`move_unknown:${intent.id}`,'Google пока не подтвердил перенос. Проверяю ту же запись; повторно изменение и уведомления не отправляю. Не создавай заменяющую встречу до выяснения результата.');
  if(attempts>=6)notify(engine,job,`move_review:${intent.id}`,'Перенос остался неподтверждённым. Нужно проверить время события в Google-календаре.');
}
async function moveBooking(engine,api,tolk,job){
  if(schedulingAccount(engine,job.actorId)!==job.account)throw Error('CALENDAR_ACCOUNT_CHANGED');
  const intent=engine.store.get('calendarMoveIntent',job.moveIntentId);
  if(!intent||intent.actorId!==job.actorId||intent.bookingId!==job.draftId||intent.state!=='confirmed')throw Error('BOOKING_NOT_FOUND');
  if(['moving','move_unknown'].includes(job.state))return reconcileMove(engine,api,job,intent);
  const d=engine.store.get('bookingDraft',job.draftId);
  if(digest(d)!==intent.beforeDigest)throw Error('BOOKING_MOVE_CHANGED');
  if(intent.expiresAt<millis(engine)||Date.parse(d.start)<=millis(engine)||Date.parse(intent.start)<=millis(engine))throw Error('BOOKING_EXPIRED');
  validatePeople(engine,{...job,people:d.people});
  let current=await api.calendarEvent(job.account,d.id);if(!eventMatches(current,d,job.roomUrl))throw Error('BOOKING_MOVE_CHANGED');
  const ids=d.people.filter(p=>p.calendarId).map(p=>p.calendarId);
  const check=async()=>{
    const busy=checkedBusy(await api.freebusy(job.account,intent.start,intent.end,ids),ids,intent.start,intent.end);
    if(Object.values(busy).flat().some(b=>Date.parse(b.start)<Date.parse(intent.end)&&Date.parse(b.end)>Date.parse(intent.start)))throw Error('BOOKING_CONFLICT');
  };
  await check();
  if(!tolk)throw Error('TOLK_NOT_CONNECTED');
  let room=await tolk.room(job.roomName);if(!roomMatches(room,d,job.roomName))throw Error('TOLK_ROOM_UNCONFIRMED');
  const expiration=Date.parse(intent.end)+60*MINUTE;
  if(!(Date.parse(room.anonymousAccessExpirationDate)>=expiration)){
    // Change only the access expiry. Preserve all other existing room settings and the URL.
    try{await tolk.extendBookingRoom(job.roomName,new Date(expiration).toISOString());}catch(error){if(error.knownFailure)throw error;}
    room=await tolk.room(job.roomName);
    if(!roomMatches(room,d,job.roomName)||!(Date.parse(room.anonymousAccessExpirationDate)>=expiration))throw Error('TOLK_ROOM_UNCONFIRMED');
  }
  await check();current=await api.calendarEvent(job.account,d.id);
  if(!eventMatches(current,d,job.roomUrl))throw Error('BOOKING_MOVE_CHANGED');
  const patch={start:{dateTime:intent.start,timeZone:'Europe/Moscow'},end:{dateTime:intent.end,timeZone:'Europe/Moscow'},extendedProperties:{private:{...current.extendedProperties.private,osmiMoveIntentId:intent.id}}};
  job={...job,state:'moving',moveAttemptedAt:engine.now()};engine.store.put('calendarJob',job.id,job);
  try{await api.moveCalendarEvent(job.account,d.id,patch,current.etag);}catch(error){if(error.knownFailure)throw error;return reconcileMove(engine,api,job,intent);}
  return reconcileMove(engine,api,job,intent);
}
async function moveOptions(engine,api,job){
  const d=ownDraft(engine,job.actorId,job.bookingId),root=engine.store.get('calendarJob',d.id),session=engine.store.get('calendarSession',job.actorId);
  if(root?.state!=='completed'||root.moveRequestId!==job.id||session?.requestId!==job.id||session.expiresAt<millis(engine)){engine.store.put('calendarJob',job.id,{...job,state:'superseded'});return;}
  validatePeople(engine,{...job,people:d.people});
  if(!eventMatches(await api.calendarEvent(job.account,d.id),d,root.roomUrl))throw Error('BOOKING_MOVE_CHANGED');
  const result=await collectJointAvailability(api,job.account,d.people,engine.calendar,{now:millis(engine)});
  if(result.windows.length)putSession(engine,job.actorId,{stage:'move_start',bookingId:d.id,requestId:job.id,beforeDigest:digest(d),result});
  engine.store.put('calendarJob',job.id,{...job,state:'completed'});
  notify(engine,job,'options',`Перенос встречи «${safe(d.title)}». Сейчас: ${stamp(d.start)} МСК.\n${renderAvailability(result).replace('Встреча пока не создана.','Текущая встреча пока не изменена.')}\nТекущее время остаётся занятым при подборе новых окон.${guestWarning(d.people)}${result.windows.length?'\nНапиши новое начало: ДД.ММ.ГГГГ ЧЧ:ММ. Затем покажу старое и новое время для подтверждения.':''}`);
}
export async function processScheduling(engine,api,tolk,{limit=3}={}){
  const jobs=engine.store.list('calendarJob').filter(j=>['pending','preparing_room','creating','unknown','cancel_pending','deleting','cancel_unknown','move_pending','moving','move_unknown'].includes(j.state)&&(!j.retryAt||Date.parse(j.retryAt)<=millis(engine))).slice(0,limit);
  for(let job of jobs){
    try{
      if(['move_pending','moving','move_unknown'].includes(job.state)){await moveBooking(engine,api,tolk,job);continue;}
      if(job.kind==='move_options'){await moveOptions(engine,api,job);continue;}
      if(['cancel_pending','deleting','cancel_unknown'].includes(job.state)){await cancelBooking(engine,api,job);continue;}
      if(job.kind==='book'){await book(engine,api,tolk,job);continue;}
      if(schedulingAccount(engine,job.actorId)!==job.account)throw Error('CALENDAR_ACCOUNT_CHANGED');
      if(job.kind==='agenda'){
        const events=[];let page;do{const r=await api.events(job.account,'primary',engine.now(),new Date(millis(engine)+7*DAY).toISOString(),page);events.push(...(r.items||[]));page=r.nextPageToken;if(events.length>1000)throw Error('CALENDAR_AGENDA_TOO_LARGE');}while(page);
        const ours=engine.store.list('calendarJob').filter(j=>j.kind==='book'&&j.actorId===job.actorId&&j.state==='completed').map(j=>engine.store.get('bookingDraft',j.draftId)).filter(d=>d&&Date.parse(d.start)>millis(engine)).sort((a,b)=>a.start.localeCompare(b.start)).slice(0,10);
        notify(engine,job,'result','Твои встречи на ближайшие 7 дней, МСК:\n'+(events.filter(e=>e.status!=='cancelled').map(e=>`${e.start?.dateTime?stamp(e.start.dateTime):safe(e.start?.date)+' (весь день)'} — ${safe(e.summary||'Без названия')}`).join('\n')||'Записей нет.')+(ours.length?'\nВыбери встречу ниже, чтобы перенести или отменить её с отдельным подтверждением.':''),ours.map(d=>button(`${stamp(d.start)}: ${safe(d.title).slice(0,35)}`,'calmanage',d.id)));
      }else{
        validatePeople(engine,job);
        if(job.kind==='busy'){
          const day=new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Moscow'}).format(new Date(engine.now())),timeMin=`${day}T00:00:00+03:00`,timeMax=new Date(Date.parse(timeMin)+7*DAY).toISOString(),ids=job.people.map(p=>p.calendarId);
          const busy=checkedBusy(await api.freebusy(job.account,timeMin,timeMax,ids),ids,timeMin,timeMax);
          notify(engine,job,'result','Занятость на ближайшие 7 дней, МСК. Названия встреч не показываю.\n'+job.people.map(p=>`${safe(p.name)}:\n${busy[p.calendarId].map(b=>`${stamp(b.start)} — ${stamp(b.end)}`).join('\n')||'Занятых интервалов нет.'}`).join('\n\n'),[button('Общие окна','caljoint'),button('Назначить встречу','meet')]);
        }else{
          const result=await collectJointAvailability(api,job.account,job.people,engine.calendar,{now:millis(engine)});
          const session=engine.store.get('calendarSession',job.actorId);
          if(job.kind==='draft'&&(session?.requestId!==job.id||session.expiresAt<millis(engine))){engine.store.put('calendarJob',job.id,{...job,state:'superseded'});continue;}
          if(job.kind==='draft'&&result.windows.length)putSession(engine,job.actorId,{stage:'start',account:job.account,title:job.title,people:job.people,result});
          notify(engine,job,'result',`Участники:\n${participantsText(job.people)}\n${renderAvailability(result)}${guestWarning(job.people)}${job.kind==='draft'&&result.windows.length?'\nНапиши выбранное начало: ДД.ММ.ГГГГ ЧЧ:ММ. Затем покажу карточку для подтверждения.':''}`);
        }
      }
      engine.store.put('calendarJob',job.id,{...job,state:'completed'});
    }catch(error){
      if(['move_pending','moving','move_unknown'].includes(job.state)){
        const current=engine.store.get('calendarJob',job.id),intent=engine.store.get('calendarMoveIntent',current.moveIntentId);
        if(current.state==='moving'&&!error.knownFailure){await reconcileMove(engine,api,current,intent);continue;}
        if(current.state==='move_unknown'){
          engine.store.put('calendarJob',job.id,{...current,state:'move_needs_review'});notify(engine,job,`move_read_failed:${intent?.id}`,'Не удалось подтвердить состояние переноса. Нужно проверить Google-календарь; повторный перенос автоматически не выполняю.');continue;
        }
        engine.store.put('calendarJob',job.id,{...current,state:'completed',movePreviewId:null,moveRequestId:null,moveIntentId:null,retryAt:null});
        if(intent)engine.store.put('calendarMoveIntent',intent.id,{...intent,state:'held',code:/^[A-Z_]+$/.test(error.message)?error.message:'CALENDAR_MOVE_FAILED'});
        engine.audit('calendar.move_held',intent?.id||job.id,{actorId:job.actorId,code:error.code||error.message});
        const reason=error.message==='BOOKING_CONFLICT'?'В новом интервале появилась другая встреча.':error.message==='BOOKING_MOVE_CHANGED'||error.message==='CALENDAR_EVENT_CHANGED'?'Встречу изменили после выбора времени.':error.message.startsWith('TOLK_')?'Не удалось подтвердить доступ в комнату Толка на новую дату.':'Не удалось выполнить перенос.';
        notify(engine,job,`move_held:${intent?.id}`,`${reason} Время в Google этим запросом не изменено; уведомление о переносе не отправлял. Выбери встречу заново.`,[button('Мои встречи','mymeetings')]);continue;
      }
      if(['cancel_pending','deleting','cancel_unknown'].includes(job.state)){
        const current=engine.store.get('calendarJob',job.id);engine.store.put('calendarJob',job.id,{...current,state:'cancel_needs_review'});
        notify(engine,job,'cancel_read_failed','Не удалось подтвердить состояние встречи при отмене. Нужна проверка Google-календаря; повторный запрос отмены не отправляю.');continue;
      }
      // Do not turn an attempted calendar write into a safely retryable failure.
      const current=engine.store.get('calendarJob',job.id);
      if(current?.state==='creating'&&!error.knownFailure){await reconcileBooking(engine,api,current,engine.store.get('bookingDraft',current.draftId));continue;}
      const code=/^[A-Z_]+$/.test(error.message)?error.message:'CALENDAR_REQUEST_FAILED';
      engine.store.put('calendarJob',job.id,{...current,state:'held',code});engine.audit('calendar.held',job.id,{code,actorId:job.actorId});
      let message=error.message==='BOOKING_CONFLICT'?'В выбранное время появилась другая встреча. Приглашения не отправлял. Начни подбор заново, чтобы выбрать свободный час.':errors[error.message]||unavailableText(error,job.people||engine.store.get('bookingDraft',job.bookingId||job.draftId)?.people||[]);
      if(code.startsWith('TOLK_'))message='Не удалось подтвердить отдельную комнату Толка. Встречу в Google не создавал, приглашения не отправлял. Нужно проверить доступ к комнатам Толка.';
      if(job.kind==='move_options')notify(engine,job,'held',message.replace('Встреча не создана.','Исходная встреча не изменена.'),[button('Мои встречи','mymeetings')]);
      else notify(engine,job,'held',message,[button('Начать заново','meet'),button('Календарь','calendar')]);
    }
  }
}
