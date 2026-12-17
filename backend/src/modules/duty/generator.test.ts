import { describe, expect, it } from 'vitest';
import { parseHm, restHours, shiftInterval } from '../../lib/duty-time.js';
import { checkSchedule, normHours, replacementCandidates, type CheckInput } from './checks.js';
import { defaultPhase, generate, inferPhase, refillPlan, templateRests } from './generator.js';
import { periodDates, type Cell, type Shift } from './model.js';

function must<T>(v: T | undefined | null): T {
  if (v === undefined || v === null) throw new Error('нет значения');
  return v;
}

const SHIFTS: Shift[] = [
  { id: 'N', code: 'night', letter: 'Н', name: 'Ночь', startsAt: parseHm('22:00'), endsAt: parseHm('10:00'), required: true },
  { id: 'D', code: 'day', letter: 'Д', name: 'День', startsAt: parseHm('10:00'), endsAt: parseHm('22:00'), required: true },
];
const STEPS = ['night', 'day', null, null];
const PEOPLE = ['u0', 'u1', 'u2', 'u3'];
const members = PEOPLE.map((userId, i) => ({ userId, phase: defaultPhase(i, 4) }));
const named = PEOPLE.map((userId, i) => ({ userId, name: must(['Тестов А.', 'Примеров Б.', 'Образцов В.', 'Пробный Г.'][i]) }));
const NIGHT = { from: parseHm('22:00'), to: parseHm('06:00') };
const base = (cells: Cell[], extra: Partial<CheckInput> = {}): CheckInput => ({
  dates: periodDates('2027-01-01', '2027-01-31'), shifts: SHIFTS, members: named, cells, absences: [], minRestHours: 24, night: NIGHT, ...extra,
});

describe('генератор ротации', () => {
  it('цикл «Н, Д, —, —» на 4 человек закрывает все сутки января без пробелов и двойных', () => {
    const cells = generate(periodDates('2027-01-01', '2027-01-31'), members, STEPS, SHIFTS);
    const r = checkSchedule(base(cells));
    expect(r.issues).toEqual([]);
    expect(r.gapDays).toBe(0);
    expect(cells).toHaveLength(62);
  });

  it('отдых чередуется 24 и 48 ч, 24 ч подряд не бывает', () => {
    const cells = generate(periodDates('2027-01-01', '2027-01-31'), members, STEPS, SHIFTS).filter((c) => c.userId === 'u0');
    const byId = new Map(SHIFTS.map((s) => [s.id, s]));
    const ivs = cells.map((c) => shiftInterval(c.date, must(byId.get(c.shiftId)))).sort((a, b) => a.start - b.start);
    const rests = ivs.slice(1).map((iv, i) => restHours(must(ivs[i]), iv));
    expect(new Set(rests)).toEqual(new Set([24, 48]));
    for (let i = 1; i < rests.length; i++) expect(rests[i]).not.toBe(rests[i - 1]);
    expect(templateRests(STEPS, SHIFTS).map((r) => r.hours)).toEqual([24, 48]);
  });

  it('продолжение с прошлого месяца даёт ту же фазу, что непрерывный расчёт', () => {
    const dec = generate(periodDates('2026-12-21', '2026-12-31'), members, STEPS, SHIFTS);
    const continuous = generate(periodDates('2026-12-21', '2027-01-31'), members, STEPS, SHIFTS).filter((c) => c.date >= '2027-01-01');
    const code = (id: string) => must(SHIFTS.find((s) => s.id === id)).code;
    const inferred = PEOPLE.map((userId) => ({
      userId,
      phase: must(inferPhase(STEPS, periodDates('2026-12-21', '2026-12-31').map((date) => {
        const c = dec.find((x) => x.userId === userId && x.date === date);
        return { date, code: c ? code(c.shiftId) : null };
      }))),
    }));
    expect(inferred.map((m) => m.phase)).toEqual(members.map((m) => m.phase));
    expect(generate(periodDates('2027-01-01', '2027-01-31'), inferred, STEPS, SHIFTS)).toEqual(continuous);
  });

  it('неполный период 21–31: 11 дней, все сутки закрыты, отсутствие пропускается', () => {
    const dates = periodDates('2026-12-21', '2026-12-31');
    expect(dates).toHaveLength(11);
    const cells = generate(dates, members, STEPS, SHIFTS, [{ userId: 'u0', dateFrom: '2026-12-25', dateTo: '2026-12-26' }]);
    expect(cells.some((c) => c.userId === 'u0' && (c.date === '2026-12-25' || c.date === '2026-12-26'))).toBe(false);
    expect(checkSchedule(base(generate(dates, members, STEPS, SHIFTS), { dates })).issues).toEqual([]);
  });

  it('«Перезаполнить» не трогает ручные ячейки', () => {
    const dates = periodDates('2027-01-01', '2027-01-08');
    const gen = generate(dates, members, STEPS, SHIFTS);
    const manual: Cell = { ...must(gen[0]), shiftId: must(gen[0]).shiftId === 'N' ? 'D' : 'N', source: 'manual' };
    const autoChanged: Cell = { ...must(gen[1]), shiftId: must(gen[1]).shiftId === 'N' ? 'D' : 'N' };
    const extra: Cell = { date: '2027-01-08', userId: 'u9', shiftId: 'N', source: 'auto' };
    const plan = refillPlan([manual, autoChanged, extra, ...gen.slice(2, -3)], gen);
    expect(plan.change.map((c) => c.before)).toEqual([autoChanged]);
    expect(plan.remove).toEqual([extra]);
    expect(plan.add).toHaveLength(3);
    expect([...plan.add, ...plan.change.map((c) => c.after)].some((c) => c.date === manual.date && c.userId === manual.userId)).toBe(false);
  });
});

