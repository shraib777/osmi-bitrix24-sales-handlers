import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { openStore } from '../../src/src/client-ops/store.mjs';
import { TokenVault, GoogleOAuth, GoogleReadAPI, GOOGLE_SCOPES, collectGoogleMail, probeGoogleServices } from '../../src/src/client-ops/google.mjs';

const setup = async (fetchImpl = async () => { throw Error('NETWORK_NOT_EXPECTED'); }) => {
  const store = await openStore(':memory:');
  const vault = new TokenVault(store, randomBytes(32).toString('base64'));
  let time = Date.parse('2026-12-07T10:00:00Z');
  const oauth = new GoogleOAuth({ store, vault, ownerId: '1', clientId: 'client', clientSecret: 'secret', callbackUrl: 'https://osmi.example/client-ops/oauth/google/callback', allowedEmails: ['manager@osmi.example'], fetchImpl, now: () => time });
  return { store, vault, oauth, advance: n => { time += n; } };
};
const response = data => ({ ok: true, json: async () => data });

test('OAuth credentials are authenticated ciphertext bound to account ID', async t => {
  const { store, vault } = await setup(); t.after(() => store.close());
  vault.save('one', { refreshToken: 'top-secret' });
  assert.equal(JSON.stringify(store.get('credential', 'one')).includes('top-secret'), false);
  assert.equal(vault.read('one').refreshToken, 'top-secret');
  store.put('credential', 'two', store.get('credential', 'one'));
  assert.throws(() => vault.read('two'), /TOKEN_DECRYPTION_FAILED/);
});

test('OAuth connection links require owner identity and an exact allowed account', async t => {
  const { store, oauth } = await setup(); t.after(() => store.close());
  assert.throws(() => oauth.begin('2', 'manager@osmi.example'), /ONLY_OWNER/);
  assert.throws(() => oauth.begin('1', 'stranger@osmi.example'), /ACCOUNT_NOT_ALLOWED/);
  const url = new URL(oauth.begin('1', 'manager@osmi.example'));
  assert.equal(url.origin, 'https://accounts.google.com');
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(url.searchParams.get('access_type'), 'offline');
  assert.equal(url.searchParams.get('client_secret'), null);
  assert.equal(url.searchParams.get('scope').includes('drive.readonly'), true);
});

test('OAuth state expires and a wrong state never reaches the token service', async t => {
  const { store, oauth, advance } = await setup(); t.after(() => store.close());
  await assert.rejects(oauth.complete('fake', 'code'), /STATE_INVALID/);
  const state = new URL(oauth.begin('1', 'manager@osmi.example')).searchParams.get('state');
  advance(600_001);
  await assert.rejects(oauth.complete(state, 'code'), /STATE_INVALID/);
});

test('successful offline OAuth verifies identity, encrypts tokens and rejects replay', async t => {
  const calls = [];
  const { store, vault, oauth } = await setup(async (url, opts) => {
    calls.push({ url, opts });
    return url.includes('/token') ? response({ access_token: 'access', refresh_token: 'refresh', expires_in: 3600, scope: GOOGLE_SCOPES.join(' ') }) : response({ email: 'manager@osmi.example', email_verified: true });
  }); t.after(() => store.close());
  const state = new URL(oauth.begin('1', 'manager@osmi.example')).searchParams.get('state');
  assert.equal((await oauth.complete(state, 'code')).state, 'connected_read_only');
  assert.equal(vault.read('google:manager@osmi.example').refreshToken, 'refresh');
  assert.equal(store.get('googleAccount', 'manager@osmi.example').senderVerified, false);
  assert.ok(calls[0].opts.body.get('code_verifier'));
  await assert.rejects(oauth.complete(state, 'code'), /STATE_INVALID/);
  assert.equal(calls.length, 2);
});

test('a different Google identity or partial grant cannot connect an account', async t => {
  for (const mode of ['wrong-identity', 'partial']) {
    const { store, oauth } = await setup(async url => url.includes('/token') ? response({ access_token: 'access', refresh_token: 'refresh', expires_in: 3600, scope: mode === 'partial' ? 'openid email' : GOOGLE_SCOPES.join(' ') }) : response({ email: mode === 'partial' ? 'manager@osmi.example' : 'other@osmi.example', email_verified: true }));
    t.after(() => store.close());
    const state = new URL(oauth.begin('1', 'manager@osmi.example')).searchParams.get('state');
    await assert.rejects(oauth.complete(state, 'code'), mode === 'partial' ? /PARTIAL_CONSENT/ : /IDENTITY_MISMATCH/);
    assert.equal(store.list('googleAccount').length, 0);
  }
});

