import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import {registerMailCopy,indexMailCopies} from './mail-identity.mjs';

const fail = code => Object.assign(new Error(code), { code, knownFailure: true });
const hash = value => createHash('sha256').update(value).digest('hex');
const email = value => String(value || '').trim().toLowerCase();
export const GOOGLE_SCOPES = ['openid', 'email', 'https://www.googleapis.com/auth/gmail.readonly', 'https://www.googleapis.com/auth/gmail.send', 'https://www.googleapis.com/auth/calendar.events', 'https://www.googleapis.com/auth/calendar.events.freebusy', 'https://www.googleapis.com/auth/drive.readonly'];
export const GOOGLE_MAIL_SCOPES = GOOGLE_SCOPES.filter(s=>!s.includes('/calendar.')&&!s.includes('/drive.'));

export class TokenVault {
  constructor(store, key) {
    this.store = store; this.key = Buffer.from(key || '', 'base64');
    if (this.key.length !== 32) throw fail('TOKEN_ENCRYPTION_KEY_REQUIRED');
  }
  save(id, value) {
    const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', this.key, iv);
    cipher.setAAD(Buffer.from(id));
    const data = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
    this.store.put('credential', id, { iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), data: data.toString('base64') });
  }
  read(id) {
    const row = this.store.get('credential', id); if (!row) return null;
    try {
      const decipher = createDecipheriv('aes-256-gcm', this.key, Buffer.from(row.iv, 'base64'));
      decipher.setAAD(Buffer.from(id)); decipher.setAuthTag(Buffer.from(row.tag, 'base64'));
      return JSON.parse(Buffer.concat([decipher.update(Buffer.from(row.data, 'base64')), decipher.final()]).toString('utf8'));
    } catch { throw fail('TOKEN_DECRYPTION_FAILED'); }
  }
}

