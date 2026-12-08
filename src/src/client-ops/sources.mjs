import { digest } from './engine.mjs';

const fail = code => Object.assign(new Error(code), { code, knownFailure: true });
export class TolkReadAPI {
  constructor({ baseUrl, token, fetchImpl = fetch }) {
    const url = new URL(baseUrl);
    if (url.protocol !== 'https:' || !/^[a-z0-9-]+\.ktalk\.ru$/.test(url.hostname) || url.username || url.password || url.search || url.hash) throw fail('TOLK_CONFIGURATION_INVALID');
    if (!token) throw fail('TOLK_ACCESS_REQUIRED');
    this.base = url.origin; this.token = token; this.fetch = fetchImpl;
  }
  async read(path) {
    const url = new URL(path, this.base);
    if (url.origin !== this.base) throw fail('TOLK_TARGET_FORBIDDEN');
    const response = await this.fetch(url, { redirect: 'error', headers: { accept: 'application/json', 'X-Auth-Token': this.token }, signal: AbortSignal.timeout(20_000) });
    if (!response.ok) throw fail('TOLK_READ_FAILED');
    return response.json();
  }
  recordings(pageToken) {
    const query = new URLSearchParams({ top: '50' });
    if (pageToken) query.set('pageTokenString', pageToken);
    // Do not filter by participant count: internal and large meetings are included.
    return this.read('/api/Domain/recordings/v2?' + query);
  }
  artifacts(key) { return this.read(`/api/recordings/v2/${encodeURIComponent(key)}/summary`); }
  user(key) { return this.read(`/api/Users/${encodeURIComponent(key)}`); }
  participants(key, skip = 0) { return this.read(`/api/Domain/recordings/${encodeURIComponent(key)}/participants?top=100&skip=${skip}`); }
  room(name) {
    if(!/^osmi[a-f0-9]{64}$/.test(name))throw fail('TOLK_BOOKING_ROOM_INVALID');
    return this.read(`/api/Rooms/${name}`);
  }
  async createBookingRoom(name,params){
    if(!/^osmi[a-f0-9]{64}$/.test(name)||!/^OSMI calendar booking: [a-f0-9]{64}$/.test(params.description||''))throw fail('TOLK_BOOKING_ROOM_INVALID');
    const response=await this.fetch(`${this.base}/api/Rooms/${name}`,{method:'PUT',redirect:'error',headers:{'X-Auth-Token':this.token,'content-type':'application/json',accept:'application/json'},body:JSON.stringify(params),signal:AbortSignal.timeout(20000)});
    if(!response.ok){if(response.status>=400&&response.status<500&&![408,429].includes(response.status))throw fail('TOLK_ROOM_CREATE_REJECTED');throw Error('TOLK_ROOM_OUTCOME_UNKNOWN');}return response.json();
  }
  async extendBookingRoom(name,expiresAt){
    if(!/^osmi[a-f0-9]{64}$/.test(name)||!Number.isFinite(Date.parse(expiresAt)))throw fail('TOLK_BOOKING_ROOM_INVALID');
    const response=await this.fetch(`${this.base}/api/Rooms/${name}/anonymousAccess`,{method:'PUT',redirect:'error',headers:{'X-Auth-Token':this.token,'content-type':'application/json',accept:'application/json'},body:JSON.stringify({anonymousAccessExpirationDate:expiresAt}),signal:AbortSignal.timeout(20000)});
    if(!response.ok){if(response.status>=400&&response.status<500&&![408,429].includes(response.status))throw fail('TOLK_ROOM_EXTEND_REJECTED');throw Error('TOLK_ROOM_EXTEND_UNKNOWN');}return response.json();
  }
}

