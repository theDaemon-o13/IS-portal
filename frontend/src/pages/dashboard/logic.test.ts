import { describe, expect, it } from 'vitest';
import { barWidth, dateRu, daysBox, daysText, fillSpans, gridOf, groupOf, moveEntry, num, pageOf, patchEntry, rowsPerPage, unitsOf } from './logic';

describe('дни до срока', () => {
  it('просрочка, сегодня, ≤ 7 дней, позже, без срока', () => {
    expect(daysBox(-3)).toEqual({ value: '−3', caption: 'дн. просрочки', tone: 'over' });
    expect(daysBox(0)).toEqual({ value: '0', caption: 'срок сегодня', tone: 'soon' });
    expect(daysBox(7)).toMatchObject({ tone: 'soon' });
    expect(daysBox(8)).toMatchObject({ tone: '' });
    expect(daysBox(null)).toMatchObject({ value: '—', caption: 'без срока' });
    expect([daysText(-2), daysText(0), daysText(5)]).toEqual(['просрочено 2 дн.', 'сегодня', 'через 5 дн.']);
  });
});

describe('листание мониторинга', () => {
  it('страница по кругу в обе стороны', () => {
    const list = [1, 2, 3, 4, 5];
    expect(pageOf(list, 2, 0)).toEqual({ items: [1, 2], page: 0, pages: 3 });
    expect(pageOf(list, 2, 4)).toEqual({ items: [3, 4], page: 1, pages: 3 });
    expect(pageOf(list, 2, -1)).toEqual({ items: [5], page: 2, pages: 3 });
    expect(pageOf([], 2, 7)).toEqual({ items: [], page: 0, pages: 1 });
  });

  it('строк на странице — от размера экрана, не меньше четырёх', () => {
    expect(rowsPerPage(1080, 1920)).toBeGreaterThan(8);
    expect(rowsPerPage(300, 400)).toBe(4);
  });
});

describe('форматирование', () => {
  it('числа, даты, ширина полосы', () => {
    expect([num(3), num(7.25), num(null)]).toEqual(['3', '7,3', '—']);
    expect(dateRu('2026-10-27')).toBe('27.10.2026');
    expect(barWidth(5, [{ count: 10 }, { count: 5 }])).toBe(50);
    expect(barWidth(0, [])).toBe(0);
  });
});

describe('раскладка дашборда', () => {
  it('группа по ключу, ширина, перенос и правка элемента', () => {
    expect([groupOf('kpi:a'), groupOf('tile:1'), groupOf('widget:field:x')]).toEqual(['kpi', 'tile', 'widget']);
    expect([unitsOf('widget', 's', 1200, 12), unitsOf('widget', 'm', 1200, 12), unitsOf('widget', 'l', 1200, 12)]).toEqual([4, 6, 12]);
    expect([unitsOf('widget', 's', 800, 12), unitsOf('widget', 's', 500, 12)]).toEqual([6, 12]);
    expect([unitsOf('tile', 'm', 1000, 4), unitsOf('tile', 'l', 1000, 4), unitsOf('tile', 'm', 300, 1)]).toEqual([2, 4, 1]);
    expect([gridOf('kpi', 1200), gridOf('kpi', 600), gridOf('kpi', 400), gridOf('tile', 1116), gridOf('widget', 300)]).toEqual([4, 2, 1, 4, 12]);
    const items = [{ key: 'a' }, { key: 'b' }, { key: 'c' }];
    expect(moveEntry(items, 'c', 'a').map((i) => i.key)).toEqual(['c', 'a', 'b']);
    expect(moveEntry(items, 'a', 'c').map((i) => i.key)).toEqual(['b', 'c', 'a']);
    expect(moveEntry(items, 'a', 'нет').map((i) => i.key)).toEqual(['a', 'b', 'c']);
    expect(patchEntry([{ key: 'a', hidden: false }], 'a', { hidden: true })).toEqual([{ key: 'a', hidden: true }]);
  });
});

describe('дашборд без пустых мест (1.16.0)', () => {
  it('ряд растягивается на всю ширину: одинокая плитка в последнем ряду — во всю ширину', () => {
    expect(fillSpans([1, 1, 1, 1, 1], 4)).toEqual([1, 1, 1, 1, 4]);
    expect(fillSpans([1, 1, 1, 1, 1, 1, 1, 1, 1], 4)).toEqual([1, 1, 1, 1, 1, 1, 1, 1, 4]);
  });
  it('остаток ряда делится поровну, лишняя единица — последним', () => {
    expect(fillSpans([4, 4], 12)).toEqual([6, 6]);
    expect(fillSpans([4, 6, 4, 4, 4], 12)).toEqual([5, 7, 4, 4, 4]);
    expect(fillSpans([6, 4, 4], 12)).toEqual([7, 5, 12]);
  });
  it('каждый ряд в сумме — ровно ширина сетки', () => {
    const cols = 12;
    const spans = fillSpans([4, 6, 12, 4, 4, 6, 6, 4], cols);
    let sum = 0;
    for (const s of spans) {
      if (sum + s > cols) { expect(sum).toBe(cols); sum = 0; }
      sum += s;
    }
    expect(sum).toBe(cols);
  });
  it('шире сетки не бывает, пусто — пусто', () => {
    expect(fillSpans([20], 12)).toEqual([12]);
    expect(fillSpans([], 4)).toEqual([]);
  });
});
