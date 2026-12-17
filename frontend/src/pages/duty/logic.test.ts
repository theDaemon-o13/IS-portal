import { describe, expect, it } from 'vitest';
import { defaultSeries, halfTitle, halves, keyAction, moveFocus, shiftSpan } from './logic';

const NIGHT = { id: 'n', code: 'night', letter: 'Н', name: 'Ночь', startsAt: '22:00', endsAt: '10:00', required: true };
const DAY = { id: 'd', code: 'day', letter: 'Д', name: 'День', startsAt: '10:00', endsAt: '22:00', required: true };

describe('дежурство: логика сетки', () => {
  it('ночь на D начинается накануне в 22:00; подсказка — точное время', () => {
    expect(shiftSpan(NIGHT, '2026-12-21')).toEqual({ start: { date: '2026-12-20', time: '22:00' }, end: { date: '2026-12-21', time: '10:00' } });
    expect(halfTitle('Тестов А.', NIGHT, '2026-12-21')).toBe('Тестов А.: ночь 20 дек 22:00 → 21 дек 10:00');
    expect(halfTitle('Тестов А.', DAY, '2027-01-01')).toBe('Тестов А.: день 1 янв 10:00 → 1 янв 22:00');
    expect(shiftSpan(NIGHT, '2027-01-01').start.date).toBe('2026-12-31');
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
