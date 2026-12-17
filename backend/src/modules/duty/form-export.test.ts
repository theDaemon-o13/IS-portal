// Эталон выгрузки по утверждённой форме (задание 1.15.0, п. 9): вымышленный график 21–31 декабря, 4 дежурных, и январь
// на 31 день. Значения, объединения, ширины, высоты, заливки, диагональ, шрифты, печать; полный снимок листа —
// test/fixtures/duty-form-golden-2026-12.json. Плюс круг: выгрузка читается импортом в те же смены.
import ExcelJS from 'exceljs';
import { describe, expect, it } from 'vitest';
import { DEFAULT_DUTY_FORM } from '../../lib/duty-settings.js';
import { FIXTURE_NAMES, rotationPeople } from '../../test/duty-form-fixture.js';
import {
  ANALYSIS_HEADERS, buildAnalysisWorkbook, buildFormWorkbook, FORM_FONT, formFileName, type FormInput,
} from './form-export.js';
import { parseDutyForm } from './form-parse.js';
import { periodDates } from './model.js';

const NIGHT = { id: 'n', formName: 'Шаб', formCaption: '8сШаб\n4сРӯз', startsAt: 22 * 60, endsAt: 10 * 60 };
const DAY = { id: 'd', formName: 'Рӯз', formCaption: '12сРӯз', startsAt: 10 * 60, endsAt: 22 * 60 };

function input(start: string, end: string, absences: FormInput['absences'] = []): FormInput {
  const first = Number(start.slice(8));
  const last = Number(end.slice(8));
  const people = rotationPeople(FIXTURE_NAMES, first, last);
  const ym = start.slice(0, 8);
  const d = (n: number) => `${ym}${String(n).padStart(2, '0')}`;
  return {
    form: DEFAULT_DUTY_FORM, year: Number(start.slice(0, 4)), month: Number(start.slice(5, 7)) - 1, dates: periodDates(start, end),
    approverTitle: 'Раиси Раёсати ҶСП "Намуна"', approverName: 'Образцов В.', preparedByName: 'Пробный Г.',
    members: FIXTURE_NAMES.map((name, k) => ({ userId: `u${k}`, formName: name, formPosition: 'Мутахассиси навбатдор' })),
    night: NIGHT, day: DAY,
    cells: people.flatMap((p, k) => [
      ...p.nights.map((n) => ({ date: d(n), userId: `u${k}`, shiftId: 'n' })),
      ...p.days.map((n) => ({ date: d(n), userId: `u${k}`, shiftId: 'd' })),
    ]).filter((c) => !absences.some((a) => a.userId === c.userId && a.dateFrom <= c.date && c.date <= a.dateTo)),
    absences,
  };
}

async function reload(wb: ExcelJS.Workbook) {
  const buf = Buffer.from(await wb.xlsx.writeBuffer());
  const back = new ExcelJS.Workbook();
  await back.xlsx.load(buf as unknown as ArrayBuffer);
  return { buf, ws: back.worksheets[0] as ExcelJS.Worksheet };
}

/** Снимок листа: всё, что сверяется с утверждённым файлом. */
function describeSheet(ws: ExcelJS.Worksheet) {
  const cells: Record<string, unknown> = {};
  ws.eachRow({ includeEmpty: false }, (row) => {
    row.eachCell({ includeEmpty: false }, (c) => {
      if (c.isMerged && c.master.address !== c.address) return;
      const fill = c.fill?.type === 'pattern' ? (c.fill.fgColor as { theme?: number; tint?: number } | undefined) : undefined;
      cells[c.address] = {
        v: c.value ?? null,
        font: c.font ? `${c.font.name ?? ''} ${c.font.size ?? ''}${c.font.bold ? ' b' : ''}` : null,
        ...(fill ? { fill: `theme ${fill.theme} tint ${fill.tint}` } : {}),
        ...(c.border?.diagonal?.style ? { diagonal: c.border.diagonal } : {}),
        ...(c.alignment ? { align: [c.alignment.horizontal ?? '', c.alignment.wrapText ? 'wrap' : ''].join(' ').trim() } : {}),
      };
    });
  });
  const rows: Record<number, number> = {};
  ws.eachRow((row, n) => { if (row.height) rows[n] = row.height; });
  return {
    name: ws.name,
    merges: [...(ws.model.merges ?? [])].sort(),
    widths: ws.columns.map((c) => c.width ?? null),
    heights: rows,
    pageSetup: {
      paperSize: ws.pageSetup.paperSize, orientation: ws.pageSetup.orientation, fitToPage: ws.pageSetup.fitToPage,
      fitToWidth: ws.pageSetup.fitToWidth, fitToHeight: ws.pageSetup.fitToHeight, printArea: ws.pageSetup.printArea,
    },
    cells,
  };
}

