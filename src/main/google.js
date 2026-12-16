'use strict';

// Google account connection for the native Gmail / Calendar / Contacts panels.
//
// WHY THE USER BRINGS THEIR OWN OAUTH CLIENT
// ------------------------------------------
// Google sorts scopes into non-sensitive, sensitive and restricted. Calendar
// and Contacts are sensitive; every Gmail read scope is restricted. An app
// that ships its own OAuth client and asks for those scopes has to pass
// Google's verification — and for restricted scopes, a security assessment
// renewed every year — or live under a hard 100-user cap.
//
// DeskHatch therefore ships NO Google credentials at all. Each person creates
// their own OAuth client ("Desktop app") in their own Google Cloud project and
// pastes the id in. They are then the developer and the only user of that
// client, so there is no verification to pass, no cap to hit and no annual
// assessment — and DeskHatch itself never enters Google's review lane, which
// would otherwise follow it into the Microsoft Store and winget.
//
// SECURITY BOUNDARIES
// -------------------
//   1. PKCE (S256) is mandatory. A desktop app cannot keep a client secret, so
//      the code exchange is bound to a verifier this process generated.
//   2. `state` is random per attempt and checked on the way back, so another
//      local process cannot complete somebody else's sign-in.
//   3. The callback server binds 127.0.0.1 ONLY (never 0.0.0.0), answers one
//      path, and closes the moment it has the code.
//   4. Refresh tokens are encrypted with Electron's safeStorage (DPAPI on
//      Windows, Keychain on macOS) before they touch the disk. Nothing
//      sensitive is ever written in plain text or logged.
//   5. Only Google's own API hosts are ever called.

const { app, ipcMain, shell, safeStorage, net } = require('electron');
const crypto = require('crypto');
const http = require('http');
const fs = require('fs');
const path = require('path');

const AUTH_HOST = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const REVOKE_URL = 'https://oauth2.googleapis.com/revoke';

// Only these hosts may be reached by apiFetch. A panel asks for a path, never
// a URL, so a drawer definition can never point this at somewhere else.
const API_HOSTS = {
  calendar: 'https://www.googleapis.com/calendar/v3',
  people: 'https://people.googleapis.com/v1',
  gmail: 'https://gmail.googleapis.com/gmail/v1',
};

// Read-only to start with. Adding a write scope changes what Google requires
// of a client that is ever distributed, so it is a deliberate step, not a
// default. See docs/GOOGLE-NATIVE-UI.md.
const SCOPES = {
  calendar: ['https://www.googleapis.com/auth/calendar.readonly'],
  contacts: ['https://www.googleapis.com/auth/contacts.readonly'],
  gmail: ['https://www.googleapis.com/auth/gmail.readonly'],
};

// --- pure helpers (unit-tested; no electron, no network) --------------------

const b64url = (buf) => Buffer.from(buf).toString('base64')
  .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

// RFC 7636: a high-entropy verifier, and its S256 challenge.
function pkce() {
  const verifier = b64url(crypto.randomBytes(64)); // 86 chars, within 43..128
  const challenge = b64url(crypto.createHash('sha256').update(verifier).digest());
  return { verifier, challenge };
}

function randomState() { return b64url(crypto.randomBytes(24)); }

function authUrl(clientId, redirectUri, scopes, state, challenge) {
  const q = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: (scopes || []).join(' '),
    state,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    // Google only returns a refresh token when it is asked to, and only on the
    // first consent unless prompt=consent forces it. Without this a restart
    // would mean signing in again.
    access_type: 'offline',
    prompt: 'consent',
    include_granted_scopes: 'true',
  });
  return AUTH_HOST + '?' + q.toString();
}

// What came back on the loopback redirect. Returns null for any request that
// is not the callback, so the server can ignore stray probes.
function parseCallback(url, expectedState) {
  let u;
  try { u = new URL(url, 'http://127.0.0.1'); } catch (_) { return null; }
  if (u.pathname !== '/callback') return null;
  const state = u.searchParams.get('state');
  // A mismatched state is somebody else's redirect (or a forgery): refuse it
  // rather than exchanging a code we did not ask for.
  if (!state || state !== expectedState) return { error: 'state_mismatch' };
  const error = u.searchParams.get('error');
  if (error) return { error };
  const code = u.searchParams.get('code');
  return code ? { code } : { error: 'no_code' };
}

