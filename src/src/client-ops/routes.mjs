import { timingSafeEqual, randomUUID } from 'node:crypto';
import { WorkingCalendar } from './calendar.mjs';
import { openStore } from './store.mjs';
import { OperationsEngine, drainOutbox, recoverInterrupted } from './engine.mjs';
import { OpsBitrixAPI } from './bitrix.mjs';
import { pollBot } from './bot.mjs';
import { TokenVault, GoogleOAuth, GoogleReadAPI, collectGoogleMail, probeGoogleServices } from './google.mjs';
import { TolkReadAPI, collectTolk, collectDocumentChannel } from './sources.mjs';
import { OpenAIAnalysis, processSources, recoverAnalysis } from './analysis.mjs';
import { materializeNativeMeetings } from './tolk-native.mjs';
import { refreshMeetingIdentities, planMeetingDeliveries, pollMeetingBot, transportMeeting } from './meeting-delivery.mjs';
import { GoogleMailSender } from './mail-sender.mjs';
import { previewCRM, processCRM,previewConfirmedMail } from './crm-context.mjs';
import { collectAvailability, processCalendarRequests } from './availability.mjs';
import { processScheduling, collectJointAvailability, resolveParticipants } from './scheduling.mjs';
import {previewIncoming,processIncoming} from './incoming.mjs';
import {verifyChatWebhook,receiveChatUpdate} from './project-chat-ingress.mjs';

function equal(a, b) { const x = Buffer.from(a || ''), y = Buffer.from(b || ''); return x.length === y.length && timingSafeEqual(x, y); }

