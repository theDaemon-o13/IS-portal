import { describe, expect, it } from 'vitest';
import { monthEnd, move, phaseForStep, stepOnStart } from './wizard-logic';

describe('мастер графика', () => {
  it('фаза и «шаг в первый день» обратимы, опора — 2000-01-01', () => {
    // 2000-01-01 — день 0: при фазе 0 первый шаг цикла.
    expect(stepOnStart('2000-01-01', 0, 4)).toBe(0);
    expect(stepOnStart('2000-01-02', 0, 4)).toBe(1);
    for (const start of ['2026-12-21', '2027-01-01', '2027-02-01']) {
      for (let step = 0; step < 4; step += 1) expect(stepOnStart(start, phaseForStep(start, step, 4), 4)).toBe(step);
    }
  });

  it('конец месяца и перестановка', () => {
    expect(monthEnd('2027-02-01')).toBe('2027-02-28');
    expect(monthEnd('2026-12-21')).toBe('2026-12-31');
    expect(move(['a', 'b', 'c'], 2, 0)).toEqual(['c', 'a', 'b']);
    expect(move(['a', 'b'], 0, -1)).toEqual(['a', 'b']);
  });
});
