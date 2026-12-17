import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DEFAULT_DUTY_FORM } from '../../lib/duty-settings.js';
import { buildDutyForm, DEFAULT_FIXTURE, FIXTURE_NAMES, rotationPeople } from '../../test/duty-form-fixture.js';
import { FormParseError, monthIndex, normTj, parseDutyForm } from './form-parse.js';

const FIXTURE = readFileSync(new URL('../../../test/fixtures/duty-form-2026-12.xlsx', import.meta.url));

describe('дежурство: разбор утверждённой формы', () => {
  it('таджикские буквы и старое написание равны', () => {
    expect(normTj('Вақти шабонарӯз')).toBe(normTj('Вакти шабонаруз'));
    expect(normTj('РӮЗҲОИ МОҲ')).toBe(normTj('РУЗҲОИ МОХ'));
    expect(normTj('"Тасдиқ мекунам"')).toBe('тасдик мекунам');
    expect(monthIndex('декабр')).toBe(11);
    expect(monthIndex('ДЕКАБРИ')).toBe(11);
    expect(monthIndex('январ')).toBe(0);
    expect(monthIndex('май')).toBe(4);
    expect(monthIndex('соли')).toBeNull();
  });

  it('образец (декабрь 21–31, старое написание): месяц, дни, дежурные, смены, подписи', async () => {
    const f = await parseDutyForm(FIXTURE, DEFAULT_DUTY_FORM);
    expect(f.month).toBe(11);
    expect(f.year).toBe(2026);
    expect(f.dayNumbers).toEqual([21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31]);
    expect(f.rows.map((r) => r.formName)).toEqual(FIXTURE_NAMES);
    expect(f.rows.map((r) => ({ nights: r.nights, days: r.days }))).toEqual(rotationPeople(FIXTURE_NAMES, 21, 31).map((p) => ({ nights: p.nights, days: p.days })));
    expect(f.rows[0]?.formPosition).toBe('Мутахассиси навбатдор');
    expect(f.approverTitle).toBe('Раиси Раёсати ҶСП "Намуна"');
    expect(f.approverName).toBe('Образцов В.');
    expect(f.preparedByName).toBe('Пробный Г.');
    expect(f.warnings).toEqual([]);
  });

  it('исправленное написание, январь на 31 день', async () => {
    const buf = await buildDutyForm({ ...DEFAULT_FIXTURE, oldSpelling: false, monthWord: 'январ', year: 2027, firstDay: 1, lastDay: 31, people: rotationPeople(FIXTURE_NAMES, 1, 31) });
    const f = await parseDutyForm(buf, DEFAULT_DUTY_FORM);
    expect([f.month, f.year]).toEqual([0, 2027]);
    expect(f.dayNumbers).toHaveLength(31);
    expect(f.rows[3]?.nights).toEqual(rotationPeople(FIXTURE_NAMES, 1, 31)[3]?.nights);
  });

  it('месяца в заголовке нет — null, спросить в предпросмотре', async () => {
    const f = await parseDutyForm(await buildDutyForm({ ...DEFAULT_FIXTURE, monthWord: null }), DEFAULT_DUTY_FORM);
    expect([f.month, f.year]).toEqual([null, null]);
    expect(f.rows).toHaveLength(4);
  });

  it('не та книга — понятная ошибка', async () => {
    await expect(parseDutyForm(Buffer.from('not xlsx'), DEFAULT_DUTY_FORM)).rejects.toBeInstanceOf(FormParseError);
  });
});