describe('дежурство: выгрузка по утверждённой форме', () => {
  it('декабрь 21–31, 4 дежурных: эталон', async () => {
    const { ws } = await reload(buildFormWorkbook(input('2026-12-21', '2026-12-31')));
    // L = G + 10 = Q (17): блок утверждения N:R, заголовок B8:Q9.
    expect(ws.model.merges).toEqual(expect.arrayContaining(['N2:R2', 'N3:R3', 'N4:R4', 'N5:R5', 'N6:R6', 'B8:Q9', 'B10:B11', 'C10:D11', 'E10:E11', 'F10:F11', 'G10:Q10', 'B12:B13', 'C12:D13', 'E12:E13', 'C21:G21']));
    expect(ws.getCell('N2').value).toBe('"Тасдиқ мекунам"');
    expect(ws.getCell('N2').font).toMatchObject({ name: FORM_FONT, size: 11, bold: true });
    expect(ws.getCell('N4').value).toBe('Образцов В.________________');
    expect(ws.getCell('N6').value).toBe('"_____"   ______________. 2026с');
    expect(ws.getCell('B8').value).toBe('ҶАДВАЛИ НАВБАТДОРИИ МАЪМУРИ БЕХАТАРИИ ИТТИЛООТИ ҶСП "НАМУНА" - декабр соли 2026.');
    expect(ws.getCell('B8').font).toMatchObject({ bold: true, size: 10 });
    expect(ws.getCell('G10').value).toBe('РӮЗҲОИ МОҲ');
    expect([ws.getCell('G11').value, ws.getCell('Q11').value]).toEqual([21, 31]);
    expect([ws.getColumn('A').width, ws.getColumn('B').width, ws.getColumn('C').width, ws.getColumn('D').width, ws.getColumn('E').width, ws.getColumn('F').width, ws.getColumn('G').width, ws.getColumn('Q').width])
      .toEqual([3.66, 5.11, 17.44, 7.44, 14, 16.55, 7.22, 7.22]);
    expect([ws.getRow(12).height, ws.getRow(13).height]).toEqual([20.4, 15]);
    expect(ws.getCell('C12').value).toBe('Тестов А');
    expect(ws.getCell('C12').font).toMatchObject({ bold: true, size: 11 });
    expect(ws.getCell('C12').alignment?.horizontal).toBe('left');
    expect(ws.getCell('E12').alignment?.wrapText).toBe(true);
    expect([ws.getCell('F12').value, ws.getCell('F13').value]).toEqual(['Шаб (22:00-10:00)', 'Рӯз (10:00-22:00)']);
    // Тестов А: ночь 21-го (G12), день 22-го (H13), отдых 23–24 (I, J — обе строки залиты).
    expect(ws.getCell('G12').value).toBe('8сШаб\n4сРӯз');
    expect(ws.getCell('G12').font).toMatchObject({ bold: true, size: 6 });
    expect(ws.getCell('G12').alignment?.wrapText).toBe(true);
    expect(ws.getCell('G12').border?.diagonal).toMatchObject({ style: 'thin', down: true });
    expect(ws.getCell('H13').value).toBe('12сРӯз');
    expect(ws.getCell('H13').alignment?.horizontal).toBe('center');
    for (const a of ['I12', 'I13', 'J12', 'J13']) expect(ws.getCell(a).fill).toMatchObject({ type: 'pattern', pattern: 'solid', fgColor: { theme: 5, tint: 0.5999938962981048 } });
    const g13 = ws.getCell('G13').fill;
    expect(g13?.type === 'pattern' ? g13.pattern : 'none').toBe('none');
    expect(ws.getCell('B10').border).toMatchObject({ top: { style: 'thin' }, left: { style: 'thin' } });
    expect(ws.getCell('Q19').border).toMatchObject({ bottom: { style: 'thin' }, right: { style: 'thin' } });
    expect(ws.getCell('C21').value).toBe('ТАЙЁР КАРД:  Пробный Г. ______________');
    expect(ws.getCell('C23').value).toBe('Бо ҷадвали навбатдорӣ шинос шудам:');
    expect([25, 27, 29, 31].map((r) => [ws.getCell(r, 3).value, ws.getCell(r, 4).value])).toEqual(Array(4).fill(['______________________', '______________________']));
    expect(ws.pageSetup).toMatchObject({ paperSize: 9, orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0 });
    await expect(JSON.stringify(describeSheet(ws), null, 1)).toMatchFileSnapshot('../../../test/fixtures/duty-form-golden-2026-12.json');
  });

  it('январь на 31 день: столбцы G…AK, блок утверждения до AL, отсутствие — заливка отдыха', async () => {
    const { ws } = await reload(buildFormWorkbook(input('2027-01-01', '2027-01-31', [{ userId: 'u0', dateFrom: '2027-01-05', dateTo: '2027-01-06' }])));
    expect(ws.model.merges).toEqual(expect.arrayContaining(['AH2:AL2', 'B8:AK9', 'G10:AK10']));
    expect(ws.getCell('AK11').value).toBe(31);
    expect(ws.getColumn('AK').width).toBe(7.22);
    expect(ws.getCell('B8').value).toMatch(/- январ соли 2027\.$/);
    // Тестов А в цикле: ночь 5-го — но отпуск 5–6: обе строки залиты.
    for (const a of ['K12', 'K13', 'L12', 'L13']) expect(ws.getCell(a).fill).toMatchObject({ fgColor: { theme: 5 } });
    expect(ws.getCell('K12').value).toBeNull();
  });

  it('круг: выгрузку читает импорт — те же смены', async () => {
    const src = input('2026-12-21', '2026-12-31');
    const { buf } = await reload(buildFormWorkbook(src));
    const parsed = await parseDutyForm(buf, DEFAULT_DUTY_FORM);
    expect([parsed.month, parsed.year]).toEqual([11, 2026]);
    expect(parsed.rows.map((r) => ({ name: r.formName, nights: r.nights, days: r.days })))
      .toEqual(rotationPeople(FIXTURE_NAMES, 21, 31).map((p) => ({ name: p.name, nights: p.nights, days: p.days })));
    expect([parsed.approverName, parsed.preparedByName]).toEqual(['Образцов В.', 'Пробный Г.']);
    expect(formFileName('2026-12-21', 2)).toBe('График_SOC_2026-12_v2.xlsx');
  });
});

