import { describe, expect, it } from 'vitest';
import { reportQs } from '../../api/reports';
import { canSeeReports, canSeeTaskStats, defaultTitle, hasFilters, hasLetter, lastQuarter, parseQuery, periodText, quarterRange, reportPrecheck } from './logic';

describe('«Отчёты» (1.18.0)', () => {
  it('раздел — ib.work и один из кодов; «По задачам» — tasks.report', () => {
    expect(canSeeReports(['ib.work'])).toBe(false);
    expect(canSeeReports(['reports.manage'])).toBe(false);
    for (const p of ['reports.view', 'reports.soc', 'reports.manage']) expect(canSeeReports(['ib.work', p])).toBe(true);
    expect(canSeeTaskStats(['ib.work', 'tasks.report'])).toBe(true);
    expect(canSeeTaskStats(['ib.work', 'reports.manage'])).toBe(false);
  });
  it('фильтры из адреса: мусор отбрасывается, запрос — только заполненное', () => {
    const q = parseQuery(new URLSearchParams('type=audit&status=final&from=2026-01-01&q=план&archived=1'));
    expect(q).toMatchObject({ type: 'audit', status: 'final', from: '2026-01-01', q: 'план', archived: true });
    const bad = parseQuery(new URLSearchParams('type=evil&status=superseded&from=вчера&author=1'));
    expect(hasFilters(bad)).toBe(false);
    expect(reportQs(bad)).toBe('limit=50');
    expect(new URLSearchParams(reportQs(q, 'c1')).get('cursor')).toBe('c1');
  });
  it('кварталы и подпись периода', () => {
    expect(quarterRange(2026, 1)).toEqual({ periodStart: '2026-01-01', periodEnd: '2026-03-31' });
    expect(quarterRange(2026, 2).periodEnd).toBe('2026-06-30');
    expect(quarterRange(2026, 4)).toEqual({ periodStart: '2026-10-01', periodEnd: '2026-12-31' });
    expect(lastQuarter('2027-02-10')).toEqual({ year: 2026, quarter: 4 });
    expect(lastQuarter('2026-12-23')).toEqual({ year: 2026, quarter: 3 });
    expect(periodText({ type: 'quarterly', ...quarterRange(2026, 3), shiftName: null })).toBe('3 квартал 2026');
    expect(periodText({ type: 'audit', periodStart: '2026-01-05', periodEnd: '2026-01-09', shiftName: null })).toBe('05.01.2026 — 09.01.2026');
    expect(defaultTitle({ type: 'soc_shift', periodStart: '2026-12-23', periodEnd: '2026-12-23', shiftName: 'Ночь' })).toBe('Отчёт смены SOC за 23.12.2026, Ночь');
    expect(defaultTitle({ type: 'audit', periodStart: '2026-01-05', periodEnd: '2026-01-09', shiftName: null })).toBe('');
  });
  it('письмо в карточке — только заполненное', () => {
    const empty = { subject: '', to: '', number: '', on: null, body: '' };
    expect(hasLetter(empty)).toBe(false);
    expect(hasLetter({ ...empty, body: '  ' })).toBe(false);
    for (const p of [{ subject: 'Тема' }, { to: 'Кому' }, { number: '1' }, { on: '2026-12-23' }, { body: 'Текст' }]) expect(hasLetter({ ...empty, ...p })).toBe(true);
  });
  it('письмо файлом — отказ с пояснением', () => {
    expect(reportPrecheck({ name: 'Письмо.MSG', size: 10 })).toContain('Сохраните письмо в PDF');
    expect(reportPrecheck({ name: 'a.eml', size: 10 })).toContain('Сохраните письмо в PDF');
    expect(reportPrecheck({ name: 'a.pdf', size: 10 })).toBeNull();
  });
});
