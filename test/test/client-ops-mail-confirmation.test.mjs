import test from 'node:test';import assert from 'node:assert/strict';
import {confirmedMeeting} from '../../src/src/client-ops/mail-confirmation.mjs';
const source=(text='Да хорошо , пятница 11 декабря в 12.00 по Екб.')=>({data:{internalDate:String(Date.parse('2026-12-08T10:00:00Z')),payload:{mimeType:'text/plain',headers:[{name:'Subject',value:'Re: Материалы и онлайн-встреча'}],body:{data:Buffer.from(text).toString('base64url')}}}});
test('explicit Russian confirmation respects Ekaterinburg timezone and quoted history boundary',()=>{
 const actual=confirmedMeeting(source('Да хорошо , пятница 11 декабря в 12.00 по Екб.\n\nOn Monday wrote:\n10 декабря в 17.00 по МСК'));
 assert.equal(actual.start,'2026-12-11T07:00:00.000Z');assert.equal(actual.quote,'Да хорошо , пятница 11 декабря в 12.00 по Екб.');assert.match(actual.value,/10:00 МСК/);
});
test('tentative, ambiguous, absent timezone, invalid date and conflicting weekday are held',()=>{
 for(const text of ['Может быть 11 декабря в 12.00 по МСК.','Подтверждаю 11 декабря в 12.00 по МСК, но мы не сможем.','Подтверждаю 11 декабря в 12.00.','Хорошо 11 декабря в 12.00 по МСК или 12 декабря в 13.00 по МСК','Подтверждаю 31 февраля 2027 в 12.00 по МСК','Да хорошо четверг 11 декабря в 12.00 по МСК.'])assert.equal(confirmedMeeting(source(text)),null,text);
});
