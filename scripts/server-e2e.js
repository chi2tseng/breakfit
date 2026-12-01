'use strict';
// Self-hosted server test: electron scripts/server-e2e.js  (hidden windows only)
// Builds the site into a temp folder, starts server.mjs twice (open mode, then sign-in mode with
// GOOGLE_CLIENT_ID=test) and drives two separate browser profiles ("phone" and "desktop") through
// sign-in → cloud save → the other device picking the record up. Exit code 1 on any failed check.
const { app, BrowserWindow } = require('electron');
const { spawn, execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'breakfit-server-'));
const WEB = path.join(TMP, 'web');
const OUT = path.join(ROOT, 'selftest-out', 'server');
const results = [];
const check = (name, ok, info) => { results.push({ name, ok: !!ok, ...(info === undefined ? {} : { info }) }); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const KEY = 'breakfit:/userData/data.json';

// The owner works on this machine while tests run: a test window must never become visible, take
// focus or make a sound. (A real click in the page calls requestFullscreen, which would SHOW a hidden window.)
function quiet(win) {
  win.setFullScreenable(false);
  win.webContents.setAudioMuted(true);
  win.on('show', () => win.hide());
  win.webContents.on('enter-html-full-screen', () => { win.setFullScreen(false); win.hide(); });
  const off = () => win.webContents.mainFrame.framesInSubtree.forEach((f) => f.executeJavaScript('Element.prototype.requestFullscreen = function () { top.__fsAsked = this.tagName; return Promise.resolve(); }; navigator.vibrate = () => false; void 0').catch(() => {}));
  win.webContents.on('dom-ready', off);
  win.webContents.on('did-frame-finish-load', off);
  return win;
}

function startServer(port, data, env = {}) {
  const p = spawn(process.env.NODE_BIN || 'node', [path.join(ROOT, 'server.mjs')], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '', PORT: String(port), HOST: '127.0.0.1', BREAKFIT_DATA: data, BREAKFIT_WEB: WEB, ...env },
    stdio: 'ignore', windowsHide: true,
  });
  return p;
}

