// Генератор ротации (docs/specs/duty.md, п. 3): шаг дежурного на дату D — steps[(дней от 2000-01-01 до D + фаза) mod L].
// Счёт от общей опорной даты делает продолжение с прошлого месяца тем же, что непрерывный расчёт.
import { restHours, rotationIndex, shiftInterval } from '../../lib/duty-time.js';
import { cellKey, isAbsent, type Absence, type Cell, type Shift, type Step } from './model.js';

export interface GenMember {
  userId: string;
  phase: number;
}

/** Назначения по шаблону (source = auto). Даты отсутствия пропускаются. */
export function generate(dates: readonly string[], members: readonly GenMember[], steps: readonly Step[], shifts: readonly Shift[], absences: readonly Absence[] = []): Cell[] {
  const byCode = new Map(shifts.map((s) => [s.code, s]));
  const out: Cell[] = [];
  for (const m of members) {
    for (const date of dates) {
      const code = steps[rotationIndex(date, m.phase, steps.length)];
      if (!code) continue;
      const shift = byCode.get(code);
      if (!shift || isAbsent(absences, m.userId, date)) continue;
      out.push({ date, userId: m.userId, shiftId: shift.id, source: 'auto' });
    }
  }
  return out;
}

/** Фаза по умолчанию по порядку строк: k-й дежурный (с 0) сдвинут на k дней. */
export const defaultPhase = (index: number, length: number) => ((index % length) + length) % length;

/**
 * Фаза, при которой шаблон совпадает с последними назначениями человека (до 2·L последних дат прошлого графика,
 * без дат отсутствия). Нет назначений или совпадения — null.
 */
export function inferPhase(steps: readonly Step[], history: readonly { date: string; code: string | null }[]): number | null {
  const L = steps.length;
  const window = [...history].sort((a, b) => a.date.localeCompare(b.date)).slice(-2 * L);
  if (!window.some((h) => h.code)) return null;
  for (let p = 0; p < L; p++) {
    if (window.every((h) => (steps[rotationIndex(h.date, p, L)] ?? null) === h.code)) return p;
  }
  return null;
}

export interface RefillPlan {
  add: Cell[];
  change: { before: Cell; after: Cell }[];
  remove: Cell[];
}

/** «Перезаполнить по ротации»: меняются только автоматические и пустые ячейки, ручные не трогаются. */
export function refillPlan(existing: readonly Cell[], generated: readonly Cell[]): RefillPlan {
  const ex = new Map(existing.map((c) => [cellKey(c.date, c.userId), c]));
  const gen = new Map(generated.map((c) => [cellKey(c.date, c.userId), c]));
  const plan: RefillPlan = { add: [], change: [], remove: [] };
  for (const [k, g] of gen) {
    const e = ex.get(k);
    if (!e) plan.add.push(g);
    else if (e.source === 'auto' && e.shiftId !== g.shiftId) plan.change.push({ before: e, after: g });
  }
  for (const [k, e] of ex) if (e.source === 'auto' && !gen.has(k)) plan.remove.push(e);
  return plan;
}

/** Отдых между сменами шаблона в часах, по кругу (последняя → первая следующего цикла). */
export function templateRests(steps: readonly Step[], shifts: readonly Shift[]): { from: number; to: number; hours: number }[] {
  const byCode = new Map(shifts.map((s) => [s.code, s]));
  const L = steps.length;
  const idx = steps.map((c, i) => (c && byCode.has(c) ? i : -1)).filter((i) => i >= 0);
  if (!idx.length) return [];
  const base = '2000-01-01';
  const dateAt = (i: number) => new Date(Date.parse(`${base}T00:00:00Z`) + i * 86_400_000).toISOString().slice(0, 10);
  const shiftAtStep = (i: number) => byCode.get(steps[i % L] ?? '') as Shift;
  const first = idx[0] ?? 0;
  return idx.map((i, k) => {
    const j = idx[k + 1] ?? first + L;
    const a = shiftInterval(dateAt(i), shiftAtStep(i));
    const b = shiftInterval(dateAt(j), shiftAtStep(j));
    return { from: i, to: j % L, hours: restHours(a, b) };
  });
}
