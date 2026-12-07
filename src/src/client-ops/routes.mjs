import { timingSafeEqual } from 'node:crypto';
import { WorkingCalendar } from './calendar.mjs';
import { openStore } from './store.mjs';
import { OperationsEngine, drainOutbox, recoverInterrupted } from './engine.mjs';
import { OpsBitrixAPI } from './bitrix.mjs';
import { pollBot } from './bot.mjs';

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
    const engine = new OperationsEngine(store, { ownerId: env.CLIENT_OPS_OWNER_ID, calendar, now });
    const live = env.CLIENT_OPS_MODE === 'live';
    const api = injectedApi || (live ? new OpsBitrixAPI({ webhookUrl: env.CLIENT_OPS_WEBHOOK_URL, botId: env.CLIENT_OPS_BOT_ID, botToken: env.CLIENT_OPS_BOT_TOKEN }) : null);
    recoverInterrupted(engine);
    const authorize = (req, res, next) => {
      if (!equal(req.headers.authorization, `Bearer ${env.CLIENT_OPS_INGRESS_TOKEN}`)) return res.status(403).json({ ok: false, code: 'FORBIDDEN' });
      next();
    };
    app.get('/client-ops/health', (_req, res) => res.json({ ok: true, mode: env.CLIENT_OPS_MODE, liveConnected: Boolean(live && api) }));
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
        if (live) await pollBot(engine, api, { botId: env.CLIENT_OPS_BOT_ID, live });
        engine.tick();
        if (live) await drainOutbox(engine, effect => api.transport(effect));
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