function device(name) {
  const win = quiet(new BrowserWindow({
    focusable: false, skipTaskbar: true,
    show: false, useContentSize: true, width: 390, height: 844, paintWhenInitiallyHidden: true,
    webPreferences: { partition: `bfsrv-${name}-${Date.now()}`, backgroundThrottling: false },
  }));
  win.webContents.on('console-message', (e) => { if (e.level === 'error' || e.level === 3) console.log('PAGE-ERR', name, e.message); });
  const js = (code) => win.webContents.executeJavaScript(code);
  const until = async (expr, ms = 8000) => {
    const t = Date.now() + ms;
    while (Date.now() < t) {
      try { if (await js(expr)) return true; } catch (_) { /* navigating */ }
      await sleep(100);
    }
    return false;
  };
  const ready = () => until('window.__test && window.__test.ready()');
  const shot = async (file) => { await sleep(350); fs.writeFileSync(path.join(OUT, `${file}.png`), (await win.webContents.capturePage(undefined, { stayHidden: true })).toPNG()); };
  return { win, js, until, ready, shot };
}

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  execFileSync(process.env.NODE_BIN || 'node', [path.join(ROOT, 'scripts', 'build-web.js')], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '', BF_WEB_OUT: WEB }, windowsHide: true });

  // ---------- open mode: no sign-in, one shared record ----------
  const dataA = path.join(TMP, 'data-open');
  const sA = startServer(18791, dataA);
  const baseA = 'http://127.0.0.1:18791/';
  const a1 = device('open1');
  await sleep(700);
  await a1.win.loadURL(baseA);
  check('open: page ready', await a1.ready());
  check('open: no account sign-in, cloud row shown', await a1.js("!!document.querySelector('.bf-account') && !document.querySelector('.bf-gsi')"));
  await a1.js('window.bf.saveSettings({ interval: 45 })');
  const fileA = path.join(dataA, 'data.json');
  const untilFile = async (f, pred, ms = 5000) => { const t = Date.now() + ms; while (Date.now() < t) { try { if (pred(JSON.parse(fs.readFileSync(f, 'utf8')))) return true; } catch (_) { /* not yet */ } await sleep(100); } return false; };
  check('open: a save reaches data/data.json', await untilFile(fileA, (d) => d.settings.interval === 45));
  const a2 = device('open2');
  await a2.win.loadURL(baseA);
  check('open: a second device starts on the shared record', (await a2.ready()) && (await a2.js('window.bf.getState().then((s) => s.settings.interval)')) === 45);
  await a2.js('window.bf.saveSettings({ interval: 50 })');
  await untilFile(fileA, (d) => d.settings.interval === 50);
  await a1.js("window.__mark = 1; window.dispatchEvent(new Event('focus'))");
  check('open: coming back to the first device reloads onto the newer record', (await a1.until('window.__mark === undefined && window.__test && window.__test.ready()')) && (await a1.js('window.bf.getState().then((s) => s.settings.interval)')) === 50);
  check('open: bad uploads are refused', await a1.js("fetch('api/data', { method: 'PUT', body: '{oops' }).then((r) => r.status === 400)"));
  check('open: clips stream with Range', await a1.js("fetch(document.querySelector('video') ? document.querySelector('video').currentSrc || document.querySelector('video source').src : 'assets/icon/icon-256.png', { headers: { Range: 'bytes=0-99' } }).then((r) => r.status === 206)"));
  a1.win.destroy(); a2.win.destroy(); sA.kill();

  // ---------- sign-in mode: one record per account ----------
  const dataB = path.join(TMP, 'data-google');
  const sB = startServer(18792, dataB, { GOOGLE_CLIENT_ID: 'test', BREAKFIT_ALLOW: 'tester@example.com' });
  const baseB = 'http://127.0.0.1:18792/';
  const phone = device('phone');
  await sleep(700);
  await phone.win.loadURL(baseB);
  check('sign-in: page ready', await phone.ready());
  check('sign-in: data API is closed without a session', await phone.js("fetch('api/data').then((r) => r.status === 401)"));
  check('sign-in: first visit opens Settings with the sign-in button', await phone.until("!document.querySelector('#tab-settings').hidden && !!document.querySelector('#bfTestSignIn')"));
  await phone.shot('phone-signed-out');
  await phone.js('window.bf.saveSettings({ interval: 35 })'); // used before signing in: local only
  check('sign-in: nothing is stored on the server before sign-in', !fs.existsSync(path.join(dataB, 'users')));
  await phone.js("document.querySelector('#bfTestSignIn').click()");
  check('sign-in: signed in, e-mail shown', await phone.until("/tester@example\\.com/.test(document.querySelector('.bf-account').textContent)"));
  const users = () => (fs.existsSync(path.join(dataB, 'users')) ? fs.readdirSync(path.join(dataB, 'users')) : []);
  const t0 = Date.now(); while (!users().length && Date.now() - t0 < 5000) await sleep(100);
  const fileB = users().length ? path.join(dataB, 'users', users()[0], 'data.json') : '';
  check('sign-in: the local record is uploaded to the new account', !!fileB && await untilFile(fileB, (d) => d.settings.interval === 35));
  check('sign-in: status says synced', await phone.until("/已同步|Synced/.test(document.querySelector('.bf-account').textContent)"));
  await phone.shot('phone-signed-in');

  const desk = device('desktop');
  desk.win.setContentSize(1280, 800);
  await desk.win.loadURL(baseB);
  await desk.ready();
  await desk.until("!!document.querySelector('#bfTestSignIn')");
  await desk.js("document.querySelector('#bfTestSignIn').click()");
  check('sign-in: a second device gets the account record after signing in', (await desk.until("window.__test && window.__test.ready() && /tester@example\\.com/.test((document.querySelector('.bf-account') || {}).textContent || '')", 10000)) && (await desk.js('window.bf.getState().then((s) => s.settings.interval)')) === 35);
  await desk.js("document.querySelector('[data-tab=settings]').click()");
  await desk.shot('desktop-signed-in');
  await desk.js('window.bf.saveSettings({ interval: 40 })');
  await untilFile(fileB, (d) => d.settings.interval === 40);
  await phone.js("window.__mark = 1; window.dispatchEvent(new Event('focus'))");
  check('sign-in: the phone picks up what the desktop saved', (await phone.until('window.__mark === undefined && window.__test && window.__test.ready()')) && (await phone.js('window.bf.getState().then((s) => s.settings.interval)')) === 40);
  check('sign-in: accounts outside BREAKFIT_ALLOW are refused', await phone.js("fetch('api/login', { method: 'POST', body: JSON.stringify({ credential: 'test:stranger@example.com' }) }).then((r) => r.status === 403)"));
  check('sign-in: a forged session is refused', await phone.js("fetch('api/data', { headers: { Authorization: 'Bearer eyJ1IjoieCIsIngiOjk5OTk5OTk5OTk5OTl9.AAAA' } }).then((r) => r.status === 401)"));
  check('sign-in: one backup per day is kept', fs.readdirSync(path.dirname(fileB)).some((f) => /\.bak\.json$/.test(f)));
  // sign out: the record leaves this browser, stays on the server
  await desk.js("[...document.querySelectorAll('.bf-account .btn')].find((b) => /登出|Sign Out/.test(b.textContent)).click()");
  check('sign-out: back to the sign-in button, local record cleared', (await desk.until("window.__test && window.__test.ready() && !!document.querySelector('#bfTestSignIn')", 10000)) && (await desk.js('window.bf.getState().then((s) => s.settings.interval)')) !== 40);
  check('sign-out: the account record is still on the server', JSON.parse(fs.readFileSync(fileB, 'utf8')).settings.interval === 40);
  phone.win.destroy(); desk.win.destroy(); sB.kill();

  const failed = results.filter((r) => !r.ok);
  console.log(JSON.stringify({ passed: results.length - failed.length, failed }, null, 1));
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (_) { /* ignore */ }
  app.exit(failed.length ? 1 : 0);
}

app.on('window-all-closed', () => {});
app.whenReady().then(() => main().catch((e) => { console.error(e); app.exit(1); }));
