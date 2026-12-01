'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

const plan = require('../plan.json');
const D = require('../src/core/day');
const { workoutTotals, weekStrip } = require('../src/core/totals');
const { normalizeSettings, DEFAULT_SETTINGS } = require('../src/core/settings');

// 2026-09-21 is a Monday; anchor it as 第 1 天.
const MON = '2026-09-21';
const settings = normalizeSettings({ cycleAnchor: { date: MON, index: 0 } });
const day = (key) => D.createDay(key, settings, plan);
const finishAll = (d, reps = 10) => {
  for (const u of d.units) while (u.doneSets < u.targetSets) D.recordSet(d, u.id, u.type === 'reps' ? reps : 0);
};

test('settings: sound defaults on and normalises to a boolean', () => {
  assert.equal(DEFAULT_SETTINGS.sound, true);
  assert.equal(normalizeSettings({}).sound, true);
  assert.equal(normalizeSettings({ sound: null }).sound, true);
  assert.equal(normalizeSettings({ sound: undefined }).sound, true);
  assert.equal(normalizeSettings({ sound: false }).sound, false);
  assert.equal(normalizeSettings({ sound: 0 }).sound, false);
  assert.equal(normalizeSettings({ sound: 'yes' }).sound, true);
  assert.equal(normalizeSettings({ ...normalizeSettings({ sound: false }), demoSec: 6 }).sound, false);
});

test('totals: empty history is all zero', () => {
  assert.deepEqual(workoutTotals({}, MON), { passed: 0, sets: 0, reps: 0, best: {} });
  assert.deepEqual(workoutTotals(undefined, MON), { passed: 0, sets: 0, reps: 0, best: {} });
});

test('totals: passed days, sets (stretch excluded, rounds count), reps and best set per move', () => {
  const a = day(MON); // 第 1 天
  finishAll(a, 10);
  const first = a.units.find((u) => u.type === 'reps');
  D.setReps(a, first.id, 0, 15); // one better set
  const b = day('2026-09-22'); // 第 2 天, half done → fails once it is in the past
  const bu = b.units.find((u) => u.type === 'reps');
  D.recordSet(b, bu.id, 12);
  D.recordSet(b, bu.id, 9);
  const c = day('2026-09-23'); // 第 3 天: circuit rounds, no reps
  const round = c.units.find((u) => u.type === 'circuit');
  D.recordSet(c, round.id, 0);
  const days = { [MON]: a, '2026-09-22': b, '2026-09-23': c };
  const r = workoutTotals(days, '2026-09-24');

  const trainA = a.units.filter((u) => !D.isStretch(u));
  const setsA = trainA.reduce((n, u) => n + u.targetSets, 0);
  const repsA = trainA.filter((u) => u.type === 'reps').reduce((n, u) => n + u.targetSets * 10, 0) + 5;
  assert.equal(r.passed, 1);
  assert.equal(r.sets, setsA + 2 + 1);
  assert.equal(r.reps, repsA + 12 + 9);
  assert.equal(r.best[first.id], 15);
  assert.equal(r.best[bu.id], 12);
  assert.equal(r.best[round.id], undefined); // a circuit round has no reps
  assert.ok(!('stretch' in r.best));
});

test('totals: 加練 sets count, future days and junk reps do not', () => {
  const a = day(MON);
  const u = a.units.find((x) => x.type === 'reps');
  D.recordSet(a, u.id, 8);
  u.reps.push('x', -3, 0);
  D.recordExtra(a, '2026-09-21T12:00:00.000Z', { planDay: 'd2', sets: 18, sec: 2400 });
  const future = day('2026-09-28');
  finishAll(future);
  const r = workoutTotals({ [MON]: a, '2026-09-28': future }, MON);
  assert.equal(r.sets, 1 + 18);
  assert.equal(r.reps, 8);
  assert.equal(r.best[u.id], 8);
  assert.equal(r.passed, 0);
});

test('week strip: Sunday-first week around today, future after today', () => {
  const history = {
    '2026-09-20': { status: 'off' },
    [MON]: { status: 'pass' },
    '2026-09-22': { status: 'fail' },
    '2026-09-23': { status: 'pending' },
  };
  const w = weekStrip(history, '2026-09-23'); // a Wednesday
  assert.equal(w.length, 7);
  assert.equal(w[0].date, '2026-09-20');
  assert.equal(w[6].date, '2026-09-26');
  assert.deepEqual(w.map((x) => x.status), ['off', 'pass', 'fail', 'pending', 'future', 'future', 'future']);
  assert.deepEqual(w.map((x) => x.today), [false, false, false, true, false, false, false]);
  // a past day without a summary (before the first record)
  assert.equal(weekStrip({}, '2026-09-26')[0].status, 'none');
  // Sunday itself starts its own week
  assert.equal(weekStrip({}, '2026-09-27')[0].date, '2026-09-27');
});
