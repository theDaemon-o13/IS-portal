// Общие типы раздела «Дежурство SOC» (1.15.0, docs/specs/duty.md). Чистые функции работают с ними без БД.

export interface Shift {
  id: string;
  code: string;
  letter: string;
  name: string;
  /** Минуты от полуночи. */
  startsAt: number;
  endsAt: number;
  required: boolean;
}

export interface Cell {
  date: string;
  userId: string;
  shiftId: string;
  source: 'auto' | 'manual';
}

export interface Absence {
  userId: string;
  dateFrom: string;
  dateTo: string;
}

/** Шаг ротации — код смены или null (нет смены). */
export type Step = string | null;

/** Даты периода [start; end] по порядку, YYYY-MM-DD. */
export function periodDates(start: string, end: string): string[] {
  const out: string[] = [];
  for (let t = Date.parse(`${start}T00:00:00Z`); t <= Date.parse(`${end}T00:00:00Z`); t += 86_400_000) {
    out.push(new Date(t).toISOString().slice(0, 10));
  }
  return out;
}

/** Есть ли у человека отсутствие на дату. */
export function isAbsent(absences: readonly Absence[], userId: string, date: string): boolean {
  return absences.some((a) => a.userId === userId && a.dateFrom <= date && date <= a.dateTo);
}

export const cellKey = (date: string, userId: string) => `${date}|${userId}`;
