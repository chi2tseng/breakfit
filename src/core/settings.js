'use strict';

const DEFAULT_SETTINGS = Object.freeze({
  start: '10:00',
  end: '21:00',
  interval: 60,
  activeWeekdays: [1, 2, 3, 4, 5], // 0 = 週日 … 6 = 週六
  demoSec: 8,
  showDemo: true, // false: the break skips every demo countdown + circuit preview (video still loops)
  sound: true, // break chimes, countdown beeps and (web) the rest-end cue; false = silent breaks
  theme: 'dark', // 'dark' (green accent) | 'light' (orange accent)
  lang: 'zh', // 'zh' (繁中) | 'en' (English)
  breakView: 'pip', // how every break opens: 'pip' (small, on top, mouse-only) | 'window' | 'full'; the web build ignores it
  windowBounds: null, // { x, y, width, height } (DIP) where the windowed break was last left
  pipBounds: null, // same, for the PIP
  notifyEmptySlots: true,
  autoLaunch: true, // SPEC 2026-09-24: default ON (registered only in packaged builds)
  cycleAnchor: null, // { date: 'YYYY-MM-DD', index: 0..3 }
  overrides: {}, // { unitId: { sets, reps: [a, b] } }
  installedDate: null,
});

function clampInt(v, lo, hi, dflt) {
  const n = Math.round(Number(v));
  if (!Number.isFinite(n)) return dflt;
  return Math.min(hi, Math.max(lo, n));
}

// A saved window rectangle: four finite numbers (rounded), positive size; anything else → null.
function normalizeBounds(b) {
  if (!b || typeof b !== 'object') return null;
  const r = {};
  for (const k of ['x', 'y', 'width', 'height']) {
    const n = Number(b[k]);
    if (b[k] === null || b[k] === '' || !Number.isFinite(n)) return null;
    r[k] = Math.round(n);
  }
  return r.width > 0 && r.height > 0 ? r : null;
}

function normalizeSettings(raw = {}) {
  const s = { ...DEFAULT_SETTINGS, ...raw };
  s.activeWeekdays = Array.isArray(s.activeWeekdays)
    ? [...new Set(s.activeWeekdays.map(Number).filter((d) => d >= 0 && d <= 6))].sort()
    : [...DEFAULT_SETTINGS.activeWeekdays];
  s.interval = clampInt(s.interval, 5, 600, 60);
  s.demoSec = clampInt(s.demoSec, 5, 10, 8);
  if (!/^\d{1,2}:\d{2}$/.test(s.start)) s.start = DEFAULT_SETTINGS.start;
  if (!/^\d{1,2}:\d{2}$/.test(s.end)) s.end = DEFAULT_SETTINGS.end;
  s.notifyEmptySlots = !!s.notifyEmptySlots;
  s.autoLaunch = !!s.autoLaunch;
  s.showDemo = s.showDemo == null ? DEFAULT_SETTINGS.showDemo : !!s.showDemo;
  s.sound = s.sound == null ? DEFAULT_SETTINGS.sound : !!s.sound;
  s.theme = s.theme === 'light' ? 'light' : 'dark';
  s.lang = s.lang === 'en' ? 'en' : 'zh';
  s.breakView = ['pip', 'window', 'full'].includes(s.breakView) ? s.breakView : 'pip';
  s.windowBounds = normalizeBounds(s.windowBounds);
  s.pipBounds = normalizeBounds(s.pipBounds);
  s.overrides = s.overrides && typeof s.overrides === 'object' ? { ...s.overrides } : {};
  return s;
}

module.exports = { DEFAULT_SETTINGS, normalizeSettings };