// Tokens are refreshed a little early so a request never races the expiry.
function isExpired(tok, now, skewMs) {
  if (!tok || !tok.expiresAt) return true;
  return (now || Date.now()) >= tok.expiresAt - (skewMs == null ? 60000 : skewMs);
}

function expiresAtFrom(expiresIn, now) {
  const secs = Number(expiresIn);
  if (!Number.isFinite(secs) || secs <= 0) return 0;
  return (now || Date.now()) + secs * 1000;
}

// Build an API URL from a whitelisted service plus a relative path. Anything
// that tries to escape the service's base — an absolute URL, a protocol, a
// parent traversal — is refused rather than silently fetched.
function apiUrl(service, apiPath, params) {
  const base = API_HOSTS[service];
  if (!base) return null;
  const p = String(apiPath || '');
  // Must be a rooted relative path. That alone rules out an absolute URL with
  // a scheme; '//' would be protocol-relative, and a backslash is treated as a
  // separator by some parsers, so neither is allowed. A single ':' IS allowed
  // further in — the People API really does use /people:searchContacts.
  if (!p.startsWith('/') || p.startsWith('//') || p.includes('..') || p.includes('\\')) return null;
  const q = new URLSearchParams(params || {}).toString();
  const out = base + p + (q ? '?' + q : '');
  // Belt and braces: whatever the path did, the result must still be under the
  // service we were asked for.
  try {
    const u = new URL(out);
    const b = new URL(base);
    if (u.origin !== b.origin || !u.pathname.startsWith(b.pathname)) return null;
  } catch (_) { return null; }
  return out;
}

// Google's error bodies carry the detail worth showing; everything else is
// noise. Never return a token or an auth header from here.
function friendlyError(status, body) {
  let msg = '';
  try {
    const j = typeof body === 'string' ? JSON.parse(body) : body;
    msg = (j && j.error && (j.error.message || j.error_description || j.error)) || '';
    if (typeof msg !== 'string') msg = '';
  } catch (_) { /* not JSON */ }
  if (status === 401) return msg || 'unauthorized';
  if (status === 403) return msg || 'forbidden';
  if (status === 429) return msg || 'rate limited';
  return msg || ('HTTP ' + status);
}

// --- token storage ----------------------------------------------------------

const storeFile = () => path.join(app.getPath('userData'), 'google-tokens.bin');

// The refresh token is the long-lived secret here. It is encrypted at rest
// with the OS keystore; if that is unavailable we refuse to persist rather
// than fall back to plain text.
function saveTokens(tok) {
  try {
    if (!safeStorage || !safeStorage.isEncryptionAvailable()) return false;
    const blob = safeStorage.encryptString(JSON.stringify(tok || {}));
    fs.writeFileSync(storeFile(), blob, { mode: 0o600 });
    return true;
  } catch (_) { return false; }
}

function loadTokens() {
  try {
    if (!safeStorage || !safeStorage.isEncryptionAvailable()) return null;
    const blob = fs.readFileSync(storeFile());
    const json = safeStorage.decryptString(blob);
    const t = JSON.parse(json);
    return (t && typeof t === 'object') ? t : null;
  } catch (_) { return null; }
}

function clearTokens() {
  try { fs.unlinkSync(storeFile()); } catch (_) { /* already gone */ }
}

// --- loopback callback ------------------------------------------------------

// The OAuth redirect is served by a one-shot HTTP server started inside
// connect(), which binds 127.0.0.1 explicitly. Binding 0.0.0.0 would put a
// live callback on every interface, so any machine on the network could feed
// us an authorization code.

// Promise-friendly POST of a form body. Uses Electron's net so it follows the
// app's proxy settings, with a plain-http fallback for tests.
function postForm(url, form) {
  return new Promise((resolve) => {
    const body = new URLSearchParams(form).toString();
    let req;
    try {
      req = net.request({ method: 'POST', url });
    } catch (_) {
      resolve({ ok: false, status: 0, error: 'net unavailable' });
      return;
    }
    req.setHeader('content-type', 'application/x-www-form-urlencoded');
    req.on('response', (res) => {
      let text = '';
      res.on('data', (c) => { text += c; });
      res.on('end', () => {
        let json = null;
        try { json = JSON.parse(text); } catch (_) { /* not JSON */ }
        const ok = res.statusCode >= 200 && res.statusCode < 300;
        resolve({ ok, status: res.statusCode, json, error: ok ? null : friendlyError(res.statusCode, text) });
      });
    });
    req.on('error', (e) => resolve({ ok: false, status: 0, error: String((e && e.message) || e) }));
    req.write(body);
    req.end();
  });
}

