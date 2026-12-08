const DAY=86400000,MINUTE=60000;
const dayAt=value=>new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Moscow'}).format(new Date(value));
const at=(day,hour=0)=>Date.parse(`${day}T${String(hour).padStart(2,'0')}:00:00+03:00`);
const plus=(day,n)=>dayAt(at(day)+n*DAY);
const workday=(day,calendar)=>calendar.weekdays.has(new Date(at(day,12)).getUTCDay()||7)&&!calendar.holidays.has(day);
export function availabilityRange(calendar,now){
  if(calendar.format.resolvedOptions().timeZone!=='Europe/Moscow')throw Error('AVAILABILITY_TIMEZONE_NOT_CONFIGURED');
  let first=plus(dayAt(now),2);for(let n=0;!workday(first,calendar);n++){if(n>366)throw Error('WORKDAY_NOT_FOUND');first=plus(first,1);}
  return {first,lastExclusive:plus(first,7),timeMin:new Date(at(first)).toISOString(),timeMax:new Date(at(plus(first,7))).toISOString()};
}
export function freeWindows(intervals,calendar,{now=Date.now()}={}){
  const range=availabilityRange(calendar,now),busy=[];
  for(const interval of intervals){
    const dated=value=>typeof value==='string'&&/(?:Z|[+-]\d\d:\d\d)$/.test(value)?Date.parse(value):NaN;
    const start=dated(interval.start),end=dated(interval.end);
    if(!Number.isFinite(start)||!Number.isFinite(end)||end<=start)throw Error('CALENDAR_BUSY_INTERVAL_UNCONFIRMED');
    busy.push({start,end});
  }
  busy.sort((a,b)=>a.start-b.start);const windows=[];
  for(let day=range.first;day<range.lastExclusive;day=plus(day,1)){
    if(!workday(day,calendar))continue;let cursor=at(day,calendar.startHour);const end=at(day,calendar.endHour);
    const save=(from,to)=>{from=Math.ceil(from/MINUTE)*MINUTE;to=Math.floor(to/MINUTE)*MINUTE;if(to-from>=60*MINUTE)windows.push({start:new Date(from).toISOString(),end:new Date(to).toISOString(),latestStart:new Date(to-60*MINUTE).toISOString()});};
    for(const interval of busy){if(interval.end<=cursor||interval.start>=end)continue;if(interval.start>cursor)save(cursor,Math.min(interval.start,end));cursor=Math.max(cursor,interval.end);if(cursor>=end)break;}
    if(cursor<end)save(cursor,end);
  }
  return {...range,timeZone:'Europe/Moscow',durationMinutes:60,windows};
}
export async function collectAvailability(api,account,calendar,{now=Date.now()}={}){
  const range=availabilityRange(calendar,now),response=await api.freebusy(account,range.timeMin,range.timeMax);
  const result=response.calendars?.primary||response.calendars?.[account];
  if(!result||result.errors?.length||!Array.isArray(result.busy)||!Number.isFinite(Date.parse(response.timeMin))||!Number.isFinite(Date.parse(response.timeMax))||Date.parse(response.timeMin)>Date.parse(range.timeMin)||Date.parse(response.timeMax)<Date.parse(range.timeMax))throw Error('CALENDAR_AVAILABILITY_UNCONFIRMED');
  return {...freeWindows(result.busy,calendar,{now}),account,checkedAt:new Date(now).toISOString()};
}
export function renderAvailability(result){
  const dayFormat=new Intl.DateTimeFormat('ru-RU',{timeZone:result.timeZone,weekday:'short',day:'numeric',month:'long'}),time=new Intl.DateTimeFormat('ru-RU',{timeZone:result.timeZone,hour:'2-digit',minute:'2-digit'}),groups=new Map();
  for(const window of result.windows){const day=dayFormat.format(new Date(window.start));if(!groups.has(day))groups.set(day,[]);groups.get(day).push(`${time.format(new Date(window.start))}–${time.format(new Date(window.end))}`);}
  return `Свободные окна на неделю, МСК. Встреча —60 минут, начиная минимум через день.\n${[...groups].map(([day,values])=>`${day}: ${values.join(', ')}`).join('\n')||'Подходящих окон нет.'}\nМожно выбрать любой час внутри окна. Перед записью занятость нужно проверить ещё раз. Встреча пока не создана.`;
}
export async function processCalendarRequests(engine,api,{limit=2}={}){
  for(const request of engine.store.list('calendarRequest').filter(r=>r.state==='pending').slice(0,limit)){
    try{const result=await collectAvailability(api,request.account,engine.calendar);engine.store.transaction(()=>{engine.store.put('calendarRequest',request.id,{...request,state:'completed',result});engine.enqueue('calendar-result:'+request.id,{kind:'notify',recipientId:request.actorId,message:renderAvailability(result)});});}
    catch(error){engine.store.transaction(()=>{engine.store.put('calendarRequest',request.id,{...request,state:'held',code:/^[A-Z_]+$/.test(error.message)?error.message:'CALENDAR_READ_FAILED'});engine.enqueue('calendar-result:'+request.id,{kind:'notify',recipientId:request.actorId,message:'Не удалось подтвердить свободные окна календаря. Встреча не создана. Проверь подключение Google или повтори запрос позже.'});});}
  }
}
