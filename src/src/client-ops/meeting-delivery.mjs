import { createHmac } from 'node:crypto';
import { digest } from './engine.mjs';
import { parseTolkNative } from './tolk-native.mjs';

const fail = code => Object.assign(new Error(code), { code, knownFailure: true });
const email = value => String(value || '').trim().toLowerCase();
const validEmail = value => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value || '');
const uid = value => /^[1-9]\d*$/.test(String(value));
function mobile(value) { let digits = String(value || '').replace(/\D/g, ''); if (digits.length === 11 && digits[0] === '8') digits = '7' + digits.slice(1); return digits.length >= 10 && digits.length <= 15 ? digits : null; }
const phoneHash = (value, salt) => mobile(value) ? createHmac('sha256', salt).update(mobile(value)).digest('hex') : null;
export function safeStaff(user, salt) {
  return { id: String(user.ID), email: email(user.EMAIL), active: user.ACTIVE === true, type: user.USER_TYPE, name: [user.NAME, user.LAST_NAME].filter(Boolean).join(' '), phoneHashes: [...new Set([user.PERSONAL_MOBILE, user.WORK_PHONE].map(v => phoneHash(v, salt)).filter(Boolean))] };
}
export function safeTolkProfile(user, salt) {
  return { key: user.key, email: email(user.email), name: [user.firstname, user.surname].filter(Boolean).join(' '), phoneHash: phoneHash(user.mobilePhone, salt), blocked: user.disabled === true || user.removed === true || user.deletedBySelf === true || user.hidden === true };
}
export function resolveStaff(profile, users) {
  if (!profile || profile.blocked) return { state: 'blocked' };
  const active = users.filter(u => u.active && u.type === 'employee' && uid(u.id));
  const byEmail = validEmail(profile.email) ? active.filter(u => u.email === profile.email) : [];
  const byPhone = profile.phoneHash ? active.filter(u => u.phoneHashes.includes(profile.phoneHash)) : [];
  const candidates = [...new Set([...byEmail, ...byPhone].map(u => u.id))];
  if (candidates.length !== 1) return { state: candidates.length ? 'ambiguous' : 'unmatched' };
  const user = active.find(u => u.id === candidates[0]);
  return { state: 'matched', userId: user.id, basis: byEmail.some(u => u.id === user.id) ? 'exact_email' : 'exact_mobile', tolkUserKey: profile.key };
}
export function resolveMeetingIdentity(store, profile, users) {
  const override = store.get('meetingIdentityOverride', profile.key);
  if (!override) return resolveStaff(profile, users);
  const target = users.find(u => u.id === override.userId && u.active && u.type === 'employee');
  return !profile.blocked && target && validEmail(profile.email) && profile.email === override.sourceEmail && target.email === override.targetEmail ? { state: 'matched', userId: target.id, tolkUserKey: profile.key, basis: 'owner_confirmed_accounts' } : { state: 'override_needs_review' };
}
export function assignMeetingIdentity(engine, key, userId, actorId) {
  if (String(actorId) !== engine.ownerId) throw fail('ONLY_OWNER_CAN_LINK_IDENTITIES');
  const profile = engine.store.get('tolkProfile', key), directory = engine.store.get('staffDirectory', 'current');
  const target = directory?.users.find(u => u.id === String(userId) && u.active && u.type === 'employee');
  if (!profile || profile.blocked || !target || !validEmail(profile.email) || !validEmail(target.email)) throw fail('IDENTITY_PROFILES_REQUIRED');
  const override = { tolkUserKey: key, userId: target.id, sourceEmail: profile.email, targetEmail: target.email, approvedBy: engine.ownerId, approvedAt: engine.now() };
  engine.store.put('meetingIdentityOverride', key, override);
  engine.store.put('meetingIdentity', key, { ...resolveMeetingIdentity(engine.store, profile, directory.users), checkedAt: engine.now() });
  engine.audit('meeting.identity_confirmed', key, { userId: target.id, actorId: engine.ownerId }); return override;
}
export function attendees(recording) {
  return (recording?.participants || []).map(p => ({ tolkUserKey: !p.isAnonymous ? String(p.userInfo?.key || '') || null : null, anonymous: Boolean(p.isAnonymous), name: p.anonymousName || [p.userInfo?.firstname, p.userInfo?.surname].filter(Boolean).join(' ') }));
}
export async function refreshMeetingIdentities(store, b24, tolk, { salt, now = Date.now(), limit = 8 } = {}) {
  if (!salt) throw fail('IDENTITY_SALT_REQUIRED');
  let directory = store.get('staffDirectory', 'current');
  if (!directory || now - Date.parse(directory.checkedAt) > 3600_000) {
    const users = []; let last = 0;
    for (let page = 0; page < 30; page++) {
      const rows = await b24.call('user.get', { filter: { '>ID': last, ACTIVE: true, USER_TYPE: 'employee' }, select: ['ID', 'EMAIL', 'ACTIVE', 'NAME', 'LAST_NAME', 'USER_TYPE', 'PERSONAL_MOBILE', 'WORK_PHONE'], sort: 'ID', order: 'ASC', start: -1 });
      if (!Array.isArray(rows)) throw fail('STAFF_DIRECTORY_FORMAT_UNCONFIRMED');
      users.push(...rows.map(u => safeStaff(u, salt)));
      if (rows.length < 50) break;
      const next = Math.max(...rows.map(u => Number(u.ID)));
      if (!Number.isSafeInteger(next) || next <= last || page === 29) throw fail('STAFF_DIRECTORY_INCOMPLETE'); last = next;
    }
    directory = { users, checkedAt: new Date(now).toISOString() }; store.put('staffDirectory', 'current', directory);
  }
  const keys = new Set();
  // Read only recording metadata; no transcript is loaded.
  for (const source of store.sourceMetadata().filter(s => s.source === 'kontur_tolk')) {
    const recording = source.recording || store.tolkNative(source.id)?.recording;
    for (const p of attendees(recording)) if (p.tolkUserKey) keys.add(p.tolkUserKey);
  }
  let fetched = 0;
  for (const key of keys) {
    let profile = store.get('tolkProfile', key);
    if (!profile || now - Date.parse(profile.checkedAt) > 3600_000) {
      const lastProbe = store.get('tolkIdentityProbe', key);
      if (lastProbe?.retryAt && Date.parse(lastProbe.retryAt) > now) continue;
      if (fetched >= limit) continue;
      fetched++;
      try {
        const raw = await tolk.user(key);
        if (raw?.key !== key) throw fail('TOLK_PROFILE_ID_MISMATCH');
        profile = { ...safeTolkProfile(raw, salt), checkedAt: new Date(now).toISOString() }; store.put('tolkProfile', key, profile);
      } catch {
        store.put('meetingIdentity', key, { state: 'profile_unavailable', tolkUserKey: key, checkedAt: new Date(now).toISOString() });
        store.put('tolkIdentityProbe', key, { retryAt: new Date(now + 900_000).toISOString() }); continue;
      }
    }
    store.put('meetingIdentity', key, { ...resolveMeetingIdentity(store, profile, directory.users), checkedAt: new Date(now).toISOString() });
  }
  const matches = store.list('meetingIdentity');
  const result = { source: 'meeting-identities', state: 'verified_identifiers_only', matched: matches.filter(m => m.state === 'matched').length, unresolved: matches.filter(m => m.state !== 'matched').length, profilesFetched: fetched, checkedAt: new Date(now).toISOString() };
  store.put('sourceHealth', result.source, result); return result;
}
const text = value => String(value || '').replace(/\[/g, '［').replace(/\]/g, '］');
export function renderMeeting(meeting) {
  const lines = [`Итоги встречи «${text(meeting.title)}»`, new Intl.DateTimeFormat('ru-RU', { timeZone: 'Europe/Moscow', dateStyle: 'long', timeStyle: 'short' }).format(new Date(meeting.occurredAt)), ''];
  for (const section of meeting.protocolSections) {
    const c = section.content || {};
    if (c.title) lines.push(text(c.title));
    if (c.content || c.text) lines.push(text(c.content || c.text));
    for (const topic of c.topics || []) lines.push(`${text(topic.title)}: ${text(topic.content)}`);
    for (const task of c.tasks || []) lines.push(`• ${text(task.task)}${task.responsible ? ` — ${text(task.responsible)}` : ''}${task.deadline ? `; срок: ${text(task.deadline)}` : ''}`);
    lines.push('');
  }
  lines.push('Пересказ по темам');
  for (const section of meeting.summarySections) {
    const c = section.content || {}; lines.push(`${c.headline ? text(c.headline) + '\n' : ''}${text(c.summary || c.content || c.text)}`, '');
  }
  lines.push('Источник: готовый пересказ и протокол Контур.Толка. Поручения из протокола ещё не создают задачи в Б24: требуется ОК PM.');
  return lines.join('\n');
}
export function splitMeetingMessage(message, max = 16000) {
  const pieces = []; let rest = message;
  while (rest.length > max) { let at = rest.lastIndexOf('\n', max); if (at < max / 2) at = max; if (at > 0 && /[\uD800-\uDBFF]/.test(rest[at - 1])) at--; pieces.push(rest.slice(0, at)); rest = rest.slice(at); }
  if (rest) pieces.push(rest); return pieces.map((piece, i) => pieces.length > 1 ? `Часть ${i + 1}/${pieces.length}\n${piece}` : piece);
}
export function meetingForUser(store, meeting, userId) {
  const source = store.sourceMetadata(meeting.sourceId);
  if (!source || source.nativeMeetingId !== meeting.id || source.state !== 'native_meeting_ready_context_pending') return false;
  const actual = source.recording ? attendees(source.recording) : source.acl?.actualParticipants || [];
  return actual.some(p => !p.anonymous && p.tolkUserKey && store.get('meetingIdentity', p.tolkUserKey)?.state === 'matched' && store.get('meetingIdentity', p.tolkUserKey)?.userId === String(userId));
}
export function planMeetingDeliveries(engine, { since, now = Date.now() } = {}) {
  if (!since || !Number.isFinite(Date.parse(since))) throw fail('MEETING_DELIVERY_START_REQUIRED');
  let queued = 0;
  for (const meeting of engine.store.list('nativeMeeting')) {
    if (Date.parse(meeting.occurredAt) < Date.parse(since) || Date.parse(meeting.occurredAt) > now) continue;
    const source = engine.store.sourceMetadata(meeting.sourceId);
    if (source?.nativeMeetingId !== meeting.id) continue;
    const actual = source.recording ? attendees(source.recording) : source.acl?.actualParticipants || [];
    const recipients = new Set(actual.filter(p => !p.anonymous && p.tolkUserKey).map(p => engine.store.get('meetingIdentity', p.tolkUserKey)).filter(p => p?.state === 'matched').map(p => p.userId));
    for (const recipientId of recipients) {
      const id = 'meeting-auto:' + digest([meeting.sourceId, recipientId]);
      if (engine.store.get('outbox', id)) continue;
      engine.enqueue(id, { kind: 'meeting.notify', recipientId, meetingId: meeting.id, purpose: 'meeting_summary' }); queued++;
    }
  }
  return { queued };
}
export function processMeetingBotEvent(engine, event, { botId }) {
  return engine.store.transaction(() => {
    const id = String(event.eventId); if (!/^\d+$/.test(id)) throw fail('BOT_EVENT_ID_REQUIRED');
    if (engine.store.get('meetingBotReceipt', id)) return;
    const d = event.data || {}, actor = String(d.user?.id || '');
    if (String(d.bot?.id) !== String(botId) || d.chat?.type !== 'private' || !uid(actor) || String(d.message?.authorId) !== actor || d.user?.bot || d.user?.extranet || d.message?.isSystem || !['ONIMBOTV2COMMANDADD', 'ONIMBOTV2MESSAGEADD'].includes(event.type)) { engine.store.put('meetingBotReceipt', id, { ignored: true }); return; }
    const raw = d.command ? `/${String(d.command.command).replace(/^\//, '')} ${d.command.params || ''}` : d.message?.text || '';
    const [command, arg] = raw.trim().split(/\s+/);
    if (command === '/summary' && /^[a-f0-9]{64}$/.test(arg || '')) {
      const meeting = engine.store.get('nativeMeeting', arg);
      if (meeting && meetingForUser(engine.store, meeting, actor)) engine.enqueue(`meeting-view:${id}`, { kind: 'meeting.notify', recipientId: actor, meetingId: meeting.id, purpose: 'meeting_summary' });
      else engine.enqueue(`meeting-denied:${id}`, { kind: 'meeting.control', recipientId: actor, message: 'Итоги доступны только подтверждённым участникам этой встречи.' });
    } else {
      const meetings = engine.store.list('nativeMeeting').filter(m => meetingForUser(engine.store, m, actor)).sort((a, b) => String(b.occurredAt).localeCompare(String(a.occurredAt))).slice(0, 10);
      const message = meetings.length ? `Твои последние встречи:\n\n${meetings.map(m => `${text(m.title)}\n/summary ${m.id}`).join('\n\n')}` : 'Подтверждённых встреч пока нет. Сопоставление выполняется по почте или мобильному из профилей Толка и Б24; по одному имени итоги не отправляются.';
      engine.enqueue(`meeting-list:${id}`, { kind: 'meeting.control', recipientId: actor, message, keyboard: meetings.map(m => ({ TEXT: `Итоги: ${text(m.title).slice(0, 40)}`, COMMAND: 'summary', COMMAND_PARAMS: m.id })) });
    }
    engine.store.put('meetingBotReceipt', id, { processedAt: engine.now() });
  });
}
export async function pollMeetingBot(engine, api, options) {
  const offset = engine.store.get('cursor', 'meeting-bot')?.offset || 0, batch = await api.events(offset);
  if (!Array.isArray(batch?.events) || !Number.isInteger(batch.nextOffset) || batch.nextOffset < offset) throw fail('BOT_CURSOR_INVALID');
  for (const event of batch.events) processMeetingBotEvent(engine, event, options);
  engine.store.put('cursor', 'meeting-bot', { offset: batch.nextOffset });
}
export async function transportMeeting(store, api, tolk, effect, { salt, now = Date.now() } = {}) {
  if (effect.kind === 'meeting.control') return api.transport({ ...effect, kind: 'notify' });
  const meeting = store.get('nativeMeeting', effect.meetingId);
  if (!meeting || !meetingForUser(store, meeting, effect.recipientId)) throw fail('MEETING_ATTENDEE_NOT_VERIFIED');
  const source = store.sourceMetadata(meeting.sourceId);
  const actual = []; let skip = 0;
  while (true) {
    const page = await tolk.participants(source.sourceId, skip);
    if (!Array.isArray(page)) throw fail('TOLK_ATTENDANCE_UNCONFIRMED'); actual.push(...page);
    if (page.length < 100) break; skip += 100; if (skip > 10000) throw fail('TOLK_ATTENDANCE_INCOMPLETE');
  }
  const target = await api.call('user.get', { filter: { ID: Number(effect.recipientId) }, select: ['ID', 'EMAIL', 'ACTIVE', 'USER_TYPE', 'PERSONAL_MOBILE', 'WORK_PHONE'] });
  if (!Array.isArray(target) || target.length !== 1 || String(target[0].ID) !== String(effect.recipientId)) throw fail('STAFF_ID_UNCONFIRMED');
  const directory = store.get('staffDirectory', 'current');
  if (!directory || now - Date.parse(directory.checkedAt) > 3600_000) throw fail('STAFF_DIRECTORY_STALE');
  const users = directory.users.map(u => u.id === String(effect.recipientId) ? safeStaff(target[0], salt) : u);
  let verified = false;
  for (const p of actual.filter(p => !p.isAnonymous && p.userInfo?.key)) {
    if (store.get('meetingIdentity', p.userInfo.key)?.userId !== String(effect.recipientId)) continue;
    const raw = await tolk.user(p.userInfo.key);
    if (raw?.key !== p.userInfo.key) throw fail('TOLK_PROFILE_ID_MISMATCH');
    const profile = safeTolkProfile(raw, salt), match = resolveMeetingIdentity(store, profile, users);
    if (match.state === 'matched' && match.userId === String(effect.recipientId)) verified = true;
  }
  if (!verified) throw fail('MEETING_CURRENT_ATTENDANCE_OR_IDENTITY_CHANGED');
  const current = parseTolkNative(await tolk.artifacts(source.sourceId));
  if (current.state !== 'native_meeting_ready_context_pending' || digest([current.summarySections, current.protocolSections]) !== digest([meeting.summarySections, meeting.protocolSections])) throw fail('MEETING_NATIVE_RESULT_CHANGED_OR_HIDDEN');
  const chunks = splitMeetingMessage(renderMeeting(meeting)), messageIds = [];
  for (let i = 0; i < chunks.length; i++) {
    const key = `${effect.id}:${i}`, receipt = store.get('meetingMessageReceipt', key);
    if (receipt?.status === 'sent') { messageIds.push(receipt.messageId); continue; }
    if (receipt) throw fail('MEETING_SEND_RESULT_UNKNOWN');
    store.put('meetingMessageReceipt', key, { status: 'sending', meetingId: meeting.id, recipientId: String(effect.recipientId), contentHash: digest(chunks[i]), at: new Date(now).toISOString() });
    try {
      const result = await api.transport({ kind: 'notify', recipientId: effect.recipientId, message: chunks[i] });
      store.put('meetingMessageReceipt', key, { status: 'sent', messageId: result.id, recipientId: String(effect.recipientId), meetingId: meeting.id, at: new Date().toISOString() }); messageIds.push(result.id);
    } catch (error) {
      store.put('meetingMessageReceipt', key, { status: error.knownFailure ? 'failed' : 'unknown', code: error.code || 'MEETING_EXTERNAL_RESULT_UNKNOWN' }); throw error;
    }
  }
  store.put('meetingDelivery', effect.id, { meetingId: meeting.id, recipientId: String(effect.recipientId), verified: true, messageIds, completedAt: new Date().toISOString() });
  return { verified: true, id: messageIds.join(','), messageIds };
}
