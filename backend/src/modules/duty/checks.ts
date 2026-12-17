// Проверки графика (docs/specs/duty.md, п. 4): одна функция и для кнопки «Отправить», и для экрана.
// Пробел и двойная смена (gap, double), назначение на дату отсутствия — блокируют; отдых меньше порога — предупреждение.
import { nightMinutes, restHours, shiftInterval, type Interval, type NightWindow } from '../../lib/duty-time.js';
import { isWorkingDay, parseIsoDate, type WorkCalendar } from '../../lib/working-days.js';
import { cellKey, isAbsent, type Absence, type Cell, type Shift } from './model.js';

export type IssueKind = 'gap' | 'double' | 'rest' | 'absence_conflict';

export interface Issue {
  kind: IssueKind;
  date: string;
  shiftId: string | null;
  userIds: string[];
  /** Отдых в часах — только у rest. */
  hours: number | null;
  blocking: boolean;
  message: string;
}

export interface CheckInput {
  dates: readonly string[];
  shifts: readonly Shift[];
  members: readonly { userId: string; name: string }[];
  cells: readonly Cell[];
  absences: readonly Absence[];
  /** Назначения действующей версии предыдущего графика (отдых в начале периода). */
  prevCells?: readonly Cell[];
  minRestHours: number;
  night: NightWindow;
}

export interface MemberTotals {
  userId: string;
  shifts: number;
  hours: number;
  nightHours: number;
}

export interface CheckResult {
  issues: Issue[];
  /** По дате и обязательной смене — кто стоит. */
  coverage: { date: string; shifts: { shiftId: string; userIds: string[] }[] }[];
  totals: MemberTotals[];
  blocking: number;
  warnings: number;
  /** Дней, где не хватает обязательной смены. */
  gapDays: number;
}

const ddmm = (iso: string) => `${iso.slice(8, 10)}.${iso.slice(5, 7)}`;
/** «Ночь» на 15.01 (смена через полночь) или «День» 14.01. */
export const shiftAt = (s: Shift, date: string) => (s.startsAt > s.endsAt ? `«${s.name}» на ${ddmm(date)}` : `«${s.name}» ${ddmm(date)}`);
const fmtHours = (h: number) => `${Number.isInteger(h) ? h : h.toFixed(1).replace('.', ',')} ч`;

export function checkSchedule(input: CheckInput): CheckResult {
  const shiftById = new Map(input.shifts.map((s) => [s.id, s]));
  const nameOf = new Map(input.members.map((m) => [m.userId, m.name]));
  const issues: Issue[] = [];
  const coverage: CheckResult['coverage'] = [];
  const gapDates = new Set<string>();

  const byDate = new Map<string, Cell[]>();
  for (const c of input.cells) byDate.set(c.date, [...(byDate.get(c.date) ?? []), c]);

  for (const date of input.dates) {
    const day = byDate.get(date) ?? [];
    const row: CheckResult['coverage'][number] = { date, shifts: [] };
    for (const s of input.shifts) {
      const who = day.filter((c) => c.shiftId === s.id).map((c) => c.userId);
      if (s.required || who.length) row.shifts.push({ shiftId: s.id, userIds: who });
      if (s.required && who.length === 0) {
        gapDates.add(date);
        issues.push({ kind: 'gap', date, shiftId: s.id, userIds: [], hours: null, blocking: true, message: `Нет смены ${shiftAt(s, date)}` });
      } else if (who.length > 1) {
        issues.push({
          kind: 'double', date, shiftId: s.id, userIds: who, hours: null, blocking: true,
          message: `Две и больше смены ${shiftAt(s, date)}: ${who.map((u) => nameOf.get(u) ?? '—').join(', ')}`,
        });
      }
    }
    coverage.push(row);
  }

  for (const c of input.cells) {
    if (isAbsent(input.absences, c.userId, c.date)) {
      const s = shiftById.get(c.shiftId);
      issues.push({
        kind: 'absence_conflict', date: c.date, shiftId: c.shiftId, userIds: [c.userId], hours: null, blocking: true,
        message: `${nameOf.get(c.userId) ?? '—'}: смена ${s ? shiftAt(s, c.date) : ddmm(c.date)} в дату отсутствия`,
      });
    }
  }

  // Отдых: по каждому человеку — соседние смены по времени, включая хвост предыдущего графика.
  const own = new Set(input.cells.map((c) => cellKey(c.date, c.userId)));
  const all = [...(input.prevCells ?? []).filter((c) => !own.has(cellKey(c.date, c.userId))), ...input.cells];
  const byUser = new Map<string, { cell: Cell; iv: Interval; shift: Shift; prev: boolean }[]>();
  const prevKeys = new Set((input.prevCells ?? []).map((c) => cellKey(c.date, c.userId)));
  for (const c of all) {
    const s = shiftById.get(c.shiftId);
    if (!s) continue;
    byUser.set(c.userId, [...(byUser.get(c.userId) ?? []), { cell: c, iv: shiftInterval(c.date, s), shift: s, prev: prevKeys.has(cellKey(c.date, c.userId)) && !own.has(cellKey(c.date, c.userId)) }]);
  }
  for (const [userId, list] of byUser) {
    list.sort((a, b) => a.iv.start - b.iv.start);
    list.forEach((b, i) => {
      const a = list[i - 1];
      if (!a || b.prev) return;
      const h = restHours(a.iv, b.iv);
      if (h < input.minRestHours) {
        issues.push({
          kind: 'rest', date: b.cell.date, shiftId: b.shift.id, userIds: [userId], hours: h, blocking: false,
          message: `${nameOf.get(userId) ?? '—'}: ${fmtHours(Math.max(h, 0))} отдыха между ${shiftAt(a.shift, a.cell.date)}${a.prev ? ' (прошлый график)' : ''} и ${shiftAt(b.shift, b.cell.date)}`,
        });
      }
    });
  }

  const totals = input.members.map((m) => {
    let minutes = 0;
    let night = 0;
    let n = 0;
    for (const c of input.cells) {
      if (c.userId !== m.userId) continue;
      const s = shiftById.get(c.shiftId);
      if (!s) continue;
      const iv = shiftInterval(c.date, s);
      minutes += iv.end - iv.start;
      night += nightMinutes(iv, input.night);
      n++;
    }
    return { userId: m.userId, shifts: n, hours: minutes / 60, nightHours: night / 60 };
  });

  const order: Record<IssueKind, number> = { gap: 0, double: 1, absence_conflict: 2, rest: 3 };
  issues.sort((a, b) => a.date.localeCompare(b.date) || order[a.kind] - order[b.kind]);
  const blocking = issues.filter((i) => i.blocking).length;
  return { issues, coverage, totals, blocking, warnings: issues.length - blocking, gapDays: gapDates.size };
}