test('Google read adapter rejects arbitrary hosts before acquiring a token', async () => {
  const api = new GoogleReadAPI({ accessToken: async () => { throw Error('TOKEN_MUST_NOT_BE_REQUESTED'); } });
  await assert.rejects(api.get('manager@osmi.example', 'https://evil.example/gmail/v1/users/me/messages'), /TARGET_FORBIDDEN/);
  await assert.rejects(api.get('manager@osmi.example', 'https://www.googleapis.com/other'), /TARGET_FORBIDDEN/);
});

test('mail collection advances cursor only after complete durable intake and resumes pages', async t => {
  const { store } = await setup(); t.after(() => store.close());
  const pages = [];
  const api = { messages: async (_account, query, token) => { pages.push({ query, token }); return token ? { messages: [{ id: 'm2' }] } : { messages: [{ id: 'm1' }], nextPageToken: 'second' }; }, message: async (_account, id) => ({ id, threadId: 'thread', historyId: '1' }) };
  const now = Date.parse('2026-12-07T10:00:00Z');
  assert.equal((await collectGoogleMail(store, api, 'manager@osmi.example', { now, limit: 1 })).state, 'catchup_pending');
  assert.equal(store.get('sourceCursor', 'gmail:manager@osmi.example').checkedThrough, null);
  await collectGoogleMail(store, api, 'manager@osmi.example', { now: now + 60000, limit: 1 });
  assert.equal(pages[1].token, 'second'); assert.equal(pages[0].query, pages[1].query);
  assert.equal(store.get('sourceCursor', 'gmail:manager@osmi.example').checkedThrough, new Date(now).toISOString());
  assert.equal(store.list('sourceInbox').length, 2);
  assert.ok(store.list('sourceInbox').every(x => x.state === 'pending_processing'));
});

test('failed message fetch leaves cursor behind and restart deduplicates persisted messages', async t => {
  const { store } = await setup(); t.after(() => store.close()); let broken = true;
  const api = { messages: async () => ({ messages: [{ id: 'one' }, { id: 'two' }] }), message: async (_account, id) => { if (id === 'two' && broken) throw Error('API_DOWN'); return { id, threadId: 'thread' }; } };
  const opts = { now: Date.parse('2026-12-07T10:00:00Z') };
  await assert.rejects(collectGoogleMail(store, api, 'manager@osmi.example', opts), /API_DOWN/);
  assert.equal(store.get('sourceCursor', 'gmail:manager@osmi.example'), null);
  broken = false; await collectGoogleMail(store, api, 'manager@osmi.example', opts);
  assert.equal(store.list('sourceInbox').length, 2);
});

test('calendar and Drive verification stay independent and never return document bodies or tokens', async () => {
  const api = { events: async () => ({ items: [{ summary: 'private meeting' }] }), get: async () => { throw Object.assign(Error('contains private detail'), { code: 'GOOGLE_ACCESS_REQUIRED' }); } };
  const result = await probeGoogleServices(api, 'manager@osmi.example', Date.parse('2026-12-07T10:00:00Z'));
  assert.deepEqual(result, { calendar: { state: 'read_verified', sampleCount: 1 }, drive: { state: 'error', code: 'GOOGLE_ACCESS_REQUIRED' } });
  assert.equal(JSON.stringify(result).includes('private'), false);
});

test('shared mailbox OAuth requests mail only and cannot displace the personal calendar',async t=>{const {store,vault}=await setup();t.after(()=>store.close());const oauth=new GoogleOAuth({store,vault,ownerId:'1',clientId:'client',clientSecret:'secret',callbackUrl:'https://osmi.example/callback',allowedEmails:['info@example.org'],mailboxEmails:['info@example.org']});const url=new URL(oauth.begin('1','info@example.org'));assert.equal(url.searchParams.get('scope').includes('calendar'),false);assert.equal(url.searchParams.get('scope').includes('drive'),false);assert.equal(url.searchParams.get('scope').includes('gmail.send'),true);});
