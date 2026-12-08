import { randomBytes } from 'node:crypto';
const fail = code => Object.assign(new Error(code), { code, knownFailure: true });
const email = value => String(value || '').trim().toLowerCase();
const address = value => { const raw = String(value || '').trim(), match = raw.match(/^[^<>]*<([^<>]+)>\s*$/); return email(match ? match[1] : raw); };
const mailbox = value => /^[^\s@<>\r\n]+@[^\s@<>\r\n]+\.[^\s@<>\r\n]+$/.test(value || '');
export const APPROVED_FROM = 'info@osmi-it.ru';
export function senderProbeMime(account, messageId) {
  if (!mailbox(account) || !/^<osmi-sender-probe-[a-f0-9]{32}@osmi-it\.ru>$/.test(messageId)) throw fail('SENDER_PROBE_TARGET_INVALID');
  const subject = '=?UTF-8?B?' + Buffer.from('OSMI — проверка отправителя').toString('base64') + '?=';
  return [`From: OSMI <${APPROVED_FROM}>`, `To: <${account}>`, `Subject: ${subject}`, `Message-ID: ${messageId}`, 'MIME-Version: 1.0', 'Content-Type: text/plain; charset=UTF-8', 'Content-Transfer-Encoding: base64', '', Buffer.from('Техническая проверка автономного сервера OSMI: отправка от info@osmi-it.ru на собственный подключённый ящик. Клиентам это письмо не отправлялось.').toString('base64')].join('\r\n');
}
export class GoogleMailSender {
  constructor(oauth, read, store, { fetchImpl = fetch } = {}) { Object.assign(this, { oauth, read, store, fetch: fetchImpl }); }
  async sendProbe(account, raw) {
    const token = await this.oauth.accessToken(account);
    let response;
    try { response = await this.fetch('https://www.googleapis.com/gmail/v1/users/me/messages/send', { method: 'POST', redirect: 'error', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ raw: Buffer.from(raw).toString('base64url') }), signal: AbortSignal.timeout(20_000) }); }
    catch { throw Object.assign(Error('GMAIL_SEND_RESULT_UNKNOWN'), { code: 'GMAIL_SEND_RESULT_UNKNOWN' }); }
    if (!response.ok) throw fail(response.status === 401 || response.status === 403 ? 'GMAIL_SEND_ACCESS_REQUIRED' : 'GMAIL_SEND_REJECTED');
    const result = await response.json();
    if (!result.id) throw Object.assign(Error('GMAIL_SEND_RESULT_UNKNOWN'), { code: 'GMAIL_SEND_RESULT_UNKNOWN' });
    return result;
  }
  async probe(account, { now = Date.now() } = {}) {
    account = email(account);
    const connected = this.store.get('googleAccount', account);
    if (!connected || !mailbox(account)) throw fail('GOOGLE_ACCOUNT_NOT_CONNECTED');
    const key = account + ':' + APPROVED_FROM;
    let saved = this.store.get('senderProbe', key);
    if (!saved) {
      const messageId = `<osmi-sender-probe-${randomBytes(16).toString('hex')}@osmi-it.ru>`;
      saved = { account, sender: APPROVED_FROM, messageId, state: 'sending', startedAt: new Date(now).toISOString() };
      this.store.put('senderProbe', key, saved);
      try {
        const result = await this.sendProbe(account, senderProbeMime(account, messageId));
        saved = { ...saved, state: 'sent_verification_pending', gmailMessageId: result.id, threadId: result.threadId }; this.store.put('senderProbe', key, saved);
      } catch (error) {
        saved = { ...saved, state: error.knownFailure ? 'failed' : 'unknown', code: error.code || 'GMAIL_SEND_RESULT_UNKNOWN' }; this.store.put('senderProbe', key, saved);
        this.store.put('sourceHealth', 'gmail-sender:' + account, { source: 'gmail-sender:' + account, state: saved.state, code: saved.code, checkedAt: new Date(now).toISOString() });
        return { state: saved.state, code: saved.code, senderVerified: false };
      }
    }
    if (['unknown', 'sending'].includes(saved.state)) {
      // A search reconciles an interrupted call; it never sends another message.
      const found = await this.read.messages(account, `in:sent rfc822msgid:${saved.messageId.slice(1, -1)}`);
      if (found.messages?.length === 1) { saved = { ...saved, state: 'sent_verification_pending', gmailMessageId: found.messages[0].id }; this.store.put('senderProbe', key, saved); }
      else return { state: 'unknown', senderVerified: false, code: 'RECONCILE_SEND_BEFORE_RETRY' };
    }
    if (saved.state === 'failed') return { state: saved.state, code: saved.code, senderVerified: false };
    const message = await this.read.message(account, saved.gmailMessageId);
    if (message.id !== saved.gmailMessageId) throw fail('SENDER_PROBE_MESSAGE_ID_MISMATCH');
    const headers = message.payload?.headers || [], from = headers.filter(h => h.name?.toLowerCase() === 'from'), to = headers.filter(h => h.name?.toLowerCase() === 'to');
    const verified = from.length === 1 && to.length === 1 && address(from[0].value) === APPROVED_FROM && address(to[0].value) === account && (message.labelIds || []).includes('SENT');
    const result = { state: verified ? 'sender_verified' : 'sender_alias_not_confirmed', senderVerified: verified, sender: APPROVED_FROM, gmailMessageId: message.id, checkedAt: new Date(now).toISOString() };
    this.store.put('senderProbe', key, { ...saved, ...result });
    this.store.put('googleAccount', account, { ...this.store.get('googleAccount', account), senderVerified: verified, senderVerifiedAt: verified ? saved.startedAt : null, approvedSender: verified ? APPROVED_FROM : null });
    this.store.put('sourceHealth', 'gmail-sender:' + account, { source: 'gmail-sender:' + account, state: result.state, checkedAt: result.checkedAt });
    return result;
  }
}
