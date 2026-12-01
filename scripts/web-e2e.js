'use strict';
// Web build smoke test: npx electron scripts/web-e2e.js  (run npm run build:web first)
// Serves web-dist/ under /breakfit/ (like GitHub Pages), drives it in a hidden Chromium window,
// writes selftest-out/web/*.png and prints a JSON report. Exit code 1 on any failed check.
const { app, BrowserWindow } = require('electron');
const http = require('http');
const fs = require('fs');
const path = require('path');
const { lintSource, TOKENS, GROUPS, ROLES } = require('../src/main/layout-lint');
const plan = require('../plan.json');
const Dy = require('../src/core/day');
const Tm = require('../src/core/time');
const { normalizeSettings } = require('../src/core/settings');

const ROOT = path.join(__dirname, '..');
const DIST = path.join(ROOT, 'web-dist');
const OUT = path.join(ROOT, 'selftest-out', 'web');
const TYPES = { '.webmanifest': 'application/manifest+json', '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.woff': 'font/woff', '.mp4': 'video/mp4', '.jpg': 'image/jpeg', '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon' };

const results = [];
const check = (name, ok, info) => { results.push({ name, ok: !!ok, ...(info === undefined ? {} : { info }) }); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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

function serve() {
  const bad = [];
  const srv = http.createServer((req, res) => {
    const u = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (u.startsWith('/breakfit/api/')) { res.writeHead(404).end(); return; } // the self-hosted probe: a static host has no API
    if (!u.startsWith('/breakfit/')) { bad.push(u); res.writeHead(404).end(); return; }
    let f = path.join(DIST, u.slice('/breakfit/'.length));
    if (u.endsWith('/')) f = path.join(f, 'index.html');
    if (!f.startsWith(DIST) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { bad.push(u); res.writeHead(404).end(); return; }
    const data = fs.readFileSync(f);
    const range = req.headers.range && /bytes=(\d+)-(\d*)/.exec(req.headers.range);
    const type = TYPES[path.extname(f)] || 'application/octet-stream';
    if (range) {
      const a = +range[1];
      const b = range[2] ? +range[2] : data.length - 1;
      res.writeHead(206, { 'Content-Type': type, 'Content-Range': `bytes ${a}-${b}/${data.length}`, 'Accept-Ranges': 'bytes', 'Content-Length': b - a + 1 });
      res.end(data.subarray(a, b + 1));
      return;
    }
    res.writeHead(200, { 'Content-Type': type, 'Accept-Ranges': 'bytes' }).end(data);
  });
  return new Promise((r) => srv.listen(0, '127.0.0.1', () => r({ srv, bad, port: srv.address().port })));
}

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  const { srv, bad, port } = await serve();
  const base = `http://127.0.0.1:${port}/breakfit/`;
  const errors = [];
  const win = quiet(new BrowserWindow({
    focusable: false, skipTaskbar: true,
    show: false, useContentSize: true, width: 1366, height: 768, paintWhenInitiallyHidden: true,
    webPreferences: { partition: `bfweb-${Date.now()}`, backgroundThrottling: false, offscreen: false },
  }));
  win.webContents.on('console-message', (e) => { if (e.level === 'error' || e.level === 3) errors.push(e.message); });
  const js = (code) => win.webContents.executeJavaScript(code);
  const until = async (expr, ms = 8000) => {
    const t = Date.now() + ms;
    while (Date.now() < t) {
      try { if (await js(expr)) return true; } catch (_) { /* navigating */ }
      await sleep(100);
    }
    return false;
  };
  const shot = async (name) => {
    await sleep(350);
    const img = await win.webContents.capturePage(undefined, { stayHidden: true });
    fs.writeFileSync(path.join(OUT, `${name}.png`), img.toPNG());
  };
  const frame = (expr) => `(() => { const f = document.querySelector('.bf-window'); const w = f && f.contentWindow; return w ? (${expr}) : null; })()`;
  const size = async (w, h) => { win.setContentSize(w, h); await sleep(300); };

  await win.loadURL(base);
  check('main page ready', await until('window.__test && window.__test.ready()'));
  check('url stays under /breakfit/', (await js('location.pathname')) === '/breakfit/');
  check('desktop-only row hidden', await js("getComputedStyle(document.querySelector('#sLaunch').closest('.field')).display === 'none'"));
  check('fonts loaded', await js("document.fonts.ready.then(() => document.fonts.check('17px Inter') && document.fonts.check('24px \"Material Symbols Outlined\"'))"));

  // tabs, desktop 1366×768
  await shot('desktop-today');
  for (const t of ['history', 'settings']) { await js(`__test.tab('${t}')`); await shot(`desktop-${t}`); }

  // persistence: light theme + a note survive reload
  await js("document.querySelector('#sTheme [data-t=light]').click()");
  await until("document.documentElement.dataset.theme === 'light'");
  await js('__test.tab("today")');
  const key = await js('bf.getState().then((s) => s.today)');
  await js(`bf.setNote('${key}', 'web-e2e note')`);
  win.webContents.reload();
  check('reload: ready', await until('window.__test && window.__test.ready()'));
  check('reload: theme kept', (await js('document.documentElement.dataset.theme')) === 'light');
  check('reload: note kept', (await js(`bf.getDay('${key}').then((d) => d.day && d.day.note)`)) === 'web-e2e note');
  await shot('desktop-today-light');

  // language: English applies live and survives reload, then back to 繁中 for the rest
  await js("__test.tab('settings'); document.querySelector('#sLang [data-l=en]').click()");
  check('lang: English live', await until("document.documentElement.lang === 'en' && document.querySelector('[data-tab=today] .nav-label').textContent === 'Today'"));
  await shot('desktop-settings-en');
  win.webContents.reload();
  check('lang: kept after reload', await until("window.__test && window.__test.ready() && document.documentElement.lang === 'en'"));
  await js("document.querySelector('#sLang [data-l=zh]').click(); __test.tab('today')");
  check('lang: back to 繁中', await until("/^zh/.test(document.documentElement.lang)"));

  // test break: demo → work → rest, then leave
  await js("document.querySelector('#testBreakBtn').click()");
  check('overlay frame opens', await until(frame('w.__test && w.__test.ready()')));
  check('page behind overlay is inert', await js("document.querySelector('#content').inert === true"));
  const phases = await js(frame('w.__test.steps()'));
  check('overlay steps', Array.isArray(phases) && phases.length > 0, phases);
  await shot('desktop-break-intro');
  // real click on the primary button: user gesture → fullscreen request
  const r = await js(frame("(() => { const b = w.document.querySelector('#pPri .btn'); const r = b.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()"));
  win.webContents.sendInputEvent({ type: 'mouseDown', x: Math.round(r.x), y: Math.round(r.y), button: 'left', clickCount: 1 });
  win.webContents.sendInputEvent({ type: 'mouseUp', x: Math.round(r.x), y: Math.round(r.y), button: 'left', clickCount: 1 });
  await sleep(600);
  check('start click advanced phase', (await js(frame('w.__test.phase()'))) !== 'intro', await js(frame('w.__test.phase()')));
  check('fullscreen asked for on Start click (quiet() stubs the real thing)', await until("window.__fsAsked === 'IFRAME'", 2000));
  for (const k of ['demo', 'work', 'rest']) {
    const ok = await js(frame(`w.__test.show('${k}')`));
    if (ok) await shot(`desktop-break-${k}`);
    else check(`phase ${k} exists`, false);
  }
  await js(frame("w.bf.end('abort')"));
  check('overlay closes', await until('!document.querySelector(".bf-window")'));
  check('page usable again', await js("document.querySelector('#content').inert === false"));
  await js('document.fullscreenElement && document.exitFullscreen()');

  // ---------- phone (DESIGN.md §5 phone, §4 web overlay) ----------
  for (const f of fs.readdirSync(OUT)) if (/^phone-/.test(f)) fs.unlinkSync(path.join(OUT, f)); // no stale shots
  check('pwa: manifest linked (standalone, 4 icons)', await js("fetch(document.querySelector('link[rel=manifest]').href).then((r) => r.json()).then((m) => m.display === 'standalone' && m.icons.length >= 4 && m.icons.every((i) => !i.src.startsWith('/')))"));
  check('pwa: service worker active (localhost)', await js("Promise.race([navigator.serviceWorker.ready.then((r) => !!r.active), new Promise((r) => setTimeout(() => r(false), 8000))])"));
  check('pwa: icons served', await js("Promise.all(['assets/icon/icon-192.png', 'assets/icon/icon-maskable-512.png', 'assets/icon/apple-touch-icon.png'].map((p) => fetch(p).then((r) => r.ok))).then((a) => a.every(Boolean))"));
  // 提示音: a switch in 設定 (both hosts), saved as settings.sound
  await js("__test.tab('settings'); document.querySelector('#sSound').click()");
  check('sound switch saves false', await until("bf.getState().then((s) => s.settings.sound === false && !document.querySelector('#sSound').classList.contains('on'))", 3000));
  await js("document.querySelector('#sSound').click()");
  check('sound switch saves true', await until("bf.getState().then((s) => s.settings.sound === true && document.querySelector('#sSound').classList.contains('on'))", 3000));

  // Seed: today = 第 1 天 with breaks still ahead and 2 sets done, plus two weeks of records with
  // reps, so the menu, the week strip and the totals show real numbers.
  const seedMin = await js('bf.getState().then((s) => { const d = new Date(s.now); return d.getHours() * 60 + d.getMinutes(); })');
  const hmOf = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
  await js(`bf.saveSettings({ theme: 'dark', lang: 'zh', start: '${hmOf(Math.max(0, Math.min(seedMin - 1, 23 * 60 + 57)))}', end: '23:59', interval: 30 }).then(() => bf.setCycleToday(0)).then(() => true)`);
  await js('bf.breakNow()');
  if (await until(frame('w.__test && w.__test.ready()'))) {
    await js(frame("w.bf.payload().then((p) => { const u = p.items.find((i) => i.type === 'reps'); return u && w.bf.setDone(u.unitId, 12).then(() => w.bf.setDone(u.unitId, 10)); })"));
    await js(frame("w.bf.end('abort')"));
    await until('!document.querySelector(".bf-window")');
  }
  const DATA_KEY = 'breakfit:/userData/data.json';
  const raw = JSON.parse(await js(`localStorage.getItem(${JSON.stringify(DATA_KEY)})`));
  const today = await js('bf.getState().then((s) => s.today)');
  for (let k = 1; k <= 13; k++) {
    const key = Tm.addDays(today, -k);
    const d = Dy.createDay(key, normalizeSettings(raw.settings), plan);
    d.units.forEach((u, i) => {
      const n = k % 5 === 2 ? Math.floor(u.targetSets / 2) : u.targetSets; // every 5th day falls short
      for (let s = 0; s < n; s++) Dy.recordSet(d, u.id, 8 + ((k + i + s) % 8));
    });
    d.slots.forEach((s) => { s.status = 'done'; });
    raw.days[key] = d;
  }
  await js(`localStorage.setItem(${JSON.stringify(DATA_KEY)}, ${JSON.stringify(JSON.stringify(raw))}); location.reload(); true`);
  await sleep(500);
  check('seeded: today is 第 1 天 with a break ahead', await until("window.__test && window.__test.ready() && bf.getState().then((s) => s.day.planDay === 'd1' && !!s.upNext && s.done === 2 && s.menu.length === s.day.units.length)", 10000));
  const tot = await js('bf.getState().then((s) => ({ passed: s.totals.passed, sets: s.totals.sets, reps: s.totals.reps, best: Object.keys(s.totals.best).length, week: s.week.length }))');
  check('seeded: totals + week', tot.passed >= 3 && tot.reps > 0 && tot.best > 0 && tot.week === 7, tot);

  // every phone size × theme × language: 今天 / 記錄 / 設定 (top + bottom), the rest-day and
  // day-complete 今天, and the break's intro / work / rest — layout lint (DESIGN.md §10) + PNGs
  const settle = () => js('document.fonts.ready.then(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true)))))');
  const mainLint = () => js(`${lintSource}(${JSON.stringify({ kind: 'main', tokens: TOKENS, groups: GROUPS, roles: ROLES })})`);
  const overlayFrame = () => win.webContents.mainFrame.framesInSubtree.find((f) => /overlay\.html/.test(f.url));
  const phone = [];
  const phoneChecks = { keycaps: [], menu: [], cta: [], clip: [] };
  const SIZES = [[390, 844], [360, 740], [430, 932], [844, 390]];
  for (const [pw, ph] of SIZES) {
    await size(pw, ph);
    const tag = `${pw}x${ph}`;
    for (const theme of ['dark', 'light']) {
      await js(`bf.saveSettings({ theme: '${theme}' }).then(() => true)`);
      await until(`document.documentElement.dataset.theme === '${theme}'`);
      for (const lang of ['zh', 'en']) {
        await js(`bf.saveSettings({ lang: '${lang}' }).then(() => true)`);
        await until(`document.documentElement.lang.startsWith('${lang}')`);
        const at = `${tag} ${theme} ${lang}`;
        for (const tab of ['today', 'history', 'settings']) {
          for (const y of [0, 100000]) {
            await js(`__test.tab('${tab}'); __test.scroll(${y})`);
            await settle();
            await sleep(150);
            const res = await mainLint();
            for (const i of res.issues) phone.push(`${at} ${tab}${y ? '-bottom' : ''}: ${i.rule} ${i.sel} "${i.text}" ${i.msg}`);
            if (!y) await shot(`phone-${tag}-${theme}-${lang}-${tab}`);
          }
        }
        await js("__test.tab('today'); __test.scroll(0)");
        phoneChecks.menu.push(await js("getComputedStyle(document.querySelector('#todayMenu')).display !== 'none' && getComputedStyle(document.querySelector('#hero')).display === 'none' && document.querySelectorAll('#todayMenu .m-row').length > 0") || at);
        if (pw <= 600) phoneChecks.cta.push(await js("(() => { const b = document.querySelector('#ctaBreak').getBoundingClientRect(); const s = document.querySelector('#side').getBoundingClientRect(); return b.height >= 44 && b.bottom <= s.top + 1 && b.bottom > innerHeight - 160; })()") || at);
        for (const kind of ['rest', 'done']) {
          await js(`__test.hero('${kind}')`);
          await settle();
          const res = await mainLint();
          for (const i of res.issues) phone.push(`${at} today-${kind}: ${i.rule} ${i.sel} "${i.text}" ${i.msg}`);
          await shot(`phone-${tag}-${theme}-${lang}-today-${kind}`);
        }
        await js('__test.hero(null)');
        // the break (a test break: same screens, nothing recorded)
        await js('bf.testBreak()');
        if (!(await until(frame('w.__test && w.__test.ready()')))) { phone.push(`${at} break: overlay did not open`); continue; }
        for (const k of ['intro', 'work', 'rest']) {
          await js(frame(`w.__test.show('${k}')`));
          await sleep(k === 'intro' ? 1200 : 200); // intro = the freshly opened frame's first paint
          const f = overlayFrame();
          const res = f ? await f.executeJavaScript(`document.fonts.ready.then(() => (${lintSource})(${JSON.stringify({ kind: 'overlay', tokens: TOKENS, groups: GROUPS, roles: ROLES })}))`) : { issues: [{ rule: '-', sel: '-', text: '', msg: 'no overlay frame' }] };
          for (const i of res.issues) phone.push(`${at} break-${k}: ${i.rule} ${i.sel} "${i.text}" ${i.msg}`);
          if (k === 'intro') {
            phoneChecks.keycaps.push(await js(frame("[...w.document.querySelectorAll('kbd')].every((x) => !x.offsetParent)")) || at);
            // portrait: the clip spans the width at the top; landscape: the clip is left of the panel
            phoneChecks.clip.push(await js(frame(`(() => { const c = w.document.querySelector('#clipMain').getBoundingClientRect(); const p = w.document.querySelector('#panel').getBoundingClientRect();
              return ${pw > ph} ? c.right <= p.left + 1 && c.width > 300 : Math.abs(c.width - w.innerWidth) < 1 && c.top < 60 && p.top >= c.bottom - 1; })()`)) || at);
          }
          await shot(`phone-${tag}-${theme}-${lang}-break-${k}`);
        }
        await js(frame("w.bf.end('abort')"));
        await until('!document.querySelector(".bf-window")');
      }
    }
  }
  check(`phone layout lint 0 (${SIZES.map((s) => s.join('×')).join(', ')} × dark, light × 繁中, English)`, phone.length === 0, phone.slice(0, 60));
  for (const [k, v] of Object.entries(phoneChecks)) check(`phone: ${k}`, v.every((x) => x === true), v.filter((x) => x !== true));
  await js("bf.saveSettings({ lang: 'zh', theme: 'dark' }).then(() => true)");
  await size(390, 844);
  await js("__test.tab('today'); __test.scroll(0)");
  const pause = await js("!!document.querySelector('.bf-dock .nav-item')");
  if (pause) {
    await js("document.querySelector('.bf-dock .nav-item').click()");
    await shot('phone-pause-menu');
    await js("document.querySelector('.bf-menu').hidden = true");
  }
  // 休息顯示 is desktop-only: the row is hidden and a saved 'pip' still opens the in-page layer
  check('web: 休息顯示 row hidden', await js("getComputedStyle(document.querySelector('#sView').closest('.field')).display === 'none'"));
  await js("bf.saveSettings({ breakView: 'pip' }).then(() => true)");
  await js("document.querySelector('#testBreakBtn').click()");
  await until(frame('w.__test && w.__test.ready()'));
  check('web ignores breakView (pip saved → full in-page break, no view buttons)', await js(frame("w.document.documentElement.dataset.view === 'full' && [...w.document.querySelectorAll('.vbtn, #minBtn')].every((b) => !b.offsetParent)")));
  await sleep(1200); // the freshly opened frame's first paint
  await shot('phone-break-intro');
  for (const k of ['work', 'rest']) { await js(frame(`w.__test.show('${k}')`)); await shot(`phone-break-${k}`); }
  await js(frame("w.bf.end('abort')"));
  await until('!document.querySelector(".bf-window")');

  // scheduler: ?fast (1 min = 1 s, starts 10:59) must open the 11:00 break by itself
  await size(1366, 768);
  await win.loadURL(`${base}?fast`);
  await until('window.__test && window.__test.ready()');
  check('scheduled break opens by itself (?fast)', await until(frame('w.__test && w.__test.ready()'), 15000));
  check('scheduled break is a slot', (await js(frame('w.bf.payload().then((p) => p.mode)'))) === 'slot');
  await shot('desktop-fast-slot');
  await js(frame("w.bf.end('skip')"));
  check('slot closes', await until('!document.querySelector(".bf-window")'));
  // pause control from the tray menu is present while the day is pending
  check('pause control present', await until("!!document.querySelector('.bf-dock .nav-item')", 3000));
  await js("document.querySelector('.bf-dock .nav-item').click()");
  check('pause menu lists items', (await js("document.querySelectorAll('.bf-menu .bf-mi').length")) >= 4);
  await shot('desktop-pause-menu');
  await js("document.querySelector('.bf-menu .bf-mi').click()"); // first item = shortest pause
  check('pause applied', await until("bf.getState().then((s) => s.day.pausedUntil != null)", 3000));

  // last break of the ?fast day: move the schedule so the only slot is 2 virtual minutes ahead (= the
  // last break); it owes all of 第 1 天 + the end-of-day stretch. Walk the stretch with Space.
  const nowMin = await js('bf.getState().then((s) => { const d = new Date(s.now); return d.getHours() * 60 + d.getMinutes(); })');
  const hm = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
  await js(`bf.saveSettings({ start: '${hm(nowMin + 2)}', end: '${hm(nowMin + 2)}' }).then(() => true)`);
  check('last break opens by itself (?fast)', await until(frame('w.__test && w.__test.ready()'), 15000));
  const lp = await js(frame('w.bf.payload().then((p) => ({ isLast: p.isLast, mode: p.mode, items: p.items.map((i) => i.unitId) }))'));
  check('last break: slot, isLast, stretch after the training', lp && lp.isLast && lp.mode === 'slot' && lp.items[lp.items.length - 1] === 'stretch', lp);
  check('stretch preview reachable', await js(frame("w.__test.show('stretchPreview')")));
  await shot('desktop-last-stretch-preview');
  const walked = [];
  for (let i = 0; i < 20; i++) {
    await sleep(450);
    const ph = await js(frame("w.__test.key(' ')"));
    walked.push(ph);
    if (ph === 'hold' && walked.filter((x) => x === 'hold').length === 1) {
      check('hold: side + clip (or placeholder) + primary 下一個', await js(frame("w.document.getElementById('pMeta').textContent.startsWith('右側') && !!w.document.querySelector('#clipMain video[src*=\"stretch_\"], #clipMain .ph') && w.document.querySelector('#pPri .btn').id === 'holdNext'")));
      await shot('desktop-last-stretch-hold');
    }
    if (ph === 'finish') break;
  }
  check('Space walks preview → hold per side to finish', walked[walked.length - 1] === 'finish' && walked.filter((x) => x === 'hold').length === 5, walked.join(','));
  check('stretch recorded', await until("bf.getState().then((s) => s.day.units.find((u) => u.id === 'stretch').doneSets === 1)", 3000));
  await shot('desktop-last-stretch-finish');
  await js(frame("w.bf.end('done')"));
  check('last break closes; sets left → today fails', await until("!document.querySelector('.bf-window') && bf.getState().then((s) => s.day.status === 'fail')", 4000));

  check('no 404s', bad.length === 0, bad.slice(0, 10));
  check('no console errors', errors.length === 0, errors.slice(0, 10));
  srv.close();
  const failed = results.filter((x) => !x.ok);
  console.log(JSON.stringify({ passed: results.length - failed.length, failed }, null, 1));
  app.exit(failed.length ? 1 : 0);
}

app.whenReady().then(() => main().catch((e) => { console.error(e); app.exit(2); }));
