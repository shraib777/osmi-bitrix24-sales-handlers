
const normalize=s=>String(s??'').toLowerCase().replaceAll('ё','е').replace(/\s+/g,' ').trim();
const narrative=x=>normalize([x.task,...(x.managerNotes||[])].join('\n'));
const own=r=>/^(наша|наш шаблон|наша форма|осми|осми-ит)$/.test(normalize(r.facts.template));
const terms=new Set(['duration','secret','penalty']);
const order=new Set('result phases price payment accept materials rights platform code warranty hosting subs'.split(' '));
const heading='В шаблоне ДС ОСМИ-ИТ выступает заказчиком.';
const noTemplate='Проверить роли сторон по подписанному основанию. В обновлённой форме ДС ОСМИ-ИТ — исполнитель. Сверить таблицу работ, результатов, сроков, стоимости и НДС.';
const workOnly=s=>/только (?:новый )?рамочн|без (?:первого )?заказа|без приложени|первый заказ (?:оформим|будет) (?:отдельно|позже|позднее)/.test(s)&&
 !/не только|сразу (?:и )?приложени|с приложением|вместе с|нуж[а-я]* (?:также )?первый заказ|и (?:первый )?заказ[ .,!]|включая заказ|нуж[а-я]* приложени/.test(s);

// Keep the approved pinned rule release intact. Do not change the request or the
// original evidence delivered to the model. Only narrow the scope of a known form.
export function scopedRules(base){
 const analyze=x=>{
  const s=narrative(x);
  const frame=Number(x.type)===2407&&workOnly(s)&&/рамочн/.test(s)&&/ии[ -]?агент/.test(s)&&/osmi ai|осми аи/.test(s)&&
   !/не (?:на |используем )?osmi|без osmi|не рамочн|действующ|ранее заключ|по договору №/.test(s)&&!x.baseRef;
  let r=base.analyze(x);
  if(!r.profile)return r;
  if(frame&&r.profile==='work'&&own(r)&&!r.facts.mode&&r.questions.some(q=>q.key==='mode')){
   r=base.analyze({...x,managerNotes:[...(x.managerNotes||[]),'Ситуация: новый рамочный договор']});
  }
  const omit=new Set();
  let form;
  if(r.profile==='work'&&frame&&own(r)&&!r.title.startsWith('Приложение')&&
     /новый рамочный договор|заключаем рамочный/.test(normalize(r.facts.mode)||s)){
    for(const k of order)if(!r.facts[k])omit.add(k);
    r.checks.push('Запрошена только рамочная форма. Условия отдельного заказа проверять при подготовке приложения.');
    form='work';
  }
  if(r.profile==='nda'&&r.nda?.customerOnly&&own(r)&&!r.stops.length&&
    !/штраф|неустойк|взаимн|изменить|другой срок|после (?:окончания|прекращения)|\d+\s*(год|лет|мес)/.test(s.replace(/10 лет/g,''))){
    for(const k of terms)if(!r.facts[k])omit.add(k);
    if(omit.size)r.checks.push('Применяется форма для покупателей. Стандартный срок 10 лет, отдельный срок после окончания и фиксированный штраф не предусмотрены. Проверить отклонения.');
    form='nda';
  }
  if(['dates','scope'].includes(r.profile)){
   if(!r.facts.clause)omit.add('clause');
   r.stops=r.stops.map(t=>t.startsWith(heading)?noTemplate:t);
   r.checks.push('Найти изменяемый пункт или таблицу по действующей редакции. При неоднозначности пункт выбирает юрист.');
  }
  r.questions=r.questions.filter(q=>!omit.has(q.key));
  if(r.state==='clarify'&&!r.questions.length){
   const draft=form&&!r.stops.length&&!x.unread&&!x.documents?.length&&!x.baseRef&&!x.clientRevision&&!x.existingProject;
   r.state=draft?'draft':'review';r.owner='Юрист';r.draft=draft?form:null;
   r.brief=draft?'Внутренний проект для проверки юристом.':'Необходима сверка с исходными документами.';
  }
  return r;
 };
 return {...base,analyze};
}

