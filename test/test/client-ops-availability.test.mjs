import test from 'node:test';import assert from 'node:assert/strict';
import {WorkingCalendar} from '../../src/src/client-ops/calendar.mjs';import {availabilityRange,freeWindows,collectAvailability,renderAvailability,processCalendarRequests} from '../../src/src/client-ops/availability.mjs';
import {openStore} from '../../src/src/client-ops/store.mjs';import {OperationsEngine} from '../../src/src/client-ops/engine.mjs';import {processBotEvent} from '../../src/src/client-ops/bot.mjs';
const calendar=()=>new WorkingCalendar({timeZone:'Europe/Moscow',startHour:10,endHour:18});
const now=Date.parse('2026-12-08T07:00:00Z');
test('all continuous windows cover a full week beginning D+2, without leaking calendar details',()=>{
 const result=freeWindows([{start:'2026-12-10T11:00:00+03:00',end:'2026-12-10T12:00:00+03:00'},{start:'2026-12-10T11:30:00+03:00',end:'2026-12-10T13:15:00+03:00'}],calendar(),{now});
 assert.equal(result.first,'2026-12-10');assert.equal(result.lastExclusive,'2026-12-17');assert.equal(result.durationMinutes,60);
 assert.deepEqual(result.windows.slice(0,2),[{start:'2026-12-10T07:00:00.000Z',end:'2026-12-10T08:00:00.000Z',latestStart:'2026-12-10T07:00:00.000Z'},{start:'2026-12-10T10:15:00.000Z',end:'2026-12-10T15:00:00.000Z',latestStart:'2026-12-10T14:00:00.000Z'}]);
 assert.equal(result.windows.length,6);assert.match(renderAvailability(result),/13:15–18:00/);assert.match(renderAvailability(result),/Встреча пока не создана/);
});
test('whole-day busy blocks and nonworking days are excluded; horizons start on an allowed weekday',()=>{
 const result=freeWindows([{start:'2026-12-11T00:00:00+03:00',end:'2026-12-12T00:00:00+03:00'}],calendar(),{now});
 assert.equal(result.windows.length,4);assert.ok(result.windows.every(w=>!w.start.startsWith('2026-12-11')));
 const c=calendar();c.holidays.add('2026-12-14');const range=availabilityRange(c,Date.parse('2026-12-11T07:00:00Z'));assert.equal(range.first,'2026-12-15');assert.equal(range.lastExclusive,'2026-12-22');
});
test('missing timezone, malformed busy intervals and partial Google errors cannot produce free slots',async()=>{
 assert.throws(()=>freeWindows([{start:'2026-12-10T10:00:00',end:'2026-12-10T11:00:00'}],calendar(),{now}),/UNCONFIRMED/);
 const range=availabilityRange(calendar(),now);for(const data of [{calendars:{}},{...range,calendars:{primary:{errors:[{reason:'internalError'}],busy:[]}}},{timeMin:range.timeMin,timeMax:range.timeMin,calendars:{primary:{busy:[]}}}])await assert.rejects(collectAvailability({freebusy:async()=>data},'owner@example.org',calendar(),{now}),/UNCONFIRMED/);
});
test('freebusy query returns availability without requesting or revealing event names',async()=>{
 let requested;const api={freebusy:async(account,timeMin,timeMax)=>{requested={account,timeMin,timeMax};return{timeMin,timeMax,calendars:{primary:{busy:[]}}};}};
 const out=await collectAvailability(api,'owner@example.org',calendar(),{now});assert.equal(requested.account,'owner@example.org');assert.equal(out.windows.length,5);assert.equal(JSON.stringify(out).includes('summary'),false);
});
test('private owner command delivers one calendar result; other users cannot read an unassigned calendar',async t=>{
 const store=await openStore(':memory:');t.after(()=>store.close());const engine=new OperationsEngine(store,{ownerId:'1',calendar:calendar()});store.put('googleAccount','owner@example.org',{id:'owner@example.org'});
 const event=id=>({eventId:id,type:'ONIMBOTV2MESSAGEADD',data:{bot:{id:653},chat:{type:'private'},user:{id:1,bot:false,extranet:false},message:{authorId:1,text:'/slots'}}});
 processBotEvent(engine,event(1),{botId:653});processBotEvent(engine,event(1),{botId:653});assert.equal(store.count('calendarRequest'),1);
 await processCalendarRequests(engine,{freebusy:async(_a,timeMin,timeMax)=>({timeMin,timeMax,calendars:{primary:{busy:[]}}})});assert.equal(store.get('calendarRequest','1').state,'completed');
 const foreign=event(2);foreign.data.user.id=9;foreign.data.message.authorId=9;processBotEvent(engine,foreign,{botId:653});assert.equal(store.count('calendarRequest'),1);assert.match(store.get('outbox','bot-answer:2').message,/MAPPING_REQUIRED/);
});