describe('дежурство: выгрузка для анализа', () => {
  it('строка — смена; ночь на 01.01 начинается 31.12 в 22:00; заголовок закреплён, автофильтр', async () => {
    const wb = buildAnalysisWorkbook({
      label: 'Январь 2027', versionNo: 1, statusLabel: 'Утверждён', night: { from: 22 * 60, to: 6 * 60 },
      shifts: [{ id: 'n', name: 'Ночь', startsAt: 22 * 60, endsAt: 10 * 60 }, { id: 'd', name: 'День', startsAt: 10 * 60, endsAt: 22 * 60 }],
      names: new Map([['u0', 'Тестов Алишер']]),
      cells: [{ date: '2027-01-01', userId: 'u0', shiftId: 'd', source: 'manual' }, { date: '2027-01-01', userId: 'u0', shiftId: 'n', source: 'auto' }],
    });
    const { ws } = await reload(wb);
    expect(ws.getRow(1).values).toEqual([undefined, ...ANALYSIS_HEADERS]);
    expect(ws.getRow(2).values).toEqual([undefined, '01.01.2027', 'пт', 'Тестов Алишер', 'Ночь', '31.12.2026 22:00', '01.01.2027 10:00', 12, 8, 'нет', 'Январь 2027', 1, 'Утверждён']);
    expect(ws.getRow(3).getCell(9).value).toBe('да');
    expect(ws.views[0]).toMatchObject({ state: 'frozen', ySplit: 1 });
    expect(ws.autoFilter).toBeTruthy();
    expect(ws.model.merges ?? []).toEqual([]);
  });
});
