// Мастер нового графика: фаза дежурного показывается как «в первый день периода — шаг k цикла».
// Формула — как на backend (lib/duty-time.ts, rotationIndex): шаг на дату D = steps[(дней от 2000-01-01 до D + фаза) mod L].
const EPOCH = Date.parse('2000-01-01T00:00:00Z');
const mod = (a: number, n: number) => ((a % n) + n) % n;

export const daysFromEpoch = (iso: string) => Math.round((Date.parse(`${iso}T00:00:00Z`) - EPOCH) / 86_400_000);

/** Номер шага цикла, с которого дежурный начинает период. */
export const stepOnStart = (periodStart: string, phase: number, L: number) => mod(daysFromEpoch(periodStart) + phase, L);
/** Фаза, при которой в первый день периода выпадает шаг step. */
export const phaseForStep = (periodStart: string, step: number, L: number) => mod(step - daysFromEpoch(periodStart), L);

export const sameSteps = (a: readonly (string | null)[], b: readonly (string | null)[]) => a.length === b.length && a.every((x, i) => x === b[i]);

/** Последний день месяца даты. */
export function monthEnd(iso: string): string {
  const [y, m] = iso.split('-').map(Number);
  return new Date(Date.UTC(y ?? 2000, m ?? 1, 0)).toISOString().slice(0, 10);
}

/** Переставить элемент списка. */
export function move<T>(list: readonly T[], from: number, to: number): T[] {
  if (to < 0 || to >= list.length || from === to) return [...list];
  const out = [...list];
  const [x] = out.splice(from, 1);
  if (x !== undefined) out.splice(to, 0, x);
  return out;
}