// --- the connection ---------------------------------------------------------

let clientId = '';
let clientSecret = '';   // Google issues one even for "Desktop app" clients
let tokens = null;       // { refreshToken, accessToken, expiresAt, scopes }
let refreshing = null;   // in-flight refresh, so parallel panels share one

const CLIENT_FILE = () => path.join(app.getPath('userData'), 'google-client.json');

function loadClient() {
  try {
    const j = JSON.parse(fs.readFileSync(CLIENT_FILE(), 'utf8'));
    clientId = String((j && j.clientId) || '');
    clientSecret = String((j && j.clientSecret) || '');
  } catch (_) { clientId = ''; clientSecret = ''; }
}

function saveClient(id, secret) {
  clientId = String(id || '').trim();
  clientSecret = String(secret || '').trim();
  try {
    fs.writeFileSync(CLIENT_FILE(), JSON.stringify({ clientId, clientSecret }), { mode: 0o600 });
    return true;
  } catch (_) { return false; }
}

function status() {
  return {
    hasClient: !!clientId,
    connected: !!(tokens && tokens.refreshToken),
    scopes: (tokens && tokens.scopes) || [],
    canStore: !!(safeStorage && safeStorage.isEncryptionAvailable()),
  };
}

// `which` names one scope set or several ('calendar', 'contacts', ...).
// Asking for everything the person wants in one consent screen beats sending
// them back to Google once per panel; include_granted_scopes also means a
// later connect keeps what an earlier one was granted.
function scopesFor(which) {
  const names = Array.isArray(which) ? which : [which];
  const out = [];
  for (const n of names) for (const sc of (SCOPES[n] || [])) if (!out.includes(sc)) out.push(sc);
  return out.length ? out : SCOPES.calendar;
}