export class GoogleOAuth {
  constructor({ store, vault, ownerId, clientId, clientSecret, callbackUrl, allowedEmails, mailboxEmails = [], fetchImpl = fetch, now = () => Date.now() }) {
    Object.assign(this, { store, vault, ownerId: String(ownerId), clientId, clientSecret, callbackUrl, fetch: fetchImpl, now });
    this.allowed = new Set((allowedEmails || []).map(email));
    this.mailboxes=new Set(mailboxEmails.map(email));
    if([...this.mailboxes].some(a=>!this.allowed.has(a)))throw fail('GOOGLE_MAILBOX_POLICY_INVALID');
    const url = new URL(callbackUrl);
    if (url.protocol !== 'https:' || url.search || url.hash || !clientId || !clientSecret || !this.allowed.size) throw fail('GOOGLE_CONFIGURATION_REQUIRED');
  }
  begin(actorId, requestedEmail) {
    const account = email(requestedEmail);
    if (String(actorId) !== this.ownerId) throw fail('ONLY_OWNER_CAN_CONNECT_ACCOUNT');
    if (!this.allowed.has(account)) throw fail('GOOGLE_ACCOUNT_NOT_ALLOWED');
    const state = randomBytes(32).toString('base64url'), verifier = randomBytes(48).toString('base64url');
    const id = 'google-state:' + hash(state);
    this.vault.save(id, { verifier });
    const scopes=this.mailboxes.has(account)?GOOGLE_MAIL_SCOPES:GOOGLE_SCOPES;
    this.store.put('oauthState', hash(state), { requestedEmail: account, actorId: this.ownerId, scopes, expiresAt: this.now() + 600_000, used: false });
    const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
    url.search = new URLSearchParams({ client_id: this.clientId, redirect_uri: this.callbackUrl, response_type: 'code', scope: scopes.join(' '), access_type: 'offline', prompt: 'consent', state, login_hint: account, code_challenge_method: 'S256', code_challenge: createHash('sha256').update(verifier).digest('base64url') }).toString();
    return url.href;
  }
  async tokenRequest(values) {
    const response = await this.fetch('https://oauth2.googleapis.com/token', { method: 'POST', redirect: 'error', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ client_id: this.clientId, client_secret: this.clientSecret, ...values }), signal: AbortSignal.timeout(20_000) });
    if (!response.ok) throw fail('GOOGLE_TOKEN_REQUEST_FAILED');
    const body = await response.json();
    if (!body.access_token || !Number.isFinite(body.expires_in) || body.expires_in <= 0) throw fail('GOOGLE_TOKEN_RESULT_INVALID');
    return body;
  }
  async complete(state, code, denied = false) {
    if (typeof state !== 'string' || state.length > 200 || typeof code !== 'string' || code.length > 4096) throw fail('OAUTH_CALLBACK_INVALID');
    const key = hash(state), saved = this.store.get('oauthState', key);
    if (!saved || saved.used || saved.expiresAt < this.now() || saved.actorId !== this.ownerId) throw fail('OAUTH_STATE_INVALID_OR_EXPIRED');
    this.store.transaction(() => {
      const current = this.store.get('oauthState', key);
      if (current.used) throw fail('OAUTH_STATE_ALREADY_USED');
      this.store.put('oauthState', key, { ...current, used: true });
    });
    if (denied || !code) throw fail('GOOGLE_CONSENT_NOT_GRANTED');
    const secret = this.vault.read('google-state:' + key);
    const tokens = await this.tokenRequest({ grant_type: 'authorization_code', code, redirect_uri: this.callbackUrl, code_verifier: secret.verifier });
    const response = await this.fetch('https://openidconnect.googleapis.com/v1/userinfo', { redirect: 'error', headers: { authorization: `Bearer ${tokens.access_token}` }, signal: AbortSignal.timeout(15_000) });
    if (!response.ok) throw fail('GOOGLE_IDENTITY_UNCONFIRMED');
    const identity = await response.json(), account = email(identity.email);
    if (identity.email_verified !== true || account !== saved.requestedEmail || !this.allowed.has(account)) throw fail('GOOGLE_IDENTITY_MISMATCH');
    const prior = this.vault.read('google:' + account), refreshToken = tokens.refresh_token || prior?.refreshToken;
    if (!refreshToken) throw fail('GOOGLE_OFFLINE_ACCESS_REQUIRED');
    const granted = new Set(String(tokens.scope || '').split(' '));
    if (!(saved.scopes||GOOGLE_SCOPES).filter(s => !['openid', 'email'].includes(s)).every(s => granted.has(s))) throw fail('GOOGLE_PARTIAL_CONSENT');
    this.vault.save('google:' + account, { accessToken: tokens.access_token, refreshToken, expiresAt: this.now() + tokens.expires_in * 1000 });
    this.store.put('googleAccount', account, { id: account, actorId:this.ownerId, calendarEnabled:!this.mailboxes.has(account), purpose:this.mailboxes.has(account)?'sales_mailbox':'personal_workspace', connectedAt: new Date(this.now()).toISOString(), scopes: [...granted], state: 'connected_read_only', senderVerified: false });
    return { account, state: 'connected_read_only' };
  }
  async accessToken(account) {
    account = email(account);
    if (!this.allowed.has(account)) throw fail('GOOGLE_ACCOUNT_NOT_ALLOWED');
    const saved = this.vault.read('google:' + account);
    if (!saved) throw fail('GOOGLE_ACCOUNT_NOT_CONNECTED');
    if (saved.expiresAt > this.now() + 60_000) return saved.accessToken;
    const next = await this.tokenRequest({ grant_type: 'refresh_token', refresh_token: saved.refreshToken });
    this.vault.save('google:' + account, { accessToken: next.access_token, refreshToken: next.refresh_token || saved.refreshToken, expiresAt: this.now() + next.expires_in * 1000 });
    return next.access_token;
  }
}

