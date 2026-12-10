// 集計・必要人数チェック・自動作成(DBに依存しない純粋関数。ブラウザとNodeの両方で動く)

export const BLOCK = 30; // 分
export const NBLOCKS = 60; // 0:00 〜 30:00
export const MAX_MIN = NBLOCKS * BLOCK;

/* ---------- 日付(YYYY-MM-DD文字列。UTC計算でタイムゾーンの影響なし) ---------- */
export const isDate = (s) =>
  typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && new Date(s + 'T00:00:00Z').toISOString().slice(0, 10) === s;
export const dateAdd = (s, n) => {
  const d = new Date(s + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
export const weekday = (s) => new Date(s + 'T00:00:00Z').getUTCDay();
export const weekStart = (s) => dateAdd(s, -((weekday(s) + 6) % 7)); // 月曜始まり
export const daysBetween = (a, b) => Math.round((new Date(b + 'T00:00:00Z') - new Date(a + 'T00:00:00Z')) / 864e5);
export const dateRange = (from, to) => {
  const out = [];
  for (let d = from; d <= to; d = dateAdd(d, 1)) out.push(d);
  return out;
};
export const monthRange = (ym) => ({ from: ym + '-01', to: dateAdd(dateAdd(ym + '-01', 40).slice(0, 8) + '01', -1) });

/* ---------- 勤務時間 ---------- */
export const defaultBreak = (len) => (len > 480 ? 60 : len > 360 ? 45 : 0);
export const workMinutes = (s) => Math.max(0, s.end_min - s.start_min - s.break_min);
const overlap = (a1, a2, b1, b2) => Math.max(0, Math.min(a2, b2) - Math.max(a1, b1));
// 22:00〜翌5:00 を深夜帯とする
export const nightMinutes = (s) =>
  Math.min(workMinutes(s), overlap(s.start_min, s.end_min, 0, 300) + overlap(s.start_min, s.end_min, 1320, 1740));

/* ---------- 必要人数カバレッジ ---------- */
export const groupRequirements = (reqs) => {
  const by = Array.from({ length: 7 }, () => []);
  for (const r of reqs) by[r.weekday].push(r);
  return by;
};

const blockRange = (start, end) => [Math.max(0, Math.floor(start / BLOCK)), Math.min(NBLOCKS, Math.ceil(end / BLOCK))];

export function coverageForDate(date, reqByWd, shifts) {
  const req = new Array(NBLOCKS).fill(0);
  const have = new Array(NBLOCKS).fill(0);
  for (const r of reqByWd[weekday(date)] || []) {
    const [a, b] = blockRange(r.start_min, r.end_min);
    for (let i = a; i < b; i++) req[i] = Math.max(req[i], r.headcount);
  }
  for (const s of shifts) {
    const [a, b] = blockRange(s.start_min, s.end_min);
    for (let i = a; i < b; i++) have[i]++;
  }
  const shortages = [];
  for (let i = 0; i < NBLOCKS; ) {
    if (have[i] < req[i]) {
      let j = i;
      while (j < NBLOCKS && have[j] < req[j] && have[j] === have[i] && req[j] === req[i]) j++;
      shortages.push({ start_min: i * BLOCK, end_min: j * BLOCK, required: req[i], have: have[i] });
      i = j;
    } else i++;
  }
  return { req, have, shortages };
}

export function coverage(from, to, reqs, shifts) {
  const reqByWd = groupRequirements(reqs);
  const byDate = {};
  for (const s of shifts) (byDate[s.date] ||= []).push(s);
  const out = {};
  for (const d of dateRange(from, to)) out[d] = coverageForDate(d, reqByWd, byDate[d] || []);
  return out;
}

/* ---------- 集計 ---------- */
// users: [{id,name,hourly_wage,max_hours_week,active}]  shifts: その月のシフト
export function summarize(month, users, shifts) {
  const rows = users
    .map((u) => {
      const mine = shifts.filter((s) => s.user_id === u.id);
      const work = mine.reduce((a, s) => a + workMinutes(s), 0);
      const night = mine.reduce((a, s) => a + nightMinutes(s), 0);
      const weekly = {};
      for (const s of mine) weekly[weekStart(s.date)] = (weekly[weekStart(s.date)] || 0) + workMinutes(s);
      const wage = u.hourly_wage ?? 0;
      return {
        user_id: u.id, name: u.name, active: u.active, hourly_wage: u.hourly_wage, max_hours_week: u.max_hours_week ?? null,
        days: new Set(mine.map((s) => s.date)).size, work_min: work, night_min: night,
        cost: Math.round((wage * work) / 60 + (wage * 0.25 * night) / 60),
        over_weeks: u.max_hours_week
          ? Object.entries(weekly).filter(([, m]) => m > u.max_hours_week * 60).map(([w, m]) => ({ week: w, minutes: m }))
          : [],
      };
    })
    .filter((r) => r.active || r.days > 0);
  return { month, rows };
}

/* ---------- 自動作成 ---------- */
const MIN_SHIFT = 120; // 生成シフトの最短(分)。不足区間がそれより短いときは例外
const MAX_SHIFT = 480; // 生成シフトの最長(分)

function availabilityWindow(av, includeUnsubmitted) {
  if (!av) return includeUnsubmitted ? [0, MAX_MIN] : null;
  if (av.status === 'ng') return null;
  if (av.status === 'ok') return [0, MAX_MIN];
  return [av.start_min, av.end_min];
}

/**
 * 不足している時間帯に未公開シフトを割り当てる。
 * staff:        [{id, max_hours_week}]   自動作成の対象(有効かつシフト表に表示するスタッフ)
 * reqs:         必要人数の行
 * shifts:       期間を含む週全体の既存シフト(置き換えモードでは呼び出し側で未公開分を除いておくこと)
 * availability: 期間内の希望シフト
 * 戻り値: { items: 作成するシフト, unfilled: 埋められなかった時間帯 }
 */
export function generateShifts({ from, to, includeUnsubmitted = false, staff, reqs, shifts, availability }) {
  const reqByWd = groupRequirements(reqs);
  const avMap = new Map(availability.map((a) => [`${a.user_id}|${a.date}`, a]));
  const weekMin = new Map();
  const totalMin = new Map();
  const addMin = (uid, date, m) => {
    const k = `${uid}|${weekStart(date)}`;
    weekMin.set(k, (weekMin.get(k) || 0) + m);
    if (date >= from && date <= to) totalMin.set(uid, (totalMin.get(uid) || 0) + m);
  };
  for (const s of shifts) addMin(s.user_id, s.date, workMinutes(s));

  const created = [];
  const unfilled = [];

  for (const date of dateRange(from, to)) {
    const dayShifts = shifts.filter((s) => s.date === date);
    const { req, have } = coverageForDate(date, reqByWd, dayShifts);
    const covered = have.slice();
    const userDay = new Map(staff.map((u) => [u.id, dayShifts.filter((s) => s.user_id === u.id).map((s) => ({ ...s }))]));

    let b = 0;
    while (b < NBLOCKS) {
      if (covered[b] >= req[b]) { b++; continue; }
      let e = b;
      while (e < NBLOCKS && covered[e] < req[e]) e++;
      const segLen = (e - b) * BLOCK;
      const start = b * BLOCK;

      let best = null;
      for (const u of staff) {
        const win = availabilityWindow(avMap.get(`${u.id}|${date}`), includeUnsubmitted);
        if (!win || win[0] > start || win[1] <= start) continue;
        let end = Math.min(e * BLOCK, win[1], start + MAX_SHIFT);
        let blocked = false;
        for (const s of userDay.get(u.id)) {
          if (s.start_min < end && s.end_min > start) {
            if (s.start_min <= start) { blocked = true; break; }
            end = Math.min(end, s.start_min);
          }
        }
        if (blocked) continue;
        if (u.max_hours_week) {
          const used = weekMin.get(`${u.id}|${weekStart(date)}`) || 0;
          const room = Math.floor((u.max_hours_week * 60 - used) / BLOCK) * BLOCK;
          if (room < BLOCK) continue;
          end = Math.min(end, start + room);
        }
        const len = end - start;
        if (len < Math.min(MIN_SHIFT, segLen)) continue;
        const cand = { u, end, len, fair: totalMin.get(u.id) || 0, full: len >= Math.min(segLen, 180) };
        if (
          !best ||
          (cand.full && !best.full) ||
          (cand.full === best.full && (cand.fair < best.fair || (cand.fair === best.fair && cand.len > best.len)))
        ) best = cand;
      }

      if (!best) {
        unfilled.push({ date, start_min: start, end_min: e * BLOCK, required: req[b], have: covered[b] });
        b = e;
        continue;
      }
      const brk = defaultBreak(best.len);
      userDay.get(best.u.id).push({ start_min: start, end_min: best.end });
      for (let i = b; i < Math.ceil(best.end / BLOCK); i++) covered[i]++;
      addMin(best.u.id, date, best.len - brk);
      created.push({ user_id: best.u.id, date, start_min: start, end_min: best.end });
    }
  }

  // 同じ人の隣接する生成シフトを結合し、休憩を設定
  created.sort((a, b) => (a.user_id < b.user_id ? -1 : a.user_id > b.user_id ? 1 : 0) || a.date.localeCompare(b.date) || a.start_min - b.start_min);
  const items = [];
  for (const c of created) {
    const last = items[items.length - 1];
    if (last && last.user_id === c.user_id && last.date === c.date && last.end_min === c.start_min) last.end_min = c.end_min;
    else items.push({ ...c });
  }
  for (const m of items) m.break_min = defaultBreak(m.end_min - m.start_min);
  return { items, unfilled };
}