describe('проверки', () => {
  const dates = periodDates('2027-01-01', '2027-01-31');
  const full = generate(dates, members, STEPS, SHIFTS);

  it('пробел и двойная смена находятся и блокируют', () => {
    const without = full.filter((c) => !(c.date === '2027-01-14' && c.shiftId === 'N'));
    const gap = checkSchedule(base(without));
    expect(gap.issues.map((i) => [i.kind, i.date, i.message])).toEqual([['gap', '2027-01-14', 'Нет смены «Ночь» на 14.01']]);
    expect(gap.blocking).toBe(1);
    const free = full.find((c) => c.date === '2027-01-14' && c.shiftId !== 'D' && c.shiftId !== 'N');
    expect(free).toBeUndefined();
    const someoneOff = must(PEOPLE.find((u) => !full.some((c) => c.userId === u && c.date === '2027-01-14')));
    const dbl = checkSchedule(base([...full, { date: '2027-01-14', userId: someoneOff, shiftId: 'D', source: 'manual' }]));
    expect(dbl.issues.filter((i) => i.kind === 'double')).toHaveLength(1);
    expect(dbl.blocking).toBeGreaterThan(0);
  });

  it('день D и ночь на D+1 у одного человека — «0 ч отдыха», предупреждение', () => {
    const r = checkSchedule(base([
      { date: '2027-01-14', userId: 'u0', shiftId: 'D', source: 'manual' },
      { date: '2027-01-15', userId: 'u0', shiftId: 'N', source: 'manual' },
    ], { dates: ['2027-01-14', '2027-01-15'] }));
    const rest = r.issues.filter((i) => i.kind === 'rest');
    expect(rest.map((i) => i.message)).toEqual(['Тестов А.: 0 ч отдыха между «День» 14.01 и «Ночь» на 15.01']);
    expect(must(rest[0]).blocking).toBe(false);
  });

  it('день 31-го прошлого графика и ночь на 1-е нового — тоже 0 ч', () => {
    const r = checkSchedule(base([{ date: '2027-01-01', userId: 'u0', shiftId: 'N', source: 'auto' }], {
      dates: ['2027-01-01'], prevCells: [{ date: '2026-12-31', userId: 'u0', shiftId: 'D', source: 'auto' }],
    }));
    expect(r.issues.find((i) => i.kind === 'rest')?.message).toBe('Тестов А.: 0 ч отдыха между «День» 31.12 (прошлый график) и «Ночь» на 01.01');
  });

  it('часы и ночные часы по каждому', () => {
    const r = checkSchedule(base(full));
    const t = must(r.totals.find((x) => x.userId === 'u0'));
    expect(t.hours).toBe(t.shifts * 12);
    const nights = full.filter((c) => c.userId === 'u0' && c.shiftId === 'N').length;
    expect(t.nightHours).toBe(nights * 8);
  });

  it('назначение на дату отсутствия блокирует; замену не предлагают отсутствующим и нарушающим отдых', () => {
    const cells = full.filter((c) => !(c.date === '2027-01-14' && c.shiftId === 'N'));
    const absences = [{ userId: 'u3', dateFrom: '2027-01-14', dateTo: '2027-01-14' }];
    const input = base(cells, { absences });
    const conflict = checkSchedule(base([...cells, { date: '2027-01-14', userId: 'u3', shiftId: 'N', source: 'manual' }], { absences }));
    expect(conflict.issues.some((i) => i.kind === 'absence_conflict')).toBe(true);
    const cand = replacementCandidates(input, '2027-01-14', 'N');
    expect(cand.map((c) => c.userId)).not.toContain('u3');
    for (const c of cand) expect(c.shortRest).toBe(false);
  });

  it('норма: рабочие дни × 8 минус 1 ч перед праздником', () => {
    const cal = { weekendDays: [6, 7], days: new Map([['2027-01-01', 'holiday' as const]]) };
    // Декабрь 2026, 21–31: рабочие 21–25, 28–31 = 9 дней; 31.12 — перед праздником 01.01.
    expect(normHours(periodDates('2026-12-21', '2026-12-31'), cal)).toBe(9 * 8 - 1);
  });
});