export class GoogleReadAPI {
  constructor(oauth, { fetchImpl = fetch } = {}) { this.oauth = oauth; this.fetch = fetchImpl; }
  async get(account, url) {
    const target = new URL(url);
    if (target.origin !== 'https://www.googleapis.com' || !/^\/(gmail\/v1\/users\/me\/|calendar\/v3\/|drive\/v3\/)/.test(target.pathname)) throw fail('GOOGLE_API_TARGET_FORBIDDEN');
    const response = await this.fetch(target.href, { redirect: 'error', headers: { authorization: `Bearer ${await this.oauth.accessToken(account)}` }, signal: AbortSignal.timeout(20_000) });
    if (!response.ok) throw fail(response.status === 401 || response.status === 403 ? 'GOOGLE_ACCESS_REQUIRED' : 'GOOGLE_READ_FAILED');
    return response.json();
  }
  messages(account, query, pageToken) {
    const q = new URLSearchParams({ maxResults: '50', q: query }); if (pageToken) q.set('pageToken', pageToken);
    return this.get(account, 'https://www.googleapis.com/gmail/v1/users/me/messages?' + q);
  }
  message(account, messageId) { return this.get(account, `https://www.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(messageId)}?format=full`); }
  thread(account, threadId) { return this.get(account, `https://www.googleapis.com/gmail/v1/users/me/threads/${encodeURIComponent(threadId)}?format=full`); }
  events(account, calendarId, timeMin, timeMax, pageToken) {
    const q = new URLSearchParams({ timeMin, timeMax, singleEvents: 'true', maxResults: '250', orderBy: 'startTime' }); if (pageToken) q.set('pageToken', pageToken);
    return this.get(account, `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events?${q}`);
  }
  async freebusy(account,timeMin,timeMax,calendarIds=['primary']){
    if(!Array.isArray(calendarIds)||!calendarIds.length||calendarIds.length>50||calendarIds.some(id=>typeof id!=='string'||id.length>254||!id))throw fail('CALENDAR_IDS_REQUIRED');
    const response=await this.fetch('https://www.googleapis.com/calendar/v3/freeBusy',{method:'POST',redirect:'error',headers:{authorization:`Bearer ${await this.oauth.accessToken(account)}`,'content-type':'application/json'},body:JSON.stringify({timeMin,timeMax,timeZone:'Europe/Moscow',items:[...new Set(calendarIds)].map(id=>({id}))}),signal:AbortSignal.timeout(20000)});
    if(!response.ok)throw fail(response.status===401||response.status===403?'GOOGLE_ACCESS_REQUIRED':'GOOGLE_READ_FAILED');return response.json();
  }
  async calendarEvent(account,eventId){
    if(!/^[a-v0-9]{5,1024}$/.test(eventId))throw fail('CALENDAR_EVENT_ID_INVALID');
    const response=await this.fetch(`https://www.googleapis.com/calendar/v3/calendars/primary/events/${eventId}`,{redirect:'error',headers:{authorization:`Bearer ${await this.oauth.accessToken(account)}`},signal:AbortSignal.timeout(20000)});
    if(response.status===404)return null;
    if(response.status===410)return {id:eventId,status:'cancelled'};
    if(!response.ok)throw fail('CALENDAR_EVENT_READ_FAILED');return response.json();
  }
  async createCalendarEvent(account,event){
    if(!/^[a-f0-9]{64}$/.test(event.id)||!event.extendedProperties?.private?.osmiBookingId)throw fail('CALENDAR_BOOKING_RECEIPT_REQUIRED');
    const response=await this.fetch('https://www.googleapis.com/calendar/v3/calendars/primary/events?sendUpdates=all',{method:'POST',redirect:'error',headers:{authorization:`Bearer ${await this.oauth.accessToken(account)}`,'content-type':'application/json'},body:JSON.stringify(event),signal:AbortSignal.timeout(20000)});
    if(!response.ok){if(response.status>=400&&response.status<500&&![408,409,429].includes(response.status))throw fail('CALENDAR_CREATE_REJECTED');throw Error('CALENDAR_CREATE_OUTCOME_UNKNOWN');}return response.json();
  }
  async removeCalendarEvent(account,eventId,etag){
    if(!/^[a-f0-9]{64}$/.test(eventId))throw fail('CALENDAR_BOOKING_RECEIPT_REQUIRED');
    if(typeof etag!=='string'||!/^"[^"\r\n]{1,250}"$/.test(etag))throw fail('CALENDAR_EVENT_VERSION_REQUIRED');
    const response=await this.fetch(`https://www.googleapis.com/calendar/v3/calendars/primary/events/${eventId}?sendUpdates=all`,{method:'DELETE',redirect:'error',headers:{authorization:`Bearer ${await this.oauth.accessToken(account)}`,'If-Match':etag},signal:AbortSignal.timeout(20000)});
    if([404,410].includes(response.status))return;
    if(!response.ok){if(response.status>=400&&response.status<500&&![408,429].includes(response.status))throw fail('CALENDAR_CANCEL_REJECTED');throw Error('CALENDAR_CANCEL_OUTCOME_UNKNOWN');}
  }
  async moveCalendarEvent(account,eventId,patch,etag){
    if(!/^[a-f0-9]{64}$/.test(eventId)||typeof etag!=='string'||!/^"[^"\r\n]{1,250}"$/.test(etag))throw fail('CALENDAR_EVENT_VERSION_REQUIRED');
    if(Object.keys(patch).some(k=>!['start','end','extendedProperties'].includes(k))||!patch.extendedProperties?.private?.osmiMoveIntentId)throw fail('CALENDAR_MOVE_RECEIPT_REQUIRED');
    const response=await this.fetch(`https://www.googleapis.com/calendar/v3/calendars/primary/events/${eventId}?sendUpdates=all`,{method:'PATCH',redirect:'error',headers:{authorization:`Bearer ${await this.oauth.accessToken(account)}`,'content-type':'application/json','If-Match':etag},body:JSON.stringify(patch),signal:AbortSignal.timeout(20000)});
    if(!response.ok){if(response.status>=400&&response.status<500&&![408,429].includes(response.status))throw fail(response.status===412?'CALENDAR_EVENT_CHANGED':'CALENDAR_MOVE_REJECTED');throw Error('CALENDAR_MOVE_OUTCOME_UNKNOWN');}return response.json();
  }
  file(account, fileId) { return this.get(account, `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?fields=id,name,mimeType,modifiedTime,version,webViewLink,capabilities(canDownload)&supportsAllDrives=true`); }
}

