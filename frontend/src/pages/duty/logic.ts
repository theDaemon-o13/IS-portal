// Чистая логика раздела «Дежурство SOC»: подписи времени, половины дня в сетке, клавиатура, выбор вкладки.
// Время смены считает backend (lib/duty-time.ts); здесь — только подписи по тем же правилам: смена относится к дате,
// в которую заканчивается, ночная начинается накануне.
import type { DutyCell, DutyShift, ScheduleStatus, Series, Substitution } from '../../api/duty';

export const WEEKDAY_SHORT = ['', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб', 'вс'] as const;
const MONTH_SHORT = ['янв', 'фев', 'мар', 'апр', 'мая', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек'];
const MONTH_GEN = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];
export const STATUS_LABEL: Record<ScheduleStatus, string> = { draft: 'Черновик', pending: 'На утверждении', approved: 'Утверждён', superseded: 'Заменён' };

/** Смена через полночь (ночь): в сетке — левая половина дня с хвостиком в предыдущий столбец. */
export const crossesMidnight = (s: Pick<DutyShift, 'startsAt' | 'endsAt'>) => s.startsAt > s.endsAt;

export function addDays(iso: string, n: number): string {
  return new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
}

/** «21 дек». */
export const dayMonth = (iso: string) => `${Number(iso.slice(8, 10))} ${MONTH_SHORT[Number(iso.slice(5, 7)) - 1]}`;
/** «24 декабря, чт». */
export const dayLong = (iso: string) => `${Number(iso.slice(8, 10))} ${MONTH_GEN[Number(iso.slice(5, 7)) - 1]}, ${WEEKDAY_SHORT[new Date(`${iso}T00:00:00Z`).getUTCDay() || 7]}`;
/** «14.01». */
export const ddmm = (iso: string) => `${iso.slice(8, 10)}.${iso.slice(5, 7)}`;
/** «01.01.2027». */
export const ddmmyyyy = (iso: string) => iso.slice(0, 10).split('-').reverse().join('.');

/** Начало и конец смены на дату D (местное время). */
export function shiftSpan(s: Pick<DutyShift, 'startsAt' | 'endsAt'>, date: string) {
  return { start: { date: crossesMidnight(s) ? addDays(date, -1) : date, time: s.startsAt }, end: { date, time: s.endsAt } };
}

/** Подсказка половины: «Тестов А.: ночь 20 дек 22:00 → 21 дек 10:00». */
export function halfTitle(name: string, s: Pick<DutyShift, 'name' | 'startsAt' | 'endsAt'>, date: string): string {
  const sp = shiftSpan(s, date);
  return `${name}: ${s.name.toLowerCase()} ${dayMonth(sp.start.date)} ${sp.start.time} → ${dayMonth(sp.end.date)} ${sp.end.time}`;
}

/** Половины дня: сначала смены через полночь (ночь), потом остальные — по порядку справочника. */
export function halves<T extends Pick<DutyShift, 'startsAt' | 'endsAt'>>(shifts: readonly T[]): T[] {
  return [...shifts.filter(crossesMidnight), ...shifts.filter((s) => !crossesMidnight(s))];
}

export const cellKey = (date: string, userId: string) => `${date}|${userId}`;
export function cellIndex(cells: readonly DutyCell[]) {
  return new Map(cells.map((c) => [cellKey(c.date, c.userId), c]));
}

export function absenceOn<T extends { userId: string; dateFrom: string; dateTo: string }>(absences: readonly T[], userId: string, date: string): T | undefined {
  return absences.find((a) => a.userId === userId && a.dateFrom <= date && date <= a.dateTo);
}

const slotKey = (date: string, shiftId: string, userId: string) => `${date}|${shiftId}|${userId}`;
/** Действующие замены: по смене того, кто в графике, и по смене того, кто заменяет. */
export function substitutionIndex(items: readonly Substitution[]) {
  const active = items.filter((x) => !x.cancelledAt);
  const out = new Map(active.map((x) => [slotKey(x.date, x.shiftId, x.fromUserId), x]));
  const into = new Map(active.map((x) => [slotKey(x.date, x.shiftId, x.toUserId), x]));
  return {
    /** Смену этого человека несёт другой. */
    out: (date: string, shiftId: string, userId: string) => out.get(slotKey(date, shiftId, userId)),
    /** Человек дежурит в этой смене за другого. */
    into: (date: string, shiftId: string, userId: string) => into.get(slotKey(date, shiftId, userId)),
    size: active.length,
  };
}

export interface GridPos {
  row: number;
  day: number;
  half: number;
}

/** Стрелки по половинам: ← → — соседняя половина (через границу дня), ↑ ↓ — соседняя строка. */
export function moveFocus(pos: GridPos, key: string, size: { rows: number; days: number; halves: number }): GridPos | null {
  const flat = pos.day * size.halves + pos.half;
  const last = size.days * size.halves - 1;
  switch (key) {
    case 'ArrowLeft': { const f = Math.max(0, flat - 1); return { ...pos, day: Math.floor(f / size.halves), half: f % size.halves }; }
    case 'ArrowRight': { const f = Math.min(last, flat + 1); return { ...pos, day: Math.floor(f / size.halves), half: f % size.halves }; }
    case 'ArrowUp': return { ...pos, row: Math.max(0, pos.row - 1) };
    case 'ArrowDown': return { ...pos, row: Math.min(size.rows - 1, pos.row + 1) };
    case 'Home': return { ...pos, day: 0, half: 0 };
    case 'End': return { ...pos, day: size.days - 1, half: size.halves - 1 };
    default: return null;
  }
}

export type KeyAction = { type: 'set'; shiftId: string } | { type: 'clear' } | { type: 'absence' };

/** Клавиши: буква смены (Н, Д; латиница N, D по коду), О — отсутствие, Delete и Backspace — снять. */
export function keyAction(key: string, shifts: readonly Pick<DutyShift, 'id' | 'letter' | 'code'>[]): KeyAction | null {
  if (key === 'Delete' || key === 'Backspace') return { type: 'clear' };
  const k = key.toLowerCase();
  if (k.length !== 1) return null;
  if (k === 'о' || k === 'o') return { type: 'absence' };
  const s = shifts.find((x) => x.letter.toLowerCase() === k || x.code[0]?.toLowerCase() === k);
  return s ? { type: 'set', shiftId: s.id } : null;
}

/** Часы: «12», «8,5». */
export const fmtHours = (h: number) => (Number.isInteger(h) ? String(h) : h.toFixed(1).replace('.', ','));

/** Вкладка по умолчанию: график, покрывающий сегодня; иначе ближайший будущий; иначе последний. */
export function defaultSeries(items: readonly Series[], today: string): Series | undefined {
  return items.find((s) => s.periodStart <= today && today <= s.periodEnd)
    ?? items.find((s) => s.periodStart > today)
    ?? items[items.length - 1];
}

export function plural(n: number, one: string, few: string, many: string): string {
  const m10 = n % 10;
  const m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return one;
  if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return few;
  return many;
}

/** Классы рамки сегодняшнего столбца: левый край — у первой половины дня, правый — у последней. */
export const todayEdge = (isToday: boolean, half: number, halvesCount: number) =>
  isToday ? `${half === 0 ? ' today-l' : ''}${half === halvesCount - 1 ? ' today-r' : ''}` : '';

/** Прокрутка сетки, при которой день стоит посередине видимой части (справа от закреплённой колонки имён); виден без прокрутки — 0. */
export function scrollToDay({ left, width, view, sticky }: { left: number; width: number; view: number; sticky: number }): number {
  if (left + width <= view) return 0;
  return Math.max(0, Math.round(left + width / 2 - sticky - (view - sticky) / 2));
}
