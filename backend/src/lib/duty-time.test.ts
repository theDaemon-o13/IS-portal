import { describe, expect, it } from 'vitest';
import {
  dayStart, fromLocal, localToInstant, nightMinutes, nowLocal, parseHm, restHours, rotationIndex, shiftHours,
  shiftInterval, shiftMinutes,
} from './duty-time.js';

const NIGHT = { startsAt: parseHm('22:00'), endsAt: parseHm('10:00') };
const DAY = { startsAt: parseHm('10:00'), endsAt: parseHm('22:00') };
const at = (local: number) => { const f = fromLocal(local); return `${f.date} ${f.time}`; };

describe('duty-time', () => {
  it('часы и ночные часы считаются из начала и конца', () => {
    expect(shiftHours(NIGHT)).toEqual({ hours: 12, nightHours: 8 });
    expect(shiftHours(DAY)).toEqual({ hours: 12, nightHours: 0 });
    expect(shiftMinutes(NIGHT)).toBe(720);
    expect(shiftHours({ startsAt: parseHm('20:00'), endsAt: parseHm('08:00') })).toEqual({ hours: 12, nightHours: 8 });
    expect(shiftHours({ startsAt: parseHm('00:00'), endsAt: parseHm('12:00') })).toEqual({ hours: 12, nightHours: 6 });
  });

  it('смена относится к дате, в которую заканчивается', () => {
    const n = shiftInterval('2026-12-22', NIGHT);
    expect([at(n.start), at(n.end)]).toEqual(['2026-12-21 22:00', '2026-12-22 10:00']);
    const d = shiftInterval('2026-12-21', DAY);
    expect([at(d.start), at(d.end)]).toEqual(['2026-12-21 10:00', '2026-12-21 22:00']);
    // Первая ночь периода с 1-го начинается 31-го прошлого месяца в 22:00.
    const first = shiftInterval('2027-01-01', NIGHT);
    expect(at(first.start)).toBe('2026-12-31 22:00');
  });

  it('ночные минуты интервала через полночь', () => {
    expect(nightMinutes(shiftInterval('2026-12-22', NIGHT)) / 60).toBe(8);
    expect(nightMinutes(shiftInterval('2026-12-22', DAY))).toBe(0);
  });

  it('отдых: день D и ночь на D+1 — 0 ч; ночь на D и день D+1 — 24 ч; день D+1 и ночь на D+4 — 48 ч', () => {
    expect(restHours(shiftInterval('2026-12-21', DAY), shiftInterval('2026-12-22', NIGHT))).toBe(0);
    expect(restHours(shiftInterval('2026-12-21', NIGHT), shiftInterval('2026-12-22', DAY))).toBe(24);
    expect(restHours(shiftInterval('2026-12-22', DAY), shiftInterval('2026-12-25', NIGHT))).toBe(48);
  });

  it('«сейчас» — по +05: 16:59Z и 17:00Z 21-го — 21:59 и 22:00 местного', () => {
    const tz = 'Asia/Dushanbe';
    expect(at(nowLocal(new Date('2026-12-21T16:59:00Z'), tz))).toBe('2026-12-21 21:59');
    expect(at(nowLocal(new Date('2026-12-21T17:00:00Z'), tz))).toBe('2026-12-21 22:00');
    expect(at(nowLocal(new Date('2026-12-21T19:30:00Z'), tz))).toBe('2026-12-22 00:30');
    expect(localToInstant(dayStart('2026-12-22') + 600, tz).toISOString()).toBe('2026-12-22T05:00:00.000Z');
  });

  it('индекс ротации от общей опорной даты: продолжение = непрерывный расчёт', () => {
    expect(rotationIndex('2000-01-01', 0, 4)).toBe(0);
    expect(rotationIndex('2000-01-02', 0, 4)).toBe(1);
    expect(rotationIndex('2000-01-01', 3, 4)).toBe(3);
    // 31.12 и 01.01 — соседние шаги независимо от месяца.
    const a = rotationIndex('2026-12-31', 1, 4);
    expect(rotationIndex('2027-01-01', 1, 4)).toBe((a + 1) % 4);
  });
});
