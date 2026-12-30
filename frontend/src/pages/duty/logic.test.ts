import { describe, expect, it } from 'vitest';
import { dayLong, defaultSeries, halfTitle, halves, keyAction, moveFocus, scrollToDay, shiftSpan, substitutionIndex, todayEdge } from './logic';

const NIGHT = { id: 'n', code: 'night', letter: 'Н', name: 'Ночь', startsAt: '22:00', endsAt: '10:00', required: true };
const DAY = { id: 'd', code: 'day', letter: 'Д', name: 'День', startsAt: '10:00', endsAt: '22:00', required: true };

describe('дежурство: логика сетки', () => {
  it('ночь на D начинается накануне в 22:00; подсказка — точное время', () => {
    expect(shiftSpan(NIGHT, '2026-12-21')).toEqual({ start: { date: '2026-12-20', time: '22:00' }, end: { date: '2026-12-21', time: '10:00' } });
    expect(halfTitle('Тестов А.', NIGHT, '2026-12-21')).toBe('Тестов А.: ночь 20 дек 22:00 → 21 дек 10:00');
    expect(halfTitle('Тестов А.', DAY, '2027-01-01')).toBe('Тестов А.: день 1 янв 10:00 → 1 янв 22:00');
    expect(shiftSpan(NIGHT, '2027-01-01').start.date).toBe('2026-12-31');
  });

  it('сегодня: подпись даты, рамка столбца по краям дня, прокрутка к дню за краем экрана', () => {
    expect(dayLong('2026-12-24')).toBe('24 декабря, чт');
    expect(dayLong('2027-01-03')).toBe('3 января, вс');
    expect([todayEdge(true, 0, 2), todayEdge(true, 1, 2), todayEdge(true, 0, 1), todayEdge(false, 0, 2)]).toEqual([' today-l', ' today-r', ' today-l today-r', '']);
    expect(scrollToDay({ left: 400, width: 44, view: 1000, sticky: 120 })).toBe(0);
    expect(scrollToDay({ left: 1200, width: 44, view: 1000, sticky: 120 })).toBe(662);
  });

  it('замены: действующая видна у обоих, отменённая — ни у кого', () => {
    const x = {
      id: '1', date: '2026-12-24', shiftId: 'd', label: '«День» 24.12', fromUserId: 'a', fromName: 'А', toUserId: 'b', toName: 'Б', comment: '', restHours: null,
      createdBy: 'В', createdAt: '', late: false, cancelledAt: null, cancelledBy: null, cancelReason: null,
    };
    const i = substitutionIndex([x, { ...x, id: '2', date: '2026-12-25', cancelledAt: '2026-12-24T00:00:00Z' }]);
    expect([i.out('2026-12-24', 'd', 'a')?.id, i.into('2026-12-24', 'd', 'b')?.id, i.out('2026-12-24', 'd', 'b'), i.into('2026-12-24', 'n', 'b')]).toEqual(['1', '1', undefined, undefined]);
    expect([i.out('2026-12-25', 'd', 'a'), i.size]).toEqual([undefined, 1]);
  });

  it('половины: сначала ночь, потом день', () => {
    expect(halves([DAY, NIGHT]).map((s) => s.id)).toEqual(['n', 'd']);
  });

  it('стрелки идут по половинам через границу дня', () => {
    const size = { rows: 4, days: 3, halves: 2 };
    expect(moveFocus({ row: 0, day: 0, half: 1 }, 'ArrowRight', size)).toEqual({ row: 0, day: 1, half: 0 });
    expect(moveFocus({ row: 0, day: 1, half: 0 }, 'ArrowLeft', size)).toEqual({ row: 0, day: 0, half: 1 });
    expect(moveFocus({ row: 0, day: 0, half: 0 }, 'ArrowLeft', size)).toEqual({ row: 0, day: 0, half: 0 });
    expect(moveFocus({ row: 3, day: 2, half: 1 }, 'ArrowDown', size)).toEqual({ row: 3, day: 2, half: 1 });
    expect(moveFocus({ row: 0, day: 0, half: 0 }, 'x', size)).toBeNull();
  });

  it('клавиши: Н, Д (и латиница), О, Delete', () => {
    expect(keyAction('н', [NIGHT, DAY])).toEqual({ type: 'set', shiftId: 'n' });
    expect(keyAction('D', [NIGHT, DAY])).toEqual({ type: 'set', shiftId: 'd' });
    expect(keyAction('О', [NIGHT, DAY])).toEqual({ type: 'absence' });
    expect(keyAction('Delete', [NIGHT, DAY])).toEqual({ type: 'clear' });
    expect(keyAction('ArrowLeft', [NIGHT, DAY])).toBeNull();
  });

  it('вкладка по умолчанию — график текущего месяца', () => {
    const s = (start: string, end: string) => ({ periodStart: start, periodEnd: end }) as Parameters<typeof defaultSeries>[0][number];
    const items = [s('2026-12-21', '2026-12-31'), s('2027-01-01', '2027-01-31')];
    expect(defaultSeries(items, '2026-12-25')?.periodStart).toBe('2026-12-21');
    expect(defaultSeries(items, '2026-12-01')?.periodStart).toBe('2026-12-21');
    expect(defaultSeries(items, '2027-03-01')?.periodStart).toBe('2027-01-01');
  });
});
