import {currentBody} from './mail-text.mjs';
const months=['января','февраля','марта','апреля','мая','июня','июля','августа','сентября','октября','ноября','декабря'];
export const NEXT_ACTION='UF_CRM_SC_NEXT';
export function confirmedMeeting(source){
 const text=currentBody(source),headers=source.data?.payload?.headers||[],subject=headers.find(h=>h.name?.toLowerCase()==='subject')?.value||'';
 if(/[?]|не\s+(?:смогу|сможем|получится|подтверждаю)|перен[её]с|отмен|возможно|предваритель/iu.test(text.split(/\n\s*С уважением/i)[0]))return null;
 if(!/встреч|демо|созвон|совещан|звонок/i.test(subject)||!/^\s*(?:да(?=[\s,.!]).{0,25}хорошо|подтверждаю|договорились|согласен|хорошо(?=[\s,.!]|$))/i.test(text))return null;
 const matches=[...text.matchAll(/\b(\d{1,2})\s+(января|февраля|марта|апреля|мая|июня|июля|августа|сентября|октября|ноября|декабря)(?:\s+(20\d{2}))?\s+(?:в\s+)?(\d{1,2})[.:](\d{2})\s*(?:по\s+)?(Екб|Екатеринбург[ау]?|МСК|Москве|Москвы)(?=[\s.,!]|$)/giu)];
 if(matches.length!==1)return null;const m=matches[0],occurred=Number(source.data.internalDate);if(!Number.isFinite(occurred))return null;
 const year=Number(m[3]||new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Moscow',year:'numeric'}).format(new Date(occurred))),month=months.indexOf(m[2].toLowerCase())+1,day=Number(m[1]),hour=Number(m[4]),minute=Number(m[5]),offset=/екб|екатеринбург/i.test(m[6])?5:3;
 if(hour>23||minute>59||day<1||day>31)return null;
 const local=`${year}-${String(month).padStart(2,'0')}-${String(day).padStart(2,'0')}T${String(hour).padStart(2,'0')}:${String(minute).padStart(2,'0')}:00+0${offset}:00`,start=Date.parse(local);
 if(!Number.isFinite(start)||start<occurred-86400000||start-occurred>366*86400000)return null;
 const localCheck=new Date(start+offset*3600000);if(localCheck.getUTCFullYear()!==year||localCheck.getUTCMonth()+1!==month||localCheck.getUTCDate()!==day)return null;
 const weekday=/(?<![\p{L}])(понедельник|вторник|среда|среду|четверг|пятница|пятницу|суббота|субботу|воскресенье)(?![\p{L}])/iu.exec(text.split(/\n\s*С уважением/i)[0]);
 if(weekday){const index={понедельник:1,вторник:2,среда:3,среду:3,четверг:4,пятница:5,пятницу:5,суббота:6,субботу:6,воскресенье:0}[weekday[1].toLowerCase()];if(localCheck.getUTCDay()!==index)return null;}
 const quote=text.split('\n').map(l=>l.trim()).find(l=>l.includes(m[0]))||m[0];
 return {start:new Date(start).toISOString(),quote,value:`Провести встречу ${new Intl.DateTimeFormat('ru-RU',{timeZone:'Europe/Moscow',day:'2-digit',month:'2-digit',year:'numeric',hour:'2-digit',minute:'2-digit'}).format(new Date(start))} МСК. Время подтверждено клиентом.`};
}