export interface Candidate {
  userId: string;
  /** Наименьший отдых с соседними сменами, часы; null — соседних смен нет. */
  restHours: number | null;
  shortRest: boolean;
}

/**
 * Подбор замены (п. 4.1): дежурные графика без назначения и отсутствия на дату. Сначала те, у кого отдых не меньше
 * порога и с предыдущей, и со следующей сменой; если таких нет — остальные свободные с пометкой «отдых будет меньше».
 */
export function replacementCandidates(input: CheckInput, date: string, shiftId: string): Candidate[] {
  const shift = input.shifts.find((s) => s.id === shiftId);
  if (!shift) return [];
  const target = shiftInterval(date, shift);
  const shiftById = new Map(input.shifts.map((s) => [s.id, s]));
  const own = new Set(input.cells.map((c) => cellKey(c.date, c.userId)));
  const all = [...(input.prevCells ?? []).filter((c) => !own.has(cellKey(c.date, c.userId))), ...input.cells];
  const result: Candidate[] = [];
  for (const m of input.members) {
    if (input.cells.some((c) => c.userId === m.userId && c.date === date)) continue;
    if (isAbsent(input.absences, m.userId, date)) continue;
    let min: number | null = null;
    for (const c of all) {
      if (c.userId !== m.userId) continue;
      const s = shiftById.get(c.shiftId);
      if (!s) continue;
      const iv = shiftInterval(c.date, s);
      const h = iv.end <= target.start ? restHours(iv, target) : iv.start >= target.end ? restHours(target, iv) : -1;
      if (min === null || h < min) min = h;
    }
    result.push({ userId: m.userId, restHours: min, shortRest: min !== null && min < input.minRestHours });
  }
  const ok = result.filter((c) => !c.shortRest);
  const pool = ok.length ? ok : result;
  return pool.sort((a, b) => (b.restHours ?? 1e9) - (a.restHours ?? 1e9));
}

/**
 * Норма рабочего времени периода — ориентир (план, вопрос 4): рабочие дни × 8 ч минус 1 ч за каждый рабочий день
 * перед праздником. Сокращённых дней календарь не хранит; при суммированном учёте точная норма — фаза 2.
 */
export function normHours(dates: readonly string[], cal: WorkCalendar): number {
  let hours = 0;
  for (const d of dates) {
    const day = parseIsoDate(d);
    if (!isWorkingDay(day, cal)) continue;
    hours += 8;
    const next = new Date(day.getTime() + 86_400_000).toISOString().slice(0, 10);
    if (cal.days.get(next) === 'holiday') hours -= 1;
  }
  return hours;
}
