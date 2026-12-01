'use strict';
// Self-hosted site only: the 帳號 panel at the top of Settings — Google sign-in and cloud-save status.
// Built from the page's own panel / field / btn classes, so it follows both themes and every width.
const sync = require('./sync');

const T = {
  zh: { account: '帳號', cloud: '雲端存檔', synced: '已同步 {t}', offline: '離線，連上後自動同步', local: '只存在這台裝置', signOut: '登出', failed: '登入失敗', notAllowed: '這個帳號沒有權限', testSignIn: '測試登入' },
  en: { account: 'Account', cloud: 'Cloud Save', synced: 'Synced {t}', offline: 'Offline. Syncs when back online', local: 'On this device only', signOut: 'Sign Out', failed: 'Sign-in failed', notAllowed: 'This account is not allowed', testSignIn: 'Test Sign-In' },
};
const zh = () => /^zh/i.test(document.documentElement.lang);
const t = (k, v = {}) => (zh() ? T.zh : T.en)[k].replace(/\{(\w+)\}/g, (_, n) => v[n]);
const hm = (ms) => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });

let gsi = null; // the Google Identity Services script, loaded once
function loadGsi() {
  gsi = gsi || new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = 'https://accounts.google.com/gsi/client';
    s.async = true;
    s.onload = () => resolve(window.google.accounts.id);
    s.onerror = reject;
    document.head.appendChild(s);
  });
  return gsi;
}

function mount(W) {
  const st = sync.state;
  if (st.mode === 'static') return;
  const grid = document.querySelector('#tab-settings .set-grid');
  if (!grid) return;
  const panel = document.createElement('div');
  panel.className = 'panel bf-account span2'; // full row: a third half-width panel leaves holes in the 2-column grid
  grid.prepend(panel);
  let error = '';

  async function onCredential(credential) {
    try {
      error = '';
      if ((await sync.signIn(credential)) === 'changed') location.reload(); // onto this account's record
    } catch (e) {
      error = t(e.status === 403 ? 'notAllowed' : 'failed');
      render();
    }
  }

  function field(label, right) {
    const f = document.createElement('div');
    f.className = 'field';
    const l = document.createElement('label');
    l.textContent = label;
    f.append(l, right);
    return f;
  }
  const text = (s, cls = 'val') => { const e = document.createElement('span'); e.className = cls; e.textContent = s; return e; };

  function render() {
    panel.textContent = '';
    const head = document.createElement('div');
    head.className = 'panel-head';
    const h = document.createElement('h2');
    h.textContent = t('account');
    head.appendChild(h);
    panel.appendChild(head);

    const signedOut = st.mode === 'google' && !st.user;
    if (st.user) {
      const out = document.createElement('button');
      out.className = 'btn';
      out.textContent = t('signOut');
      out.addEventListener('click', () => { sync.signOut(); location.reload(); });
      const who = field(st.user.email || st.user.name || '', out);
      who.querySelector('label').translate = false;
      panel.appendChild(who);
    }
    if (signedOut) {
      const slot = document.createElement('div');
      slot.className = 'bf-gsi';
      panel.appendChild(field(error || t('local'), slot));
      if (st.clientId === 'test') { // server started with GOOGLE_CLIENT_ID=test (scripts/server-e2e.js)
        const b = document.createElement('button');
        b.className = 'btn primary';
        b.id = 'bfTestSignIn';
        b.textContent = t('testSignIn');
        b.addEventListener('click', () => onCredential('test:tester@example.com'));
        slot.appendChild(b);
      } else {
        loadGsi().then((id) => {
          if (!slot.isConnected) return;
          id.initialize({ client_id: st.clientId, callback: (r) => onCredential(r.credential), auto_select: true, itp_support: true });
          id.renderButton(slot, {
            type: 'standard', size: 'large', shape: 'pill', text: 'signin_with', logo_alignment: 'left',
            theme: document.documentElement.dataset.theme === 'light' ? 'outline' : 'filled_black',
            locale: zh() ? 'zh-TW' : 'en',
          });
        }).catch(() => { error = t('failed'); if (slot.isConnected) slot.previousSibling.textContent = error; });
      }
    } else {
      panel.appendChild(field(t('cloud'), text(st.error || !st.syncedAt ? t('offline') : t('synced', { t: hm(st.syncedAt) }))));
    }
  }

  sync.listen(render);
  for (const channel of ['lang', 'theme']) W.subsOf('main').push({ channel, cb: () => setTimeout(render) });
  render();

  // First visit to a site with accounts: open Settings once, where the sign-in button is.
  try {
    if (st.mode === 'google' && !st.user && !localStorage.getItem('breakfit:signin-shown')) {
      localStorage.setItem('breakfit:signin-shown', '1');
      window.bf.getState().then(() => setTimeout(() => W.mainWin.webContents.send('nav:tab', 'settings'), 50)); // after the page's first render
    }
  } catch (_) { /* storage blocked */ }
}

module.exports = { mount };
