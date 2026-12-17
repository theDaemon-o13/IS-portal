// Время смен дежурства SOC (1.15.0, docs/specs/duty.md, п. 2). Одна функция для кода и тестов.
// Смена относится к дате, в которую она заканчивается: день D — 10:00–22:00 D, «ночь на D» — 22:00 D−1 → 10:00 D.
// Расчёт идёт в «местных минутах» — минутах от 1970-01-01 00:00 по часовому поясу портала (APP_TZ). В поясе без
// перехода на летнее время (Asia/Dushanbe, +05) разность местных минут равна настоящей длительности.
import { appTimeZone } from './today.js';

export const MINUTES_PER_DAY = 1440;

/** «HH:MM» → минуты от полуночи. */
export function parseHm(hm: string): number {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hm.trim());
  if (!m) throw new Error(`время «${hm}» не в формате ЧЧ:ММ`);
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 23 || min > 59) throw new Error(`время «${hm}» вне суток`);
  return h * 60 + min;
}

/** Минуты от полуночи → «HH:MM». */
export function formatHm(minutes: number): string {
  const m = ((minutes % MINUTES_PER_DAY) + MINUTES_PER_DAY) % MINUTES_PER_DAY;
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
}

/** Колонка TIME из Prisma (Date 1970-01-01THH:MM:SSZ) → минуты от полуночи. */
export function timeColumnToMinutes(value: Date): number {
  return value.getUTCHours() * 60 + value.getUTCMinutes();
}

/** Минуты от полуночи → значение для колонки TIME. */
export function minutesToTimeColumn(minutes: number): Date {
  return new Date(Date.UTC(1970, 0, 1, Math.floor(minutes / 60), minutes % 60));
}

/** Местные минуты полуночи даты YYYY-MM-DD. */
export function dayStart(dateIso: string): number {
  return Date.parse(`${dateIso}T00:00:00Z`) / 60_000;
}

/** Местные минуты → { date: YYYY-MM-DD, time: HH:MM }. */
export function fromLocal(local: number): { date: string; time: string } {
  const d = new Date(local * 60_000);
  return { date: d.toISOString().slice(0, 10), time: d.toISOString().slice(11, 16) };
}

export interface ShiftTimes {
  /** Начало и конец, минуты от полуночи. */
  startsAt: number;
  endsAt: number;
}

export interface Interval {
  /** Местные минуты, полуоткрытый интервал [start; end). */
  start: number;
  end: number;
}

/** Интервал смены на дату D: конец = D + endsAt; начало — в D, если starts < ends, иначе в D − 1. */
export function shiftInterval(dateIso: string, shift: ShiftTimes): Interval {
  if (shift.startsAt === shift.endsAt) throw new Error('у смены совпадают начало и конец');
  const day = dayStart(dateIso);
  const end = day + shift.endsAt;
  const start = shift.startsAt < shift.endsAt ? day + shift.startsAt : day - MINUTES_PER_DAY + shift.startsAt;
  return { start, end };
}

/** Длина смены в минутах. */
export function shiftMinutes(shift: ShiftTimes): number {
  return shift.startsAt < shift.endsAt ? shift.endsAt - shift.startsAt : MINUTES_PER_DAY - shift.startsAt + shift.endsAt;
}

export interface NightWindow {
  /** Ночное время, минуты от полуночи: по умолчанию 22:00–06:00. */
  from: number;
  to: number;
}

export const DEFAULT_NIGHT: NightWindow = { from: 22 * 60, to: 6 * 60 };

const overlap = (a: Interval, b: Interval) => Math.max(0, Math.min(a.end, b.end) - Math.max(a.start, b.start));

/** Ночные минуты интервала: пересечение с ночными отрезками каждых суток. */
export function nightMinutes(interval: Interval, night: NightWindow = DEFAULT_NIGHT): number {
  if (night.from === night.to) return 0;
  const firstDay = Math.floor(interval.start / MINUTES_PER_DAY) - 1;
  const lastDay = Math.floor((interval.end - 1) / MINUTES_PER_DAY);
  let total = 0;
  for (let d = firstDay; d <= lastDay; d++) {
    const base = d * MINUTES_PER_DAY;
    const w = night.from < night.to
      ? { start: base + night.from, end: base + night.to }
      : { start: base + night.from, end: base + MINUTES_PER_DAY + night.to };
    total += overlap(interval, w);
  }
  return total;
}

/** Часы и ночные часы смены (по её интервалу на любую дату — от даты не зависят в поясе без летнего времени). */
export function shiftHours(shift: ShiftTimes, night: NightWindow = DEFAULT_NIGHT): { hours: number; nightHours: number } {
  const iv = shiftInterval('2000-01-03', shift);
  return { hours: (iv.end - iv.start) / 60, nightHours: nightMinutes(iv, night) / 60 };
}

/** Отдых между двумя интервалами одного человека, часы (может быть отрицательным при наложении). */
export function restHours(prev: Interval, next: Interval): number {
  return (next.start - prev.end) / 60;
}

/** «Сейчас» в местных минутах часового пояса портала. */
export function nowLocal(now: Date = new Date(), tz: string = appTimeZone()): number {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-GB', {
      timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }).formatToParts(now).map((p) => [p.type, p.value]),
  );
  return dayStart(`${parts.year}-${parts.month}-${parts.day}`) + Number(parts.hour) * 60 + Number(parts.minute);
}

/** Местные минуты → момент времени (Date) в часовом поясе портала. */
export function localToInstant(local: number, tz: string = appTimeZone()): Date {
  // Смещение пояса в этот момент: сравниваем местное представление UTC-кандидата с ним самим.
  const guess = new Date(local * 60_000);
  const offset = nowLocal(guess, tz) - local;
  return new Date((local - offset) * 60_000);
}

/** Опорная дата фазы ротации: шаг дежурного на дату D — steps[(дней от 2000-01-01 до D + фаза) mod L]. */
export const ROTATION_EPOCH = '2000-01-01';

export function rotationIndex(dateIso: string, phase: number, length: number): number {
  const days = Math.round((dayStart(dateIso) - dayStart(ROTATION_EPOCH)) / MINUTES_PER_DAY);
  return (((days + phase) % length) + length) % length;
}