// Only these predefined factual questions may appear in the manager's task.
// No instructions, names, bank details or arbitrary model text go into the timeline.
const prompt={
 kind:'Что заказчик гарантирует — подписание договора для старта работ или оплату счетов?',
 mode:'Оформляем только новый рамочный договор, первый заказ вместе с ним или меняем действующий документ?',
 template:'Чью форму используем? Если форму клиента, приложите его проект Word.',
 clientFile:'Приложите редактируемый проект клиента в Word.',
 baseFile:'Приложите подписанное основание и действующие изменения к нему.',
 attachment:'В задаче упомянут файл. Прикрепите его к заявке либо уточните, что он не нужен.',
 purpose:'Для чего раскрывается информация?',direction:'Кто передаёт сведения — клиент, ОСМИ-ИТ или обе стороны?',
 info:'Какие категории информации будут передаваться?',pd:'Передаются ли персональные данные? Если да, чьи?',
 after:'Какое новое условие или какой новый срок согласован?',reason:'Почему изменяется условие?',
 effective:'С какого момента действует изменение?',settlement:'Как меняются расчёты и что делать с уже внесёнными платежами?',
 price:'Как изменится стоимость? Если она остаётся прежней, так и укажите.',
 result:'Какой результат нужен? Можно приложить ТЗ.',phases:'Какие этапы и сроки согласованы? Можно прикрепить график.',
 payment:'Какие аванс, сроки и порядок платежей согласованы?',duration:'На какой период договорились?',
 system:'Какую систему или модули нужно обслуживать?',plan:'Какой тариф поддержки выбрал клиент?',
 users:'На сколько пользователей или экземпляров нужна лицензия?',modules:'Какие модули и тариф выбраны?',
 tokens:'Оплата по факту или предоплаченный пакет? Для пакета укажите объём, период и цену.',
 signBy:'До какой даты заказчик подпишет договор и приложение?',works:'Какие работы нужно начать до подписания?',
 finish:'К какому сроку нужно завершить работы?',projects:'Какие проекты договора и приложения переданы заказчику? Приложите их, если они ещё не в карточке.',
 payBy:'Когда клиент обещает погасить долг?',invoices:'Какие счета оплачиваются? Приложите их или укажите номера, даты и суммы.',
 noClaims:'Есть ли у клиента претензии к объёму, качеству или срокам?',upd:'Укажите номера, даты и статус подписания УПД либо приложите документы.',
 retrospective:'С какой даты стороны хотят применять условия к прошлому периоду?',
 changesCost:'Какая стоимость согласована? Приложите КП или укажите сумму и модель расчёта.',
 product:'Что разрабатываем и на какой платформе? Уточните, речь об ИИ-агенте на OSMI AI или о другом решении.'
};
const party='inn ogrn kpp address bank phone detailsEmail actualAddress postAddress account name position basis'.split(' ');
const names={inn:'ИНН',ogrn:'ОГРН',kpp:'КПП',address:'юридический адрес',bank:'банк',account:'расчётный счёт',phone:'телефон',detailsEmail:'почта для реквизитов',actualAddress:'фактический адрес',postAddress:'почтовый адрес',name:'ФИО подписанта',position:'должность',basis:'основание полномочий'};
const actionFor=(k,r)=>k==='price'&&!['dates','scope'].includes(r.profile)?'changesCost':k;
const technicalStop=t=>t===noTemplate||/Вложения требуют сопоставления|сверить вложение с формой NDA|Указан действующий договор|Нужна обезличенная форма приложения|Сначала сверить его с задачей|проверить содержимое до выпуска Word/i.test(t);
export function managerQuestions(x,r,review,rules,warnings=[]){
 const s=narrative(x);
 if(warnings.length||x.unread||x.clientRevision||x.existingProject||r.paymentLetter?.exception||
    /претензии есть|есть претензии|упд (?:ещ[её] )?не подписан/.test(s))return [];
 if(!r.profile)return r.questions.some(q=>q.key==='kind')?['kind']:[];
 const missing=new Set(r.questions.filter(q=>review.questions.includes(q.text)).map(q=>q.key));
 for(const [k,v] of Object.entries(rules.questions))if(review.questions.includes(v))missing.add(k);
 const known=k=>review.rows.some(o=>o.field===k&&!o.historical&&!o.uncertain&&!o.proposed);
 const docs=x.documents||[];
 if(missing.has('clientFile')&&!docs.length)return ['clientFile'];
 if(review.stops.some(t=>!technicalStop(t)&&!/Сверить разные значения поля/.test(t)))return [];
 const keys=new Set();
 if(!docs.length&&/во вложении|согласно вложению|в приложенном файле|см\.? файл/.test(s)&&!/вложение не нужно|без вложения/.test(s))keys.add('attachment');
 if(r.profile==='work'&&workOnly(s)&&!r.title.startsWith('Приложение')){
   if(!(/ии[ -]?агент/.test(s)&&/osmi ai|осми аи/.test(s)))keys.add('product');
   for(const k of order)missing.delete(k);
 }
 if(r.profile==='work'&&missing.has('mode'))for(const k of order)missing.delete(k);
 if(['dates','scope'].includes(r.profile)&&docs.some(d=>d.kind==='base')){
   for(const k of [...party,'template','base','clause','before'])missing.delete(k);
 }
 for(const k of missing){
   if(known(k)&&!review.stops.some(t=>t.includes('разные значения поля «'+rules.labels[k]+'»')))continue;
   if(k==='template'&&docs.length)continue;
   if(k==='duration'&&r.profile==='nda')continue;
   if(k==='template'&&missing.has('clientFile'))continue;
   const id=actionFor(k,r);
   if(Object.hasOwn(prompt,id))keys.add(id);
   if(party.includes(k)&&!docs.some(d=>d.kind==='base'))keys.add(k);
 }
 return [...keys].sort();
}
export function questionText(keys){
 const contacts=keys.filter(k=>party.includes(k)).map(k=>names[k]);
 const lines=keys.filter(k=>Object.hasOwn(prompt,k)).map(k=>prompt[k]);
 if(contacts.length)lines.push('Приложите актуальную карточку компании или дополните сведения ('+contacts.join(', ')+').');
 return lines.map((l,i)=>(i+1)+'. '+l).join('\n');
}
export function roundFor(previous,keys,answerKey){
 const prior=previous?.keys||[];
 const progress=prior.some(k=>!keys.includes(k));
 const stalls=prior.length&&!progress?(previous.stalls||0)+1:0;
 return {keys,answerKey,stalls,round:(previous?.round||0)+1};
}
