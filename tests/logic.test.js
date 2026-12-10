import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as L from '../docs/logic.js';

const uid = (n) => `user-${n}`;
const staff = (n, max = null) => ({ id: uid(n), max_hours_week: max });
const sh = (n, date, s, e, brk = 0, published = false) => ({ user_id: uid(n), date, start_min: s, end_min: e, break_min: brk, published });

test('日付ユーティリティ', () => {
  assert.equal(L.weekStart('2026-11-08'), '2026-11-02'); // 日曜 → 前の月曜
  assert.equal(L.weekStart('2026-11-09'), '2026-11-09');
  assert.equal(L.monthRange('2026-02').to, '2026-02-28');
  assert.equal(L.monthRange('2028-02').to, '2028-02-29');
  assert.equal(L.monthRange('2026-12').to, '2026-12-31');
  assert.equal(L.isDate('2026-02-30'), false);
});

test('休憩の自動設定と深夜時間', () => {
  assert.equal(L.defaultBreak(540), 60);
  assert.equal(L.defaultBreak(420), 45);
  assert.equal(L.defaultBreak(300), 0);
  const night = { start_min: 1080, end_min: 1680, break_min: 0 }; // 18:00-28:00
  assert.equal(L.workMinutes(night), 600);
  assert.equal(L.nightMinutes(night), 360);
});

test('集計: 人件費は深夜25%割増を含み、週上限超過を検出', () => {
  const users = [{ id: uid(1), name: 'A', hourly_wage: 1000, max_hours_week: 10, active: true }];
  const shifts = [sh(1, '2026-11-12', 1080, 1680), sh(1, '2026-11-13', 540, 1020, 60)];
  const r = L.summarize('2026-11', users, shifts).rows[0];
  assert.equal(r.work_min, 600 + 420);
  assert.equal(r.cost, Math.round(1000 * 17 + 1000 * 0.25 * 6));
  assert.equal(r.days, 2);
  assert.equal(r.over_weeks.length, 1);
  // シフトのない無効ユーザーは表示されない
  assert.equal(L.summarize('2026-11', [{ id: 'x', name: 'X', active: false }], []).rows.length, 0);
});

test('必要人数の不足検出', () => {
  const reqs = [{ weekday: 1, start_min: 600, end_min: 720, headcount: 2 }];
  const c = L.coverage('2026-11-09', '2026-11-09', reqs, [sh(1, '2026-11-09', 540, 1080)]);
  assert.deepEqual(c['2026-11-09'].shortages, [{ start_min: 600, end_min: 720, required: 2, have: 1 }]);
});

const weekdayReqs = [1, 2, 3, 4, 5].map((w) => ({ weekday: w, start_min: 660, end_min: 840, headcount: 2 }));
const mon = L.dateRange('2026-11-09', '2026-11-13');
const allOk = (ids) => ids.flatMap((n) => mon.map((d) => ({ user_id: uid(n), date: d, status: 'ok' })));

test('自動作成: 不足を全て埋め、希望不可の日は避け、週上限を守る', () => {
  const people = [staff(0), staff(1), staff(2), staff(3, 8)];
  const availability = allOk([0, 1, 2, 3]).map((a) => (a.user_id === uid(0) && a.date === '2026-11-11' ? { ...a, status: 'ng' } : a));
  const { items, unfilled } = L.generateShifts({ from: '2026-11-09', to: '2026-11-13', staff: people, reqs: weekdayReqs, shifts: [], availability });
  assert.deepEqual(unfilled, []);
  const cov = L.coverage('2026-11-09', '2026-11-13', weekdayReqs, items);
  for (const d of mon) assert.deepEqual(cov[d].shortages, [], d);
  assert.equal(items.filter((i) => i.user_id === uid(0) && i.date === '2026-11-11').length, 0);
  const d = items.filter((i) => i.user_id === uid(3)).reduce((a, s) => a + L.workMinutes(s), 0);
  assert.ok(d <= 480, `週上限超過 ${d}`);
  const tot = [0, 1, 2].map((n) => items.filter((i) => i.user_id === uid(n)).reduce((a, s) => a + L.workMinutes(s), 0));
  assert.ok(Math.max(...tot) - Math.min(...tot) <= 360, `偏り ${tot}`);
});

test('自動作成: 希望未入力は割り当てず、オプションで可として扱える', () => {
  const args = { from: '2026-11-09', to: '2026-11-09', staff: [staff(0), staff(1)], reqs: weekdayReqs, shifts: [], availability: [] };
  const r1 = L.generateShifts(args);
  assert.equal(r1.items.length, 0);
  assert.equal(r1.unfilled.length, 1);
  const r2 = L.generateShifts({ ...args, includeUnsubmitted: true });
  assert.equal(r2.items.length, 2);
  assert.equal(r2.unfilled.length, 0);
});

test('自動作成: 既存シフトを数えて二重に作らない・既存と重ならない', () => {
  const people = [staff(0), staff(1), staff(2)];
  const existing = [sh(0, '2026-11-09', 660, 840, 0, true)]; // 1人は既に確保済み
  const r = L.generateShifts({ from: '2026-11-09', to: '2026-11-09', staff: people, reqs: weekdayReqs, shifts: existing, availability: allOk([0, 1, 2]) });
  assert.equal(r.items.length, 1);
  assert.notEqual(r.items[0].user_id, uid(0));
  const full = L.generateShifts({ from: '2026-11-09', to: '2026-11-09', staff: people, reqs: weekdayReqs, shifts: [...existing, sh(1, '2026-11-09', 660, 840)], availability: allOk([0, 1, 2]) });
  assert.equal(full.items.length, 0);
});

test('自動作成: 時間指定の希望は指定時間内のみ・長い不足区間は結合される', () => {
  const reqs = [{ weekday: 1, start_min: 600, end_min: 1320, headcount: 1 }]; // 10-22時 1人
  const av = [{ user_id: uid(0), date: '2026-11-09', status: 'time', start_min: 1020, end_min: 1320 }];
  const r = L.generateShifts({ from: '2026-11-09', to: '2026-11-09', staff: [staff(0)], reqs, shifts: [], availability: av });
  assert.deepEqual(r.items.map((i) => [i.start_min, i.end_min]), []); // 10時から必要だが17時開始の人しかいないので先頭は埋まらない
  assert.equal(r.unfilled[0].start_min, 600);
  // 全日OKなら 10-18(8h上限) + 18-22 を別の人で、または同一人物なら結合
  const r2 = L.generateShifts({ from: '2026-11-09', to: '2026-11-09', staff: [staff(0), staff(1)], reqs, shifts: [], availability: allOk([0, 1]).filter((a) => a.date === '2026-11-09') });
  assert.equal(r2.unfilled.length, 0);
  assert.equal(r2.items.reduce((a, i) => a + (i.end_min - i.start_min), 0), 720);
  assert.ok(r2.items.every((i) => i.end_min - i.start_min <= 480));
});
