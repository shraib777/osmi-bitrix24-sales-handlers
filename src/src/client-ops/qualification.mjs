import {currentBody} from './mail-text.mjs';
import {FIELDS,ENUMS} from '../scoring.mjs';
const norm=v=>String(v||'').normalize('NFC').replace(/\s+/gu,' ').trim();
const TOPICS=[
 ['company','Какую компанию и направление вы представляете?'],
 ['role','Какая у вас должность и роль в этом проекте?'],
 ['discovery_source','Как вы узнали об OSMI?'],
 ['product','Вас интересует платформа OSMI AI или разработка конкретного решения?'],
 ['need','Какие задачи хотите решить? Какие процессы считаете наиболее перспективными для автоматизации?'],
 ['ai_experience','Был ли у компании опыт внедрения ИИ?'],
 ['budget_client','Есть ли ориентир или диапазон бюджета и согласован ли он внутри компании?'],
 ['task_stage','На каком этапе сейчас задача: изучение вариантов, согласование, выбор подрядчика или запуск?']
];
export function qualification(source,analysis,deal={},contact={},company={}){
 const body=norm(currentBody(source)),facts=analysis.value.facts.filter(f=>body.includes(norm(f.quote))),known=new Set(facts.map(f=>f.kind));
 if(company.TITLE)known.add('company');if(contact.POST)known.add('role');
 if(deal[FIELDS.budget]&&deal[FIELDS.budget]!==ENUMS.budget.unknown)known.add('budget_client');
 const missing=TOPICS.filter(([kind])=>!known.has(kind)).map(([kind,question])=>({kind,question}));
 const enterprise=[ENUMS.companyType.enterprise,ENUMS.companyType.government].includes(String(deal[FIELDS.companyType]));
 const smallKnown=[ENUMS.companyType.small,ENUMS.companyType.medium,ENUMS.companyType.startup].includes(String(deal[FIELDS.companyType]));
 const budgetDeclined=facts.some(f=>f.kind==='budget_client'&&/не\s+(?:готов|могу|можем|буду|хотим)|не\s+раскры|конфиденциал|не\s+определ|пока\s+нет/i.test(f.quote));
 const anchor=budgetDeclined&&smallKnown&&!enterprise?'Для индивидуальной разработки ориентир — от 2,5 млн ₽; применимость и объём уточним по вашей задаче.':'';
 return {facts,missing,clientDraft:['Здравствуйте!',missing.length?'Спасибо за обращение. Чтобы определить следующий шаг, уточните, пожалуйста:':'Спасибо за информацию. Основные вопросы по запросу прояснены; следующий шаг определим по вашей задаче.',...missing.map((x,i)=>`${i+1}. ${x.question}`),anchor].filter(Boolean).join('\n\n'),revenueResearch:'Изучить оборот компании по доступным подтверждённым источникам; напрямую у клиента не спрашивать.',budgetAnchorHeld:budgetDeclined&&!smallKnown&&!enterprise,scope:'current_client_message_and_verified_crm; no material/pricing catalog claims'};
}
