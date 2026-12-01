'use strict';
// Cloud save for the self-hosted site (server.mjs on a NAS). The record (data.json) always lives in
// this browser's localStorage, so the app works offline; when the site has an API it is mirrored there:
//   static  GitHub Pages — no API, local only
//   open    server without sign-in — one shared record
//   google  server with GOOGLE_CLIENT_ID — one record per Google account, after sign-in
// The server marks every API answer with an X-BreakFit header (a static host's 404 page has none).
const { main } = require('./fs');

const SESSION = 'breakfit:session';
const url = (p) => new URL(p, window.__bfRoot || location.href).href;
const listeners = new Set();
const state = { mode: 'static', clientId: null, user: null, syncedAt: 0, error: false };
const changed = () => { for (const f of listeners) { try { f(state); } catch (e) { console.error(e); } } };

let session = null;
let timer = null;
let last = null; // the text the server is known to hold
const active = () => state.mode === 'open' || (state.mode === 'google' && !!session);
const auth = () => (session ? { Authorization: `Bearer ${session}` } : {});
const ok = () => { state.syncedAt = Date.now(); state.error = false; changed(); };
const bad = () => { state.error = true; changed(); };

function dropSession() {
  session = null;
  state.user = null;
  last = null;
  try { localStorage.removeItem(SESSION); } catch (_) { /* ignore */ }
  changed();
}

function push() {
  timer = null;
  const v = main.get();
  if (!active() || v === null || v === last) return;
  fetch(url('api/data'), { method: 'PUT', body: v, headers: { 'Content-Type': 'application/json', ...auth() }, keepalive: v.length < 60000 })
    .then((r) => {
      if (r.status === 401) dropSession();
      else if (r.ok) { last = v; ok(); } else bad();
    })
    .catch(bad); // offline: the next save or resume retries
}
main.watch(() => { if (active()) { clearTimeout(timer); timer = setTimeout(push, 300); } });

// → 'none' (nothing to sync with) | 'same' | 'changed' (the local record was replaced by the server's)
async function pull() {
  if (!active()) return 'none';
  if (timer) return 'same'; // a local save is on its way up
  try {
    const r = await fetch(url('api/data'), { cache: 'no-store', headers: auth(), signal: AbortSignal.timeout(4000) });
    if (r.status === 401) { dropSession(); return 'none'; }
    if (r.status === 204) { last = null; push(); return 'same'; } // empty account: upload what this browser has
    if (!r.ok) { bad(); return 'same'; }
    const v = await r.text();
    last = v;
    ok();
    if (v === main.get()) return 'same';
    main.set(v);
    return 'changed';
  } catch (_) { bad(); return 'same'; }
}

// Once per page load, before the app starts.
async function init() {
  try {
    const r = await fetch(url('api/config'), { cache: 'no-store', signal: AbortSignal.timeout(2500) });
    if (!r.ok || !r.headers.get('x-breakfit')) return 'none';
    const cfg = await r.json();
    state.clientId = cfg.google || null;
    state.mode = cfg.google ? 'google' : 'open';
  } catch (_) {
    // offline on a site that had an account: keep working on the local copy
    try { if (localStorage.getItem(SESSION)) state.mode = 'google'; } catch (_e) { /* ignore */ }
  }
  if (state.mode === 'google') {
    try {
      const s = JSON.parse(localStorage.getItem(SESSION) || 'null');
      if (s && s.session) { session = s.session; state.user = { email: s.email, name: s.name, picture: s.picture }; }
    } catch (_) { /* ignore */ }
  }
  changed();
  return pull();
}

// credential = the Google ID token. → 'changed' when this account already had a record (reload onto it).
async function signIn(credential) {
  const r = await fetch(url('api/login'), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ credential }) });
  if (!r.ok) throw Object.assign(new Error('sign-in failed'), { status: r.status });
  const s = await r.json();
  session = s.session;
  state.user = { email: s.email, name: s.name, picture: s.picture };
  try { localStorage.setItem(SESSION, JSON.stringify(s)); } catch (_) { /* private mode: signed in for this page only */ }
  changed();
  const before = main.get();
  const res = await pull();
  // this browser had its own record and the account's replaced it: keep the old one, just in case
  if (res === 'changed' && before !== null) { try { localStorage.setItem('breakfit:before-signin', before); } catch (_) { /* ignore */ } }
  return res;
}

// Signing out takes the record off this browser (it stays on the server), so the next account
// to sign in here never inherits it.
function signOut() {
  if (state.mode === 'google' && session && !state.error) main.clear();
  dropSession();
}

module.exports = { state, init, pull, signIn, signOut, listen: (f) => listeners.add(f) };
