const apply = process.argv.includes('--apply');
const required = ['CLIENT_OPS_WEBHOOK_URL', 'CLIENT_OPS_BOT_TOKEN', 'CLIENT_OPS_OWNER_ID'];
const missing = required.filter(key => !process.env[key]);
const plan = {
  bot: { code: 'osmi.client.operations', properties: { name: 'OSMI — рабочий помощник', workPosition: 'Продажи и проекты' }, type: 'bot', eventMode: 'fetch', botToken: '<secret-from-environment>' },
  commands: ['pm', 'approve', 'reject', 'pending', 'connectgoogle', 'status'],
  methodsRequired: ['imbot.v2.Bot.register', 'imbot.v2.Command.register', 'imbot.v2.Event.get', 'imbot.v2.Chat.Message.send', 'tasks.task.add', 'tasks.task.get', 'sonet_group.get'],
  writes: apply, missingEnvironmentNames: missing
};
if (!apply) { console.log(JSON.stringify({ dryRun: true, ...plan }, null, 2)); process.exit(0); }
if (missing.length) { console.error(JSON.stringify({ code: 'CONFIGURATION_REQUIRED', names: missing })); process.exit(1); }
const base = new URL(process.env.CLIENT_OPS_WEBHOOK_URL);
if (base.protocol !== 'https:' || !/^\/rest\/\d+\/[^/]+\/$/.test(base.pathname)) throw new Error('INVALID_BITRIX_CONFIGURATION');
async function call(method, params = {}) {
  const response = await fetch(new URL(method + '.json', base), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(params), signal: AbortSignal.timeout(15000) });
  const payload = await response.json();
  if (!response.ok || payload.error) throw new Error(`BITRIX_METHOD_FAILED:${method}`);
  return payload.result;
}
try {
  const user = await call('user.current');
  if (String(user.ID) !== process.env.CLIENT_OPS_OWNER_ID) throw new Error('WRONG_BITRIX_IDENTITY');
  const unavailable = [];
  const scopes = await call('scope');
  let legacyTasksVerified = false;
  for (const name of plan.methodsRequired) {
    const result = await call('method.get', { name });
    if (result.isAvailable) continue;
    // The catalog can resolve the homonymous REST 3.0 task method while this
    // adapter uses the legacy /rest/... API with the documented `task` scope.
    if (['tasks.task.add', 'tasks.task.get'].includes(name) && scopes.includes('task')) {
      if (!legacyTasksVerified) {
        const fields = await call('tasks.task.getFields');
        if (!fields?.fields?.TITLE && !fields?.fields?.title) throw new Error('TASK_FIELDS_UNCONFIRMED');
        legacyTasksVerified = true;
      }
      continue;
    }
    unavailable.push(name);
  }
  if (unavailable.length) { console.error(JSON.stringify({ code: 'MISSING_METHOD_ACCESS', unavailable })); process.exit(1); }
  const registered = await call('imbot.v2.Bot.register', { fields: { ...plan.bot, botToken: process.env.CLIENT_OPS_BOT_TOKEN } });
  const botId = registered?.bot?.id || registered?.id;
  if (!botId) throw new Error('BOT_ID_UNCONFIRMED');
  for (const command of plan.commands) await call('imbot.v2.Command.register', { botId, botToken: process.env.CLIENT_OPS_BOT_TOKEN, fields: { command, hidden: true, common: false } });
  console.log(JSON.stringify({ ok: true, botId, commands: plan.commands, eventMode: 'fetch' }));
} catch (error) {
  console.error(JSON.stringify({ ok: false, code: /^[A-Z_:a-z.]+$/.test(error.message) ? error.message : 'SETUP_RESULT_UNKNOWN_CHECK_BOT_BEFORE_RETRY' })); process.exitCode = 1;
}
