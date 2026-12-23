import { afterEach, describe, expect, it, vi } from 'vitest';
import { todayIso } from './today.js';

afterEach(() => vi.restoreAllMocks());

describe('todayIso', () => {
  it('граница суток — по часовому поясу, а не по UTC', () => {
    expect(todayIso(new Date('2026-12-23T18:59:59Z'), 'Asia/Dushanbe')).toBe('2026-12-23');
    expect(todayIso(new Date('2026-12-23T19:00:00Z'), 'Asia/Dushanbe')).toBe('2026-12-24');
  });

  it('у каждого пояса свой форматтер', () => {
    const at = new Date('2026-12-23T19:00:00Z');
    expect([todayIso(at, 'Asia/Dushanbe'), todayIso(at, 'UTC'), todayIso(at, 'Asia/Dushanbe')]).toEqual(['2026-12-24', '2026-12-23', '2026-12-24']);
  });

  it('тысячи дат — один форматтер: иначе память backend растёт до гигабайтов (1.18.2)', () => {
    const created = vi.spyOn(Intl, 'DateTimeFormat');
    // Пояс, которого нет в других тестах: форматтер ещё не создан.
    for (let i = 0; i < 5_000; i++) todayIso(new Date(1_750_000_000_000 + i * 3_600_000), 'Asia/Tashkent');
    expect(created).toHaveBeenCalledTimes(1);
  });
});
