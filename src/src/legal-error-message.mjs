import {P,businessError,requestIssues} from './legal-policy.mjs';
const TYPES={2401:'Исходящий NDA',2403:'ДС на сроки',2405:'ДС на работы',2407:'Договор на работы',2409:'Договор на поддержку',2411:'Договор на лицензию и токены',2413:'Гарантийное письмо',2415:'Иное',2417:'Счёт',2419:'Акт',2421:'Счёт и акт'};
const STAGES={309:'Проверка данных заявки',311:'Подготовка проекта AI',587:'Уточнение данных менеджером',313:'Подготовка документа юристом',319:'Проверка проекта и правок юристом',323:'Согласование руководителя менеджера',321:'Согласие клиента через менеджера',325:'Подготовка договора Анной',327:'Проверка комплекта менеджером',329:'Согласование счёта / акта руководителем',331:'Подготовка счёта / акта Анной',333:'Проверка счёта / акта менеджером',335:'Отправка счёта / акта Анной',337:'Подпись ГД в ЭДО',339:'Подписи и финальный комплект',341:'Сохранение версии перед передачей',343:'Сравнение клиентских правок',345:'Отправка договора Анной',315:'Завершено',317:'Отменено'};
const OPERATIONS={
 'rpa.item.get':'прочитать данные карточки заявки',
 'rpa.item.update':'получить подтверждение сохранения изменений в карточке заявки',
 'rpa.item.list':'получить список заявок',
 'rpa.timeline.listForItem':'прочитать ленту заявки',
 'rpa.comment.add':'получить подтверждение сохранения сообщения в ленте заявки',
 'disk.file.get':'проверить сохранённую версию файла',
 'disk.folder.get':'проверить папку архива',
 'disk.folder.getChildren':'прочитать список сохранённых версий в архиве',
 'disk.folder.add':'подготовить папку архива заявки',
 'disk.folder.uploadFile':'получить подтверждение сохранения копии документа в архиве',
 'disk.file.uploadVersion':'получить подтверждение сохранения записи архива',
 'bizproc.workflow.instances':'проверить активные задания заявки',
 'bizproc.workflow.terminate':'получить подтверждение остановки заданий отменяемой заявки',
 'im.notify.system.add':'доставить уведомление участнику заявки',
 'file.download':'загрузить файл из Bitrix24 для обработки'
};
// Only fixed method names are retained; request/response bodies, URLs and raw
// exception messages must never reach card fields, comments or notifications.
export const safeErrorOperation=value=>Object.hasOwn(OPERATIONS,value)?value:undefined;
const CAUSES=new Set(['service','rate_limit','access','auth']);
export const safeErrorCause=value=>CAUSES.has(value)?value:undefined;
export function classifyBitrixFailure(code,status){
 const c=String(code||'').toUpperCase();
 if(['QUERY_LIMIT_EXCEEDED','OPERATION_TIME_LIMIT','BITRIX_REST_V3_EXCEPTION_RATELIMITEXCEPTION','BITRIX_REST_V3_EXCEPTION_LIMITER_QUERYTIMELIMITEXCEPTION'].includes(c)||status===429)return'rate_limit';
 if(['INSUFFICIENT_SCOPE','ACCESS_DENIED','USER_ACCESS_ERROR'].includes(c)||status===403)return'access';
 if(['INVALID_CREDENTIALS','NO_AUTH_FOUND','EXPIRED_TOKEN','INVALID_TOKEN','WRONG_AUTH_TYPE'].includes(c)||status===401)return'auth';
 if(['INTERNAL_SERVER_ERROR','ERROR_UNEXPECTED_ANSWER','22002'].includes(c)||status>=500)return'service';
}
const label=(v,max=100)=>String(v||'').replace(/[<>\[\]\u0000-\u001f]/g,' ').replace(/\s+/g,' ').trim().slice(0,max);
export function errorStage(item){
 const stage=Number(item.stageId),previous=STAGES[Number(item.previousStageId)];
 return (STAGES[stage]||'Автоматическая обработка заявки')+(stage===341&&previous?` после этапа «${previous}»`:'');
}
export function errorDetails(code,item={},operation,causeKind){
 const system={responsible:'Система; при повторяющемся сбое — администратор автоматизации',next:'Система проверит результат и повторит обработку автоматически. Менеджеру ничего исправлять не нужно. Если сбой сохраняется, администратору нужно проверить интеграцию.'};
 if(['BITRIX_API_ERROR','BITRIX_TRANSPORT_ERROR','FILE_DOWNLOAD_FAILED','INVALID_FILE_RESPONSE'].includes(code)){
  const action=OPERATIONS[safeErrorOperation(operation)];
  const cause=({service:'Bitrix24 вернул внутреннюю ошибку.',rate_limit:'Bitrix24 временно ограничил выполнение запросов.',access:'Подключению не хватает прав для этой операции.',auth:'Bitrix24 не принял авторизацию подключения.'})[safeErrorCause(causeKind)];
  const accessFix=['access','auth'].includes(causeKind)?{responsible:'Администратор автоматизации',next:'Администратору нужно проверить права и авторизацию подключения Bitrix24. Менеджеру не нужно менять документ или повторно создавать заявку.'}:{};
  const result={...system,problem:action?`Не удалось ${action}.`:'Не удалось получить подтверждение выполнения операции в Bitrix24. Точная операция в этом событии не определена.',next:operation==='bizproc.workflow.terminate'?'Отмена ещё не подтверждена. Система повторно проверит и остановит задания; до подтверждения они могут оставаться активными. Если сбой сохраняется, администратору нужно проверить интеграцию.':system.next};
  if(cause)result.problem+=' '+cause;
  return{...result,...accessFix};
 }
 const rules={
  REQUEST_DATA_INCOMPLETE:{problem:'В заявке не хватает обязательных данных.',responsible:'Менеджер заявки',next:requestIssues(item).join(' ')||'Проверьте обязательные поля заявки и продолжите текущее задание.'},
  HANDOFF_REQUIRED_FILE_MISSING:{problem:'Для передачи на следующий этап не хватает необходимого файла.',responsible:'Анна — подготовка комплекта',next:businessError(code,item)+' После добавления файла продолжите текущее задание.'},
  CLIENT_FILE_MISSING:{problem:'Не приложен документ, который вернул клиент.',responsible:'Менеджер заявки',next:'Приложите файл с правками клиента в карточку заявки и продолжите задание.'},
  SIGNING_CHANNEL_REQUIRED:{problem:'Не выбран способ подписания и обмена документами.',responsible:'Менеджер заявки или Анна',next:'Выберите способ обмена в карточке заявки до подготовки комплекта.'},
  HANDOFF_CLIENT_APPROVAL_MISSING:{problem:'Нет подтверждения согласия клиента на текущую версию.',responsible:'Менеджер заявки',next:businessError(code,item)},
  HANDOFF_HEAD_APPROVAL_MISSING:{problem:'Нет согласования руководителя менеджера на текущую версию.',responsible:'Руководитель менеджера',next:businessError(code,item)},
  HANDOFF_MANAGER_APPROVAL_MISSING:{problem:'Подготовленный комплект ещё не проверен менеджером.',responsible:'Менеджер заявки',next:businessError(code,item)},
  HANDOFF_MANAGER_RECEIPT_MISSING:{problem:'Не найдено сохранённое подтверждение проверки комплекта менеджером.',responsible:'Менеджер заявки; если проверка уже выполнена — администратор',next:businessError(code,item)},
  HANDOFF_MANAGER_CONTEXT_CHANGED:{problem:'После проверки менеджером изменились файлы, адресаты или условия отправки.',responsible:'Менеджер заявки',next:'Проверьте актуальный комплект и адресатов повторно перед отправкой.'},
  HANDOFF_PROJECT_VERSION_CHANGED:{problem:'Проект документа или бизнес-данные изменились после согласования.',responsible:'Менеджер заявки и юрист',next:businessError(code,item)},
  HANDOFF_PACKAGE_VERSION_CHANGED:{problem:'Подготовленный комплект изменился после проверки.',responsible:'Анна и менеджер заявки',next:businessError(code,item)},
  OUTGOING_VARIANTS_REQUIRED:{problem:'Варианты PDF для отправки ещё не подготовлены.',responsible:'Система; Анна проверяет результат',next:businessError(code,item)},
  FILE_TOO_LARGE:{problem:'Размер файла превышает лимит автоматической обработки.',responsible:'Анна или юрист',next:'Приложите файл меньшего размера либо подготовьте документ вручную. Исходный файл остаётся в заявке.'},
  ITEM_CHANGED_DURING_CAPTURE:{problem:'Во время сохранения версии изменились данные или файл.',responsible:'Система',next:'Система заново проверит текущие данные и повторит сохранение. Менеджеру ничего исправлять не нужно.'},
  CANCELLATION_STILL_RUNNING:{problem:'Не все задания отменяемой заявки остановлены.',responsible:'Система; при повторяющемся сбое — администратор',next:'Отмена ещё не завершена. Система повторит проверку и остановку заданий. Дождитесь сообщения о завершённой отмене.'}
 };
 return rules[code]||{problem:'Не удалось завершить автоматическую обработку заявки. Точная причина пока не определена.',responsible:'Администратор автоматизации',next:'Обработка будет повторена автоматически. Если она не возобновится, администратору нужно проверить журнал обработчика. Повторно создавать заявку не нужно.'};
}
export function formatErrorMessage(item,details){
 const type=Number(item[P+'DOCUMENT_TYPE']),kind=type===2415?label(item[P+'OTHER_TITLE'])||'Иной документ':TYPES[type]||'Документ';
 const title=label(item[P+'NAME']),counterparty=label(item[P+'COUNTERPARTY_NAME']);
 const header=`${kind}${counterparty?' / '+counterparty:''} — заявка №${label(item.id,20)}`;
 const content=[header,...(title?[`Название: ${title}`]:[]),`Этап: ${errorStage(item)}`,`Что случилось: ${details.problem}`,`Что дальше: ${details.next}`,`Кто действует: ${details.responsible}`].join('\n');
 return{...details,content};
}

export const buildErrorMessage=(item,code,{operation,causeKind}={})=>formatErrorMessage(item,errorDetails(code,item,operation,causeKind));
