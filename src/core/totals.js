'use strict';
// 記錄 totals a workout app shows (web phone, DESIGN.md §5): days passed, sets, reps, the best single
// set per exercise, and the this-week strip. Pure: day records (src/core/day.js) and history
// summaries (src/core/stats.js) in, plain numbers out.
const { gradeDay, isStretch } = require('./day');
const { addDays, weekdayOf } = require('./time');

// days: { 'YYYY-MM-DD': dayRecord }. Days after todayKey are ignored.
// sets = training sets done (a circuit round counts as one set, the stretch never) + 加練 sets;
// reps = every rep logged on a rep set; best = { unitId: most reps in one set } (rep moves only).
function workoutTotals(days, todayKey) {
  let passed = 0;
  let sets = 0;
  let reps = 0;
  const best = {};
  for (const [key, day] of Object.entries(days || {})) {
    if (!day || key > todayKey) continue;
    const units = Array.isArray(day.units) ? day.units : [];
    if (units.length && gradeDay(day, key, todayKey) === 'pass') passed += 1;
    for (const u of units) {
      if (isStretch(u)) continue;
      sets += Math.max(0, Math.min(u.doneSets || 0, u.targetSets || 0));
      if (u.type === 'circuit') continue;
      for (const r of Array.isArray(u.reps) ? u.reps : []) {
        const n = Number(r);
        if (!Number.isFinite(n) || n <= 0) continue;
        reps += n;
        if (!(best[u.id] >= n)) best[u.id] = n;
      }
    }
    for (const e of day.events || []) {
      if (e && e.type === 'extra_session' && e.detail) sets += Math.max(0, Number(e.detail.sets) || 0);
    }
  }
  return { passed, sets, reps, best };
}

// The calendar week (Sunday first, like the 記錄 calendar) that holds todayKey: one entry per day,
// status from the history summaries ('pass' | 'fail' | 'pending' | 'rest' | 'off'), 'none' for a
// past day without a summary and 'future' after today.
function weekStrip(history, todayKey) {
  const start = addDays(todayKey, -weekdayOf(todayKey));
  return Array.from({ length: 7 }, (_, i) => {
    const date = addDays(start, i);
    const h = history && history[date];
    const status = date > todayKey ? 'future' : h ? h.status : 'none';
    return { date, status, today: date === todayKey };
  });
}

module.exports = { workoutTotals, weekStrip };