export async function collectTolk(store, api, { now = Date.now() } = {}) {
  const cursor = store.get('sourceCursor', 'tolk') || {};
  const page = await api.recordings(cursor.pageToken);
  if (!Array.isArray(page.entities)) throw fail('TOLK_RECORDINGS_FORMAT_UNCONFIRMED');
  const latest = cursor.pageToken ? await api.recordings() : null;
  if (latest && !Array.isArray(latest.entities)) throw fail('TOLK_RECORDINGS_FORMAT_UNCONFIRMED');
  const recordings = [...new Map([...(latest?.entities || []), ...page.entities].map(r => [r.key, r])).values()];
  for (const recording of recordings) {
    if (!recording.key) throw fail('TOLK_RECORDING_KEY_REQUIRED');
    const id = 'tolk:' + recording.key;
    const prior = store.sourceMetadata(id);
    const metadataVersion = digest(recording);
    if (prior?.metadataVersion === metadataVersion && !['pending_artifacts', 'native_results_pending'].includes(prior.state)) continue;
    const artifacts = await api.artifacts(recording.key);
    const transcript = artifacts?.transcriptionV2;
    const ready = Boolean(transcript && typeof transcript === 'object' && Array.isArray(transcript.tracks) && transcript.tracks.length);
    const participants = (recording.participants || []).map(p => ({ email: !p.isAnonymous && p.userInfo?.email ? String(p.userInfo.email).toLowerCase() : null, anonymous: Boolean(p.isAnonymous), name: p.anonymousName || [p.userInfo?.firstname, p.userInfo?.surname].filter(Boolean).join(' ') }));
    store.put('sourceInbox', id, { id, source: 'kontur_tolk', sourceId: recording.key, sourceVersion: digest({ recording, artifacts }), metadataVersion, observedAt: new Date(now).toISOString(), data: { recording, artifacts }, acl: { actualParticipants: participants, unresolvedAttendees: participants.filter(p => !p.email).length, requiresB24IdentityMapping: true }, state: ready ? 'pending_processing' : 'pending_artifacts' });
  }
  // Pending artifacts can fall out of the newest page; revisit them independently.
  for (const pending of store.sourceMetadata().filter(x => x.source === 'kontur_tolk' && ['pending_artifacts', 'native_results_pending'].includes(x.state) && !recordings.some(r => r.key === x.sourceId)).slice(0, 10)) {
    const artifacts = await api.artifacts(pending.sourceId);
    if (Array.isArray(artifacts?.transcriptionV2?.tracks) && artifacts.transcriptionV2.tracks.length) {
      const saved = store.get('sourceInbox', pending.id);
      store.put('sourceInbox', pending.id, { ...saved, data: { ...saved.data, artifacts }, sourceVersion: digest({ recording: saved.data.recording, artifacts }), state: 'pending_processing', observedAt: new Date(now).toISOString() });
    }
  }
  if (page.nextPageToken && page.nextPageToken === cursor.pageToken) throw fail('TOLK_PAGINATION_STALLED');
  store.put('sourceCursor', 'tolk', { pageToken: page.nextPageToken || null, checkedAt: new Date(now).toISOString(), coverage: page.nextPageToken ? 'scan_in_progress' : 'list_scan_complete' });
  return { state: 'collected_pending_processing', checked: recordings.length, morePages: Boolean(page.nextPageToken), latestOverlapChecked: Boolean(latest) };
}

export async function collectDocumentChannel(store, api, { dialogId = 'chat49101', now = Date.now(), maxPages = 4 } = {}) {
  if (dialogId !== 'chat49101') throw fail('DOCUMENT_SOURCE_NOT_APPROVED');
  const key = 'b24-documents:' + dialogId;
  const previous = store.get('sourceCursor', key) || {};
  let highest = Number(previous.lastId || 0), count = 0;
  const save = result => {
    if (!Array.isArray(result.messages)) throw fail('B24_CHAT_MESSAGES_FORMAT_UNCONFIRMED');
    for (const message of result.messages) {
      if (!Number.isSafeInteger(Number(message.id)) || Number(message.id) <= 0) throw fail('B24_MESSAGE_ID_UNCONFIRMED');
      const version = digest({ author: message.author_id, date: message.date, text: message.text, params: message.params });
      const id = `${key}:${message.id}:${version}`;
      if (!store.sourceMetadata(id)) {
        store.put('sourceInbox', id, { id, source: 'bitrix_documents', sourceId: String(message.id), sourceVersion: version, observedAt: new Date(now).toISOString(), sourceRef: `b24:${dialogId}:${message.id}`, data: { message, files: result.files || [] }, acl: { sourceDialog: dialogId, preserveSourcePermissions: true }, state: 'pending_processing' }); count++;
      }
      highest = Math.max(highest, Number(message.id));
    }
  };
  // Latest overlap also catches edits of recent publications. Never mark them read.
  save(await api.call('im.dialog.messages.get', { DIALOG_ID: dialogId, LIMIT: 50 }));
  if (previous.lastId) {
    let from = Number(previous.lastId);
    for (let page = 0; page < maxPages; page++) {
      const result = await api.call('im.dialog.messages.get', { DIALOG_ID: dialogId, FIRST_ID: from, LIMIT: 50 });
      save(result);
      if (!result.messages.length) break;
      const next = Math.max(...result.messages.map(m => Number(m.id)));
      if (next <= from) throw fail('B24_DOCUMENT_CURSOR_STALLED');
      from = next;
      // On a bounded catch-up, do not jump over records based on the latest overlap.
      if (page === maxPages - 1) { store.put('sourceCursor', key, { lastId: from, checkedAt: new Date(now).toISOString(), coverage: 'catchup_pending' }); return { state: 'catchup_pending', checked: count }; }
    }
  }
  store.put('sourceCursor', key, { lastId: highest, checkedAt: new Date(now).toISOString(), coverage: previous.lastId ? 'incremental_and_recent_edits' : 'initial_latest_messages_only' });
  return { state: 'collected_pending_processing', checked: count };
}
