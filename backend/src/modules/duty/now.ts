// «Сейчас на смене / Ближайшая смена» и «Мои дежурства» (docs/specs/duty.md, п. 7, 11): только действующие
// (утверждённые) версии с учётом замен (substitutions.ts). Время — по часовому поясу портала (lib/duty-time.ts).
import type { Db } from '../../lib/db.js';
import { readDutyRules } from '../../lib/duty-settings.js';
import { fromLocal, localToInstant, nowLocal, shiftInterval } from '../../lib/duty-time.js';
import { addDaysIso } from '../../lib/today.js';
import { dateOf, iso, loadShifts, monthLabel, periodLabel, shiftOf, shortName, TEAM } from './service.js';
import { factDuty, type FactRow } from './substitutions.js';

export interface OnDuty {
  userId: string;
  name: string;
  shift: { id: string; name: string; letter: string };
  start: string;
  end: string;
  /** Местное время для подписи: «22:00», дата YYYY-MM-DD. */
  startLocal: { date: string; time: string };
  endLocal: { date: string; time: string };
  scheduleId: string;
  /** Кого заменяет (1.20.0); null — дежурит по графику. */
  replaces: { userId: string; name: string } | null;
}

function onDuty(rows: readonly FactRow[], shifts: Map<string, ReturnType<typeof shiftOf>>) {
  return rows.flatMap((r) => {
    const s = shifts.get(r.shiftTypeId);
    return s ? [{ r, s, iv: shiftInterval(r.date, s) }] : [];
  });
}

const dto = (x: ReturnType<typeof onDuty>[number]): OnDuty => ({
  userId: x.r.userId, name: shortName(x.r.fullName), shift: { id: x.s.id, name: x.s.name, letter: x.s.letter },
  start: localToInstant(x.iv.start).toISOString(), end: localToInstant(x.iv.end).toISOString(),
  startLocal: fromLocal(x.iv.start), endLocal: fromLocal(x.iv.end), scheduleId: x.r.scheduleId,
  replaces: x.r.replaces ? { userId: x.r.replaces.userId, name: shortName(x.r.replaces.fullName) } : null,
});

/** Кто на смене сейчас и кто следующий. hasSchedule — есть ли утверждённый график, покрывающий сегодня. */
export async function dutyNow(db: Db, now: Date = new Date()) {
  const local = nowLocal(now);
  const today = fromLocal(local).date;
  const shifts = new Map((await loadShifts(db, { includeArchived: true })).map((r) => [r.id, shiftOf(r)]));
  const rows = onDuty(await factDuty(db, { from: addDaysIso(today, -1), to: addDaysIso(today, 7) }), shifts);
  const current = rows.filter((x) => x.iv.start <= local && local < x.iv.end).sort((a, b) => a.iv.end - b.iv.end);
  const upcoming = rows.filter((x) => x.iv.start > local).sort((a, b) => a.iv.start - b.iv.start);
  const firstStart = upcoming[0]?.iv.start;
  const next = upcoming.filter((x) => x.iv.start === firstStart);
  const covering = await db.dutySchedule.findFirst({
    where: { team: TEAM, status: 'approved', periodStart: { lte: dateOf(today) }, periodEnd: { gte: dateOf(today) } },
    select: { id: true, periodStart: true, periodEnd: true },
  });
  return {
    now: localToInstant(local).toISOString(),
    hasSchedule: covering !== null,
    schedule: covering ? { id: covering.id, label: periodLabel(iso(covering.periodStart), iso(covering.periodEnd)) } : null,
    current: current.map(dto),
    next: next.map(dto),
  };
}

/** Ближайшие смены вошедшего и графики, с которыми он ещё не ознакомился. */
export async function mySchedule(db: Db, userId: string, now: Date = new Date()) {
  const local = nowLocal(now);
  const today = fromLocal(local).date;
  const shifts = new Map((await loadShifts(db, { includeArchived: true })).map((r) => [r.id, shiftOf(r)]));
  const rows = (await factDuty(db, { from: today })).filter((r) => r.userId === userId);
  const upcoming = onDuty(rows, shifts).filter((x) => x.iv.end > local).sort((a, b) => a.iv.start - b.iv.start).slice(0, 10).map(dto);
  const pendingAck = await db.dutySchedule.findMany({
    where: { team: TEAM, status: 'approved', periodEnd: { gte: dateOf(today) }, members: { some: { userId } }, acknowledgements: { none: { userId } } },
    select: { id: true, periodStart: true, versionNo: true },
    orderBy: { periodStart: 'asc' },
  });
  return {
    upcoming,
    pendingAck: pendingAck.map((s) => ({ id: s.id, monthLabel: monthLabel(iso(s.periodStart)), versionNo: s.versionNo })),
  };
}

/** Полоса «Дежурный SOC» на мониторе: null — выключена в «Правилах» раздела (duty.rules.monitor). */
export async function monitorDuty(db: Db, now: Date = new Date()) {
  const rules = await readDutyRules(db);
  return rules.value.monitor ? dutyNow(db, now) : null;
}

export const DUTY_NOW_WIDGET = 'duty.now';

/**
 * Виджет дашборда «Дежурный SOC» (вид list): items — кто на смене сейчас (sub — смена и до скольких), stats[0] —
 * ближайшая смена или «Нет утверждённого графика на сегодня». Ссылка — раздел.
 */
export async function dutyNowWidget(db: Db, now: Date = new Date()) {
  const d = await dutyNow(db, now);
  const first = d.next[0];
  const nextLine = first
    ? `Далее: ${d.next.map((x) => x.name).join(', ')} — ${first.shift.name.toLowerCase()} с ${first.startLocal.time}${first.startLocal.date !== d.now.slice(0, 10) ? ` ${first.startLocal.date.slice(8, 10)}.${first.startLocal.date.slice(5, 7)}` : ''}`
    : null;
  return {
    key: DUTY_NOW_WIDGET, title: 'Дежурный SOC', kind: 'list' as const, source: 'Дежурство SOC', registerId: null, link: '/duty',
    total: d.current.length,
    rows: [],
    stats: [
      { label: !d.hasSchedule && !d.current.length ? 'Нет утверждённого графика на сегодня' : nextLine ?? 'Дальше смен в графике нет', value: null, tone: null, link: '/duty' },
    ],
    items: d.current.map((x) => ({
      id: `${x.userId}:${x.start}`, title: x.name, sub: `${x.shift.name} до ${x.endLocal.time}${x.replaces ? ` · в графике ${x.replaces.name}` : ''}`, date: null, days: null, link: '/duty',
    })),
  };
}
