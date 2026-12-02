import test from 'node:test';import assert from 'node:assert/strict';
import{buildErrorMessage,classifyBitrixFailure,safeErrorOperation}from'../../src/src/legal-error-message.mjs';import{ArchiveError,LegalProcessControls,createArchiveApi}from'../../src/src/legal-archive.mjs';
const P='UF_RPA_57_',item={id:71,stageId:341,previousStageId:319,createdBy:7,[P+'DOCUMENT_TYPE']:'2401',[P+'COUNTERPARTY_NAME']:'ООО «Пример»',[P+'NAME']:'NDA для проекта'};
test('notification identifies document, counterparty, stage, failed operation and who acts',()=>{
 const m=buildErrorMessage(item,'BITRIX_API_ERROR',{operation:'disk.folder.uploadFile',causeKind:'service'}).content;
 for(const re of[/Исходящий NDA \/ ООО «Пример» — заявка №71/,/Проверка проекта и правок юристом/,/подтверждение сохранения копии документа в архиве/,/Bitrix24 вернул внутреннюю ошибку/,/повторит обработку автоматически/,/Менеджеру ничего исправлять не нужно/,/Кто действует:/])assert.match(m,re);
 assert.doesNotMatch(m,/BITRIX_API_ERROR|disk\.folder|undefined/);
});
test('known scope/auth refusal requires administrator rather than asking manager to change the document',()=>{
 for(const causeKind of['access','auth']){const m=buildErrorMessage(item,'BITRIX_API_ERROR',{operation:'rpa.item.update',causeKind});assert.equal(m.responsible,'Администратор автоматизации');assert.match(m.next,/права и авторизацию/);assert.doesNotMatch(m.next,/исправьте документ|передайте юристу/i);}
});
test('cancellation failure never implies that reminders have stopped',()=>{const m=buildErrorMessage(item,'BITRIX_API_ERROR',{operation:'bizproc.workflow.terminate'});assert.match(m.next,/Отмена ещё не подтверждена/);assert.match(m.next,/могут оставаться активными/);});
test('missing files and approvals name separate actors and specific actions',()=>{
 const billing={...item,[P+'DOCUMENT_TYPE']:'2421'};const a=buildErrorMessage(billing,'HANDOFF_REQUIRED_FILE_MISSING');assert.match(a.content,/Анна/);assert.match(a.next,/и счёт, и акт/);
 assert.equal(buildErrorMessage(item,'HANDOFF_HEAD_APPROVAL_MISSING').responsible,'Руководитель менеджера');assert.equal(buildErrorMessage(item,'HANDOFF_CLIENT_APPROVAL_MISSING').responsible,'Менеджер заявки');
});
test('unknown exception and untrusted operation stay private and are not given an invented cause',()=>{
 const e=new ArchiveError('BITRIX_API_ERROR',{operation:'https://example.test/SECRET',causeKind:'SECRET'});assert.equal(e.operation,undefined);assert.equal(e.causeKind,undefined);
 const m=buildErrorMessage(item,'UNKNOWN',{operation:'SECRET'}).content;assert.match(m,/Точная причина пока не определена/);assert.doesNotMatch(m,/SECRET|пароль|undefined/);assert.equal(safeErrorOperation('disk.folder.uploadFile?token=SECRET'),undefined);
});
test('business fields cannot inject notification links or multiline instructions',()=>{const m=buildErrorMessage({...item,[P+'COUNTERPARTY_NAME']:'[URL=https://example.test]click[/URL]\nnew line'},'ITEM_CHANGED_DURING_CAPTURE').content;assert.doesNotMatch(m,/\[URL|\[\/URL/);assert.match(m,/new line/);});
test('official error families retain only safe cause categories',()=>{assert.equal(classifyBitrixFailure('insufficient_scope',401),'access');assert.equal(classifyBitrixFailure('QUERY_LIMIT_EXCEEDED',503),'rate_limit');assert.equal(classifyBitrixFailure('OPERATION_TIME_LIMIT',429),'rate_limit');assert.equal(classifyBitrixFailure('expired_token',401),'auth');assert.equal(classifyBitrixFailure(22002,400),'service');assert.equal(classifyBitrixFailure('UNRECOGNIZED_SENSITIVE_RESPONSE',400),undefined);});
test('REST error retains operation/category but never raw response or credential-bearing URL',async()=>{
 const api=createArchiveApi('https://myosminozhka.bitrix24.ru/rest/1/not-a-real-credential/',{intervalMs:0,fetcher:async()=>({ok:false,status:401,json:async()=>({error:'insufficient_scope',error_description:'SECRET PASSWORD'})})});
 await assert.rejects(api.call('disk.folder.uploadFile',{fileContent:['x','SECRET DOCUMENT']}),e=>{assert.equal(e.operation,'disk.folder.uploadFile');assert.equal(e.causeKind,'access');assert.doesNotMatch(JSON.stringify(e),/SECRET|not-a-real-credential|PASSWORD/);return true;});
});
test('closed request guard also holds for direct callers of reportError',async()=>{let writes=0;for(const stageId of[315,317]){const c=new LegalProcessControls({getItem:async()=>({...item,stageId}),updateItem:async()=>writes++,call:async()=>writes++},{assert:async()=>{}});assert.equal((await c.reportError(71,new ArchiveError('BITRIX_API_ERROR'))).reason,'closed_request');}assert.equal(writes,0);});
