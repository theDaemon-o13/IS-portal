// Синтетика задач seed:demo (1.16.0): разбивка числа, флаг --tasks, детерминированность генератора.
import { describe, expect, it } from 'vitest';
import { tasksArg } from '../../scripts/seed-demo.js';
import { rng, SYNTH_REGISTERS, synthPlan } from '../../scripts/seed-demo-tasks.js';

describe('seed:demo --tasks', () => {
  it('20 000: автозадачи поровну на 5 реестров, сумма сходится', () => {
    const p = synthPlan(20_000);
    expect(p.auto).toHaveLength(SYNTH_REGISTERS);
    expect(p.auto.reduce((a, b) => a + b, 0) + p.manual).toBe(20_000);
    expect(new Set(p.auto).size).toBe(1);
    expect(p.done).toBe(7000);
  });
  it('неровное число — остаток в первые реестры', () => {
    const p = synthPlan(1003);
    expect(p.auto.reduce((a, b) => a + b, 0) + p.manual).toBe(1003);
    expect(Math.max(...p.auto) - Math.min(...p.auto)).toBeLessThanOrEqual(1);
  });
  it('флаг: нет — null; вне 100…100 000 — ошибка', () => {
    expect(tasksArg([])).toBeNull();
    expect(tasksArg(['--tasks', '20000'])).toBe(20_000);
    expect(() => tasksArg(['--tasks', '5'])).toThrow();
    expect(() => tasksArg(['--tasks', 'много'])).toThrow();
  });
  it('генератор детерминирован', () => {
    const a = rng(1);
    const b = rng(1);
    expect([a(), a(), a()]).toEqual([b(), b(), b()]);
  });
});
