import { describe, expect, it } from 'vitest';
import { axisMax, linePath, spread } from './charts-logic';

describe('графики', () => {
  it('верх шкалы — круглый, чётный и не меньше максимума', () => {
    expect([[], [0], [1], [3], [5], [9], [41], [104], [392]].map(axisMax)).toEqual([2, 2, 2, 4, 6, 10, 50, 150, 400]);
  });
  it('путь линии; пустой ряд — пустой путь', () => {
    expect(linePath([[0, 10], [50, 5]])).toBe('M0.00 10.00L50.00 5.00');
    expect(linePath([])).toBe('');
  });
  it('подписи разводятся и не выходят за нижний край', () => {
    expect(spread([20, 80], 10)).toEqual([20, 80]);
    expect(spread([50, 52], 10)).toEqual([50, 60]);
    expect(spread([100, 98], 10)).toEqual([100, 90]);
  });
});