async function connect(which) {
  if (!clientId) return { ok: false, error: 'no-client' };
  if (!safeStorage || !safeStorage.isEncryptionAvailable()) {
    // Without the OS keystore the refresh token could only be kept in plain
    // text. Refuse rather than do that quietly.
    return { ok: false, error: 'no-keystore' };
  }
  const scopes = scopesFor(which);
  const { verifier, challenge } = pkce();
  const state = randomState();

  // Start listening first — the redirect URI has to carry the real port.
  const server = http.createServer();
  const port = await new Promise((res, rej) => {
    server.on('error', rej);
    server.listen(0, '127.0.0.1', () => res(server.address().port));
  });
  const redirectUri = 'http://127.0.0.1:' + port + '/callback';

  const waitForCode = new Promise((resolve, reject) => {
    let done = false;
    const finish = (fn, arg) => { if (done) return; done = true; clearTimeout(timer); try { server.close(); } catch (_) {} fn(arg); };
    const timer = setTimeout(() => finish(reject, new Error('timeout')), 180000);
    server.on('request', (req, res) => {
      const got = parseCallback(req.url, state);
      if (!got) { res.writeHead(404); res.end(); return; }
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end('<!doctype html><meta charset="utf-8"><title>DeskHatch</title>'
        + '<body style="font:16px system-ui;padding:3rem;text-align:center">'
        + (got.code ? 'DeskHatch に接続しました。このタブは閉じて構いません。'
          : 'DeskHatch の接続に失敗しました: ' + String(got.error).replace(/[<>&"]/g, ''))
        + '</body>');
      if (got.code) finish(resolve, got.code); else finish(reject, new Error(got.error));
    });
  });

  // The consent screen must open in the real browser: Google blocks embedded
  // ones, and this is also where the person's existing sign-in already lives.
  await shell.openExternal(authUrl(clientId, redirectUri, scopes, state, challenge));

  let code;
  try { code = await waitForCode; } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }

  const r = await postForm(TOKEN_URL, {
    code,
    client_id: clientId,
    ...(clientSecret ? { client_secret: clientSecret } : {}),
    redirect_uri: redirectUri,
    grant_type: 'authorization_code',
    code_verifier: verifier,
  });
  if (!r.ok || !r.json) return { ok: false, error: r.error || 'token exchange failed' };
  if (!r.json.refresh_token) {
    // Without one, the connection would die at the first access-token expiry.
    return { ok: false, error: 'no-refresh-token' };
  }
  tokens = {
    refreshToken: r.json.refresh_token,
    accessToken: r.json.access_token || '',
    expiresAt: expiresAtFrom(r.json.expires_in),
    scopes: String(r.json.scope || '').split(' ').filter(Boolean),
  };
  saveTokens(tokens);
  return { ok: true, scopes: tokens.scopes };
}

async function accessToken() {
  if (!tokens || !tokens.refreshToken) return null;
  if (!isExpired(tokens)) return tokens.accessToken;
  if (refreshing) return refreshing;             // one refresh serves every caller
  refreshing = (async () => {
    const r = await postForm(TOKEN_URL, {
      refresh_token: tokens.refreshToken,
      client_id: clientId,
      ...(clientSecret ? { client_secret: clientSecret } : {}),
      grant_type: 'refresh_token',
    });
    if (!r.ok || !r.json || !r.json.access_token) {
      // A refresh token is revoked by signing out at Google, or by changing
      // the password. Drop it so the UI asks for a fresh sign-in instead of
      // retrying forever.
      if (r.status === 400 || r.status === 401) { tokens = null; clearTokens(); }
      return null;
    }
    tokens.accessToken = r.json.access_token;
    tokens.expiresAt = expiresAtFrom(r.json.expires_in);
    saveTokens(tokens);
    return tokens.accessToken;
  })().finally(() => { refreshing = null; });
  return refreshing;
}

// The renderer names a service and a relative path; it never supplies a URL,
// and it never sees a token.
async function apiFetch(service, apiPath, params) {
  const url = apiUrl(service, apiPath, params);
  if (!url) return { ok: false, error: 'bad request' };
  const tok = await accessToken();
  if (!tok) return { ok: false, error: 'not-connected' };
  return new Promise((resolve) => {
    let req;
    try { req = net.request({ method: 'GET', url }); } catch (_) {
      resolve({ ok: false, error: 'net unavailable' });
      return;
    }
    req.setHeader('authorization', 'Bearer ' + tok);
    req.on('response', (res) => {
      let text = '';
      res.on('data', (c) => { text += c; });
      res.on('end', () => {
        let json = null;
        try { json = JSON.parse(text); } catch (_) { /* not JSON */ }
        const ok = res.statusCode >= 200 && res.statusCode < 300;
        resolve(ok ? { ok: true, json } : { ok: false, status: res.statusCode, error: friendlyError(res.statusCode, text) });
      });
    });
    req.on('error', (e) => resolve({ ok: false, error: String((e && e.message) || e) }));
    req.end();
  });
}

async function disconnect() {
  const rt = tokens && tokens.refreshToken;
  tokens = null;
  clearTokens();
  if (rt) { try { await postForm(REVOKE_URL, { token: rt }); } catch (_) { /* best effort */ } }
  return { ok: true };
}

function setup() {
  loadClient();
  tokens = loadTokens();
}

function register() {
  ipcMain.handle('google:status', () => status());
  ipcMain.handle('google:set-client', (_e, id, secret) => { const ok = saveClient(id, secret); return { ok, ...status() }; });
  ipcMain.handle('google:connect', (_e, which) => connect(which));
  ipcMain.handle('google:disconnect', () => disconnect());
  ipcMain.handle('google:api', (_e, service, apiPath, params) => apiFetch(service, apiPath, params));
}

module.exports = {
  // pure
  pkce, randomState, authUrl, parseCallback, isExpired, expiresAtFrom, apiUrl, friendlyError, scopesFor,
  SCOPES, API_HOSTS, AUTH_HOST, TOKEN_URL, REVOKE_URL,
  // storage
  saveTokens, loadTokens, clearTokens,
  // wiring
  setup, register, status, apiFetch, connect, disconnect,
};
