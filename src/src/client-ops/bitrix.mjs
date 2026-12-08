import { assertRpaWriteAllowed } from './rpa-policy.mjs';

const fail = code => Object.assign(new Error(code), { code, knownFailure: true });
const positiveId = value => { if (!/^[1-9]\d*$/.test(String(value))) throw fail('BITRIX_ID_REQUIRED'); return Number(value); };

export class OpsBitrixAPI {
  constructor({ webhookUrl, botId, botToken, fetchImpl = fetch, newRpaTypeIds = [] }) {
    const url = new URL(webhookUrl);
    if (url.protocol !== 'https:' || !/^\/rest\/\d+\/[^/]+\/$/.test(url.pathname)) throw fail('INVALID_BITRIX_CONFIGURATION');
    this.base = url.href; this.botId = positiveId(botId); this.botToken = botToken; this.fetch = fetchImpl; this.newRpaTypeIds = newRpaTypeIds;
    if (!botToken) throw fail('BOT_TOKEN_REQUIRED');
  }
  async call(method, params) {
    assertRpaWriteAllowed(method, params, this.newRpaTypeIds);
    // Never auto-retry a POST: an interrupted response may follow a completed remote write.
    const response = await this.fetch(`${this.base}${method}.json`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(params), signal: AbortSignal.timeout(15_000) });
    const result = await response.json();
    if (result.error) throw fail(/^[A-Z_\d]+$/i.test(result.error) ? result.error : 'BITRIX_REJECTED');
    if (!response.ok || !Object.hasOwn(result, 'result')) throw Object.assign(new Error('BITRIX_RESULT_UNKNOWN'), { code: 'BITRIX_RESULT_UNKNOWN' });
    return result.result;
  }
  async transport(effect) {
    if (effect.kind === 'notify') {
      const fields = { message: effect.message, urlPreview: false };
      if (effect.keyboard?.length) {
        const validButton=b=>typeof b.TEXT==='string'&&b.TEXT.length<=80&&Object.keys(b).every(k=>['TEXT','COMMAND','COMMAND_PARAMS'].includes(k))&&(
          ['summary','calconfirm','calcancel','calremove','caldelete','calmanage','calmove','calapply'].includes(b.COMMAND)?/^[a-f0-9]{64}$/.test(b.COMMAND_PARAMS):['calendar','calpeople','calview','caljoint','meet','mymeetings'].includes(b.COMMAND)&&b.COMMAND_PARAMS==='');
        if (!Array.isArray(effect.keyboard) || effect.keyboard.length > 10 || effect.keyboard.some(b => !validButton(b))) throw fail('INVALID_MEETING_KEYBOARD');
        fields.keyboard = effect.keyboard;
      }
      if (effect.actionId && effect.purpose === 'approval') fields.keyboard = [
        { TEXT: 'Подтвердить', COMMAND: 'approve', COMMAND_PARAMS: effect.actionId },
        { TEXT: 'Отклонить', COMMAND: 'reject', COMMAND_PARAMS: effect.actionId }
      ];
      const result = await this.call('imbot.v2.Chat.Message.send', { botId: this.botId, botToken: this.botToken, dialogId: String(positiveId(effect.recipientId)), fields });
      if (!result?.id) throw new Error('MESSAGE_ID_UNCONFIRMED');
      return { verified: true, id: String(result.id) };
    }
    if (effect.kind === 'task.create') {
      const p = effect.params;
      const result = await this.call('tasks.task.add', { fields: { TITLE: p.title, DESCRIPTION: `${p.description}\n\nКритерий готовности: ${p.doneWhen}`, RESPONSIBLE_ID: positiveId(p.responsibleId), GROUP_ID: positiveId(effect.projectId), ...(p.deadline ? { DEADLINE: p.deadline } : {}) } });
      const taskId = result?.task?.id || result?.task?.ID;
      if (!taskId) throw new Error('TASK_ID_UNCONFIRMED');
      const saved = await this.call('tasks.task.get', { taskId });
      if (String(saved?.task?.id || saved?.task?.ID) !== String(taskId)) throw new Error('TASK_VERIFICATION_FAILED');
      return { verified: true, id: String(taskId) };
    }
    throw fail('CLIENT_CHANNEL_ADAPTER_NOT_CONNECTED');
  }
  events(offset) { return this.call('imbot.v2.Event.get', { botId: this.botId, botToken: this.botToken, offset, limit: 100 }); }
}