export async function probeGoogleServices(api, account, at = Date.now()) {
  const start = new Date(at).toISOString(), end = new Date(at + 7 * 86400_000).toISOString();
  const reads = await Promise.allSettled([
    api.events(account, 'primary', start, end),
    api.get(account, 'https://www.googleapis.com/drive/v3/files?pageSize=1&fields=files(id,mimeType)&q=trashed%3Dfalse&supportsAllDrives=true&includeItemsFromAllDrives=true')
  ]);
  return Object.fromEntries(reads.map((r, i) => [i ? 'drive' : 'calendar', r.status === 'fulfilled' ? { state: 'read_verified', sampleCount: (i ? r.value.files : r.value.items)?.length || 0 } : { state: 'error', code: /^[A-Z_]+$/.test(r.reason?.code || '') ? r.reason.code : 'GOOGLE_READ_UNCONFIRMED' }]));
}

export async function collectGoogleMail(store, api, account, { now = Date.now(), limit = 100 } = {}) {
  indexMailCopies(store);
  const key = 'gmail:' + account, cursor = store.get('sourceCursor', key);
  const since = cursor?.scanSince || cursor?.checkedThrough || new Date(now - 86400_000).toISOString();
  const through = cursor?.scanThrough || new Date(now).toISOString();
  // Overlap protects timestamp rounding and late-delivered records. ID receipts deduplicate it.
  const after = Math.floor(new Date(since).getTime() / 1000) - 300;
  let pageToken = cursor?.pageToken, seen = 0;
  do {
    const page = await api.messages(account, `after:${after} before:${Math.floor(Date.parse(through) / 1000) + 1} -in:trash -in:spam`, pageToken);
    for (const candidate of page.messages || []) {
      seen++;
      const id = `${account}:${candidate.id}`;
      if (store.sourceMetadata(id)) continue;
      const data = await api.message(account, candidate.id);
      if (data.id !== candidate.id || !data.threadId) throw fail('GMAIL_MESSAGE_ID_UNCONFIRMED');
      store.transaction(() => {
        const source={ id, source: 'gmail', accountId: account, sourceId: data.id, sourceVersion: data.historyId || data.internalDate, threadId: data.threadId, sourceRef: `https://mail.google.com/mail/u/?authuser=${encodeURIComponent(account)}#all/${data.id}`, observedAt: new Date(now).toISOString(), acl: { account }, data, state: 'pending_processing' };
        store.put('sourceInbox', id, {...registerMailCopy(store,source),mailIdentityChecked:true});
      });
    }
    pageToken = page.nextPageToken;
    if (pageToken && seen >= limit) {
      store.put('sourceCursor', key, { checkedThrough: cursor?.checkedThrough || null, scanSince: since, scanThrough: through, pageToken });
      return { state: 'catchup_pending', checked: seen };
    }
  } while (pageToken);
  store.put('sourceCursor', key, { checkedThrough: through });
  return { state: 'collected_pending_processing', checked: seen };
}
