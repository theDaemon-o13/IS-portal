import { expect, it } from 'vitest';
import type { PlanItem } from '../../api/awareness';
import { byMonth, planTone, stateText } from './plan-logic';

const item = (p: Partial<PlanItem>): PlanItem => ({ date: '2026-03-05', kind: 'planned', state: 'planned', title: 'Т', letterId: null, attempts: null, average: null, ...p });

it('план года: раскладка по месяцам, просрочка заметнее вида, подписи словами', () => {
  const m = byMonth([item({ date: '2026-01-31' }), item({}), item({ date: '2026-12-01' })]);
  expect(m.map((x) => x.length)).toEqual([1, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 1]);
  expect(planTone(item({}))).toBe('planned ahead');
  expect(planTone(item({ state: 'late' }))).toBe('late');
  expect(planTone(item({ kind: 'urgent', state: 'done' }))).toBe('urgent');
  expect(stateText(item({ kind: 'test', state: 'done', attempts: 12, average: 72.5 }))).toBe('12 чел., в среднем 72,5%');
  expect(stateText(item({ state: 'done' }))).toBe('отправлена');
});