export async function mountClientOpsSafely(app, { env = process.env, api: injectedApi, now } = {}) {
  if (env.CLIENT_OPS_ENABLED !== 'true') return { stop: async () => {} };
  let store;
  try {
    if (env.CLIENT_OPS_INGRESS_TOKEN?.length < 32 || !env.CLIENT_OPS_INGRESS_TOKEN) throw new Error('INGRESS_TOKEN_REQUIRED');
    if (!env.CLIENT_OPS_DB_PATH || !env.CLIENT_OPS_OWNER_ID || !env.CLIENT_OPS_CALENDAR_JSON) throw new Error('CLIENT_OPS_CONFIGURATION_REQUIRED');
    if (env.CLIENT_OPS_MODE === 'live' && env.CLIENT_OPS_PERSISTENCE_CONFIRMED !== 'true') throw new Error('PERSISTENT_VOLUME_REQUIRED');
    if (!['observe', 'live'].includes(env.CLIENT_OPS_MODE)) throw new Error('CLIENT_OPS_MODE_REQUIRED');
    const calendar = new WorkingCalendar(JSON.parse(env.CLIENT_OPS_CALENDAR_JSON));
    store = await openStore(env.CLIENT_OPS_DB_PATH);
    const installation = store.get('installation', 'identity') || { id: randomUUID(), createdAt: new Date().toISOString() };
    store.put('installation', 'identity', installation);
    const processId = randomUUID();
    const engine = new OperationsEngine(store, { ownerId: env.CLIENT_OPS_OWNER_ID, calendar, now });
    const live = env.CLIENT_OPS_MODE === 'live';
    const api = injectedApi || (live ? new OpsBitrixAPI({ webhookUrl: env.CLIENT_OPS_WEBHOOK_URL, botId: env.CLIENT_OPS_BOT_ID, botToken: env.CLIENT_OPS_BOT_TOKEN }) : null);
    const meetingApi = live && env.CLIENT_OPS_MEETING_BOT_ID && env.CLIENT_OPS_MEETING_BOT_TOKEN ? new OpsBitrixAPI({ webhookUrl: env.CLIENT_OPS_WEBHOOK_URL, botId: env.CLIENT_OPS_MEETING_BOT_ID, botToken: env.CLIENT_OPS_MEETING_BOT_TOKEN }) : null;
    let googleOAuth = null, googleRead = null;
    if (env.CLIENT_OPS_GOOGLE_CLIENT_ID && env.CLIENT_OPS_GOOGLE_CLIENT_SECRET) {
      const vault = new TokenVault(store, env.CLIENT_OPS_TOKEN_ENCRYPTION_KEY);
      googleOAuth = new GoogleOAuth({ store, vault, ownerId: env.CLIENT_OPS_OWNER_ID, clientId: env.CLIENT_OPS_GOOGLE_CLIENT_ID, clientSecret: env.CLIENT_OPS_GOOGLE_CLIENT_SECRET, callbackUrl: env.CLIENT_OPS_GOOGLE_CALLBACK_URL, allowedEmails: String(env.CLIENT_OPS_GOOGLE_ALLOWED_EMAILS || '').split(',').map(s => s.trim()).filter(Boolean),mailboxEmails:String(env.CLIENT_OPS_GOOGLE_MAILBOX_EMAILS||'').split(',').map(s=>s.trim()).filter(Boolean) });
      googleRead = new GoogleReadAPI(googleOAuth);
    }
    const tolkRead = env.CLIENT_OPS_TOLK_TOKEN ? new TolkReadAPI({ baseUrl: env.CLIENT_OPS_TOLK_BASE_URL, token: env.CLIENT_OPS_TOLK_TOKEN }) : null;
    const analysis = env.CLIENT_OPS_OPENAI_API_KEY ? new OpenAIAnalysis({ apiKey: env.CLIENT_OPS_OPENAI_API_KEY, model: env.CLIENT_OPS_OPENAI_MODEL || 'gpt-6-luna' }) : null;
    recoverAnalysis(store);
    recoverInterrupted(engine);
    const authorize = (req, res, next) => {
      if (!equal(req.headers.authorization, `Bearer ${env.CLIENT_OPS_INGRESS_TOKEN}`)) return res.status(403).json({ ok: false, code: 'FORBIDDEN' });
      next();
    };
    app.get('/client-ops/health', (_req, res) => res.json({ ok: true, mode: env.CLIENT_OPS_MODE, liveConnected: Boolean(live && api) }));
    app.get('/client-ops/v1/status', authorize, (_req, res) => {
      res.set('cache-control', 'no-store').json({ ok: true, mode: env.CLIENT_OPS_MODE, installationId: installation.id, processId, sourceHealth: store.list('sourceHealth'), intake: store.sourceMetadata().reduce((counts, row) => { counts[row.state] = (counts[row.state] || 0) + 1; return counts; }, {}), pendingActions: store.list('action').filter(a => a.status === 'awaiting_approval').length, googleAccounts: store.list('googleAccount').length, nativeMeetings: store.count('nativeMeeting'), sourcePayloadBytes: store.sourcePayloadBytes(), meetingDelivery: { connected: Boolean(meetingApi), enabled: env.CLIENT_OPS_MEETING_DELIVERY_ENABLED === 'true', completed: store.count('meetingDelivery'), matchedIdentities: store.list('meetingIdentity').filter(i => i.state === 'matched').length }, analysis: { connected: Boolean(analysis), records: store.count('sourceAnalysis'), budget: store.get('modelBudgetTotal', 'all') || { reserved: 0, calls: 0 }, budgetMigration: store.get('modelBudgetMigration','usage-v1'), externalActionsEnabled: env.CLIENT_OPS_CRM_MODE === 'apply' }, crm: { mode: env.CLIENT_OPS_CRM_MODE === 'apply' ? 'apply' : 'preview', contexts: store.count('crmContext'), updates: store.list('crmUpdate').reduce((counts,row)=>{counts[row.state]=(counts[row.state]||0)+1;return counts;},{}), jobs: store.list('crmJob').reduce((counts,row)=>{counts[row.state]=(counts[row.state]||0)+1;return counts;},{}) }, rpaUsed: false });
    });
    app.get('/client-ops/v1/crm/queue', authorize, (_req,res)=>res.set('cache-control','no-store').json({ok:true,jobs:store.list('crmJob').slice(-30),previews:store.list('crmPreview').slice(-30)}));
    for(const channel of ['telegram','max'])app.post(`/client-ops/webhooks/${channel}`,(req,res)=>{
      const expected=env[channel==='telegram'?'CLIENT_OPS_TELEGRAM_WEBHOOK_SECRET':'CLIENT_OPS_MAX_WEBHOOK_SECRET'];
      const header=channel==='telegram'?'x-telegram-bot-api-secret-token':'x-max-bot-api-secret';
      if(!verifyChatWebhook(channel,req.headers[header],expected))return res.status(403).json({ok:false,code:'FORBIDDEN'});
      try{if(Buffer.byteLength(JSON.stringify(req.body||{}))>256000)return res.status(413).json({ok:false,code:'CHAT_EVENT_TOO_LARGE'});const result=receiveChatUpdate(store,channel,req.body);res.json({ok:true,state:result.state});}
      catch(error){res.status(400).json({ok:false,code:error.code||'CHAT_EVENT_INVALID'});}
    });
    app.get('/client-ops/v1/tenders/queue',authorize,(_req,res)=>res.set('cache-control','no-store').json({ok:true,notices:store.list('tenderNotice'),candidates:store.list('tenderCandidate'),documentReviewEnabled:false}));
    app.get('/client-ops/v1/incoming/queue',authorize,(_req,res)=>res.set('cache-control','no-store').json({ok:true,mode:env.CLIENT_OPS_INTAKE_MODE==='apply'?'apply':'preview',since:env.CLIENT_OPS_INTAKE_SINCE||null,jobs:store.list('incomingJob').slice(-40),operations:store.list('incomingOperation'),qualifications:store.list('incomingQualification').map(q=>({sourceId:q.sourceId,dealId:q.dealId,missing:q.qualification.missing.map(x=>x.kind)}))}));
    app.post('/client-ops/v1/incoming/preview',authorize,async(req,res)=>{
      try{if(!live||!api||!googleRead)throw Error('INCOMING_CONNECTIONS_REQUIRED');const result=await previewIncoming(store,api,googleRead,String(req.body?.sourceId||''),{since:env.CLIENT_OPS_INTAKE_SINCE,ownerId:engine.ownerId});res.set('cache-control','no-store').json({ok:true,result});}
      catch(error){res.status(400).json({ok:false,code:error.code||'INCOMING_PREVIEW_FAILED'});}
    });
    app.get('/client-ops/v1/intake/diagnostics',authorize,(_req,res)=>{
      const day=new Date().toISOString().slice(0,10),metadata=store.sourceMetadata().filter(s=>s.source==='gmail');
      res.set('cache-control','no-store').json({ok:true,day,budget:store.get('modelBudget',day),lifetime:store.get('modelBudgetTotal','all'),accounts:store.list('googleAccount'),sources:metadata.map(s=>({id:s.id,version:s.sourceVersion,state:s.state,analysisId:s.analysisId,holdCode:s.holdCode,observedAt:s.observedAt,bytes:s.serializedBytes})),recentAnalyses:store.list('sourceAnalysis').filter(a=>a.sourceId&&!a.sourceId.startsWith('tolk:')).map(a=>({id:a.id,sourceId:a.sourceId,version:a.version,category:a.value.category,requiresContext:a.value.requiresContext,usage:a.usage}))});
    });
    app.post('/client-ops/v1/crm/preview', authorize, async(req,res)=>{
      try {if(!live||!api)throw Error('LIVE_CRM_READ_REQUIRED');const result=await (req.body?.kind==='mail_confirmation'?previewConfirmedMail:previewCRM)(store,api,String(req.body?.sourceId||''));res.set('cache-control','no-store').json({ok:true,result});}
      catch(error){res.status(400).json({ok:false,code:error.code||'CRM_PREVIEW_FAILED'});}
    });
    app.post('/client-ops/v1/google/probe', authorize, async (req, res) => {
      try {
        const account = String(req.body?.account || '').trim().toLowerCase();
        if (!googleRead || !store.get('googleAccount', account)) throw new Error('GOOGLE_ACCOUNT_NOT_CONNECTED');
        const result = await probeGoogleServices(googleRead, account);
        for (const [source, health] of Object.entries(result)) store.put('sourceHealth', `${source}:${account}`, { source: `${source}:${account}`, ...health, checkedAt: new Date().toISOString() });
        res.json({ ok: true, result });
      } catch (error) { res.status(400).json({ ok: false, code: /^[A-Z_]+$/.test(error.message) ? error.message : 'GOOGLE_PROBE_FAILED' }); }
    });
    app.post('/client-ops/v1/google/availability',authorize,async(req,res)=>{
      try{const account=String(req.body?.account||'').trim().toLowerCase();if(!googleRead||!store.get('googleAccount',account))throw Error('GOOGLE_ACCOUNT_NOT_CONNECTED');const result=await collectAvailability(googleRead,account,calendar);res.set('cache-control','no-store').json({ok:true,result});}
      catch(error){res.status(400).json({ok:false,code:/^[A-Z_]+$/.test(error.message)?error.message:'CALENDAR_READ_FAILED'});}
    });
    app.post('/client-ops/v1/google/joint-availability',authorize,async(req,res)=>{
      try{if(!googleRead)throw Error('GOOGLE_ACCOUNT_NOT_CONNECTED');const people=resolveParticipants(engine,engine.ownerId,String(req.body?.participants||'только я')),account=people[0].email;const result=await collectJointAvailability(googleRead,account,people,calendar);res.set('cache-control','no-store').json({ok:true,result,people});}
      catch(error){res.status(400).json({ok:false,code:/^[A-Z_]+$/.test(error.message)?error.message:'CALENDAR_READ_FAILED',unavailable:error.calendarIds});}
    });
    app.get('/client-ops/v1/calendar/jobs',authorize,(_req,res)=>res.set('cache-control','no-store').json({ok:true,jobs:store.list('calendarJob').slice(-30),drafts:store.list('bookingDraft').slice(-15)}));
    app.post('/client-ops/v1/google/sender/probe', authorize, async (req, res) => {
      try {
        if (!googleOAuth || !googleRead) throw new Error('GOOGLE_CONFIGURATION_REQUIRED');
        const account = String(req.body?.account || '').trim().toLowerCase();
        const result = await new GoogleMailSender(googleOAuth, googleRead, store).probe(account);
        res.json({ ok: true, result });
      } catch (error) { res.status(400).json({ ok: false, code: /^[A-Z_]+$/.test(error.message) ? error.message : 'SENDER_PROBE_FAILED' }); }
    });
    app.get('/client-ops/v1/analysis/diagnostics', authorize, (_req, res) => {
      res.set('cache-control', 'no-store').json({ ok: true, accepted: store.count('sourceAnalysis'), rejected: store.list('rejectedAnalysis').map(row => ({ id: row.id, code: row.code, diagnostics: row.diagnostics })), held: store.sourceMetadata().filter(row => row.state === 'analysis_held').reduce((counts, row) => { counts[row.holdCode] = (counts[row.holdCode] || 0) + 1; return counts; }, {}) });
    });
    app.get('/client-ops/oauth/google/callback', async (req, res) => {
      res.set({ 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'content-security-policy': "default-src 'none'; frame-ancestors 'none'" });
      try {
        if (!googleOAuth) throw new Error('GOOGLE_CONFIGURATION_REQUIRED');
        const result = await googleOAuth.complete(req.query.state, req.query.code || '', Boolean(req.query.error));
        engine.enqueue(`google-connected:${result.account}:${Date.now()}`, { kind: 'notify', recipientId: engine.ownerId, message: `Google ${result.account}: отдельное серверное подключение подтверждено. Права чтения будут проверены сборщиком. Отправка клиентам ещё не включена.` });
        res.type('text/plain').send('Аккаунт Google подключён к серверу OSMI. Можно закрыть вкладку. Результат проверки придёт в личный бот Б24.');
      } catch (error) { res.status(400).type('text/plain').send(/^[A-Z_]+$/.test(error.message) ? error.message : 'GOOGLE_AUTHORIZATION_FAILED'); }
    });
    app.post('/client-ops/v1/events', authorize, (req, res) => {
      try {
        const { type, event } = req.body || {};
        if (!event || !['incoming', 'response', 'promise'].includes(type)) throw new Error('EVENT_TYPE_REQUIRED');
        if (type === 'incoming' && typeof event.requiresAction !== 'boolean') throw new Error('REQUIRES_ACTION_BOOLEAN');
        const result = type === 'incoming' ? engine.incoming(event) : type === 'response' ? engine.observedResponse(event) : engine.promise(event);
        res.json({ ok: true, result });
      } catch (error) { res.status(400).json({ ok: false, code: /^[A-Z_]+$/.test(error.message) ? error.message : 'INVALID_EVENT' }); }
    });
    app.post('/client-ops/v1/proposals', authorize, (req, res) => {
      try { res.json({ ok: true, result: engine.proposeAction(req.body || {}) }); }
      catch (error) { res.status(400).json({ ok: false, code: /^[A-Z_]+$/.test(error.message) ? error.message : 'INVALID_PROPOSAL' }); }
    });
    let running = null, stopping = false;
    const once = async () => {
      if (stopping || running) return;
      running = (async () => {
        try {
          const compacted = store.compactSources();
          if (compacted.checked) store.put('sourceHealth', 'source-storage', { source: 'source-storage', state: 'lossless_transcript_compression', ...compacted, totalSavedBytes: store.get('storageCompaction', 'tolk')?.savedBytes || 0, checkedAt: new Date().toISOString() });
        } catch { store.put('sourceHealth', 'source-storage', { source: 'source-storage', state: 'held', code: 'CHECK_SOURCE_STORAGE_INTEGRITY', checkedAt: new Date().toISOString() }); }
        if (live) {
          try {
            await pollBot(engine, api, { botId: env.CLIENT_OPS_BOT_ID, live, googleOAuth });
            store.put('sourceHealth', 'work-bot', { source: 'work-bot', state: 'active', checkedAt: new Date().toISOString() });
          } catch {
            store.put('sourceHealth', 'work-bot', { source: 'work-bot', state: 'error', checkedAt: new Date().toISOString(), code: 'CHECK_BOT_ACCESS_AND_EVENT_COVERAGE' });
          }
        }
        if (live && meetingApi && tolkRead) {
          try {
            await refreshMeetingIdentities(store, api, tolkRead, { salt: env.CLIENT_OPS_TOKEN_ENCRYPTION_KEY });
            await pollMeetingBot(engine, meetingApi, { botId: env.CLIENT_OPS_MEETING_BOT_ID });
            if (env.CLIENT_OPS_MEETING_DELIVERY_ENABLED === 'true') planMeetingDeliveries(engine, { since: env.CLIENT_OPS_MEETING_DELIVERY_SINCE });
            store.put('sourceHealth', 'meeting-bot', { source: 'meeting-bot', state: 'attendee_only_delivery_active', checkedAt: new Date().toISOString() });
          } catch { store.put('sourceHealth', 'meeting-bot', { source: 'meeting-bot', state: 'error', code: 'CHECK_MEETING_IDENTITIES_OR_ACCESS', checkedAt: new Date().toISOString() }); }
        }
        engine.tick();
        if(live&&googleRead)await processCalendarRequests(engine,googleRead);
        if(live&&googleRead)await processScheduling(engine,googleRead,tolkRead);
        if (live) await drainOutbox(engine, effect => effect.kind?.startsWith('meeting.') ? (meetingApi && tolkRead ? transportMeeting(store, meetingApi, tolkRead, effect, { salt: env.CLIENT_OPS_TOKEN_ENCRYPTION_KEY }) : Promise.reject(Object.assign(Error('MEETING_ADAPTER_NOT_CONNECTED'), { knownFailure: true, code: 'MEETING_ADAPTER_NOT_CONNECTED' }))) : api.transport(effect));
        if (live && googleRead) for (const account of store.list('googleAccount')) {
          const last = store.get('sourceHealth', 'gmail:' + account.id);
          if (last && Date.now() - Date.parse(last.checkedAt) < 60_000) continue;
          try {
            const result = await collectGoogleMail(store, googleRead, account.id);
            store.put('sourceHealth', 'gmail:' + account.id, { source: 'gmail:' + account.id, ...result, checkedAt: new Date().toISOString() });
          } catch {
            store.put('sourceHealth', 'gmail:' + account.id, { source: 'gmail:' + account.id, state: 'error', checkedAt: new Date().toISOString(), code: 'CHECK_DIRECT_GOOGLE_ACCESS' });
          }
        }
        const readers = [
          ...(live && tolkRead ? [['kontur-tolk', () => collectTolk(store, tolkRead)]] : []),
          ...(live && env.CLIENT_OPS_DOCUMENT_SOURCE_ENABLED === 'true' ? [['b24-documents', () => collectDocumentChannel(store, api)]] : [])
        ];
        for (const [source, collect] of readers) {
          const last = store.get('sourceHealth', source);
          if (last && Date.now() - Date.parse(last.checkedAt) < 900_000) continue;
          try { store.put('sourceHealth', source, { source, ...await collect(), checkedAt: new Date().toISOString() }); }
          catch { store.put('sourceHealth', source, { source, state: 'error', checkedAt: new Date().toISOString(), code: 'CHECK_SOURCE_ACCESS_OR_CURSOR' }); }
        }
        if (live) materializeNativeMeetings(store);
        if (live && analysis && env.CLIENT_OPS_ANALYSIS_ENABLED === 'true') await processSources(store, analysis, { dailyTokens: Number(env.CLIENT_OPS_ANALYSIS_DAILY_TOKENS || 100_000), lifetimeTokens: Number(env.CLIENT_OPS_ANALYSIS_LIFETIME_TOKENS || 500_000) });
        if (live && api) await processCRM(engine,api,{apply:env.CLIENT_OPS_CRM_MODE==='apply'});
        if(live&&api&&googleRead&&env.CLIENT_OPS_INTAKE_ENABLED==='true')await processIncoming(engine,api,googleRead,{since:env.CLIENT_OPS_INTAKE_SINCE,apply:env.CLIENT_OPS_INTAKE_MODE==='apply'});
      })().catch(() => { console.error(JSON.stringify({ event: 'client_ops.cycle_failed', code: 'CHECK_ACCESS_OR_PENDING_ACTIONS' })); }).finally(() => { running = null; });
      await running;
    };
    const timer = setInterval(once, 30_000); timer.unref();
    console.log(JSON.stringify({ event: 'client_ops.started', mode: env.CLIENT_OPS_MODE }));
    return { engine, once, stop: async () => { stopping = true; clearInterval(timer); await running; store.close(); } };
  } catch (error) {
    store?.close();
    console.error(JSON.stringify({ event: 'client_ops.configuration_error', code: /^[A-Z_]+$/.test(error.message) ? error.message : 'CONFIGURATION_INVALID' }));
    return { stop: async () => {} };
  }
}
