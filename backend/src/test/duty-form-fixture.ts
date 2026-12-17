// Вымышленная утверждённая форма графика дежурств той же структуры, что у настоящей (задание 1.15.0, п. 7 и 9):
// блок «Тасдиқ мекунам» справа сверху, заголовок «… - <месяц> соли <год>.», шапка в строках 10–11, по две строки на
// дежурного («Шаб» и «Рӯз»), под таблицей «ТАЙЁР КАРД:». Люди и организация — вымышленные.
// Файл test/fixtures/duty-form-2026-12.xlsx собран этой функцией: npx tsx scripts/make-duty-fixture.ts
import ExcelJS from 'exceljs';

export interface FixturePerson { name: string; position: string; nights: number[]; days: number[] }

export interface FixtureOptions {
  /** Месяц по-таджикски в заголовке (null — заголовка с месяцем нет). */
  monthWord: string | null;
  year: number;
  firstDay: number;
  lastDay: number;
  people: FixturePerson[];
  /** Старое написание: «Руз», «РУЗҲОИ МОХ», «Вакти шабонаруз». */
  oldSpelling: boolean;
  approverTitle: string;
  approverName: string;
  preparedBy: string;
}

/** Цикл «Н, Д, —, —» со сдвигом k-го на k дней: каждые сутки закрыты. */
export function rotationPeople(names: readonly string[], firstDay: number, lastDay: number): FixturePerson[] {
  return names.map((name, k) => {
    const nights: number[] = [];
    const days: number[] = [];
    for (let d = firstDay; d <= lastDay; d += 1) {
      const step = (d - firstDay + k) % 4;
      if (step === 0) nights.push(d);
      if (step === 1) days.push(d);
    }
    return { name, position: 'Мутахассиси навбатдор', nights, days };
  });
}

export const FIXTURE_NAMES = ['Тестов А', 'Примеров Б', 'Образцов В', 'Пробный Г'];

export const DEFAULT_FIXTURE: FixtureOptions = {
  monthWord: 'декабр', year: 2026, firstDay: 21, lastDay: 31,
  people: rotationPeople(FIXTURE_NAMES, 21, 31),
  oldSpelling: true,
  approverTitle: 'Раиси Раёсати ҶСП "Намуна"',
  approverName: 'Образцов В.',
  preparedBy: 'Пробный Г.',
};

export async function buildDutyForm(opts: FixtureOptions = DEFAULT_FIXTURE): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.created = new Date('2026-12-15T00:00:00Z');
  wb.modified = wb.created;
  const ws = wb.addWorksheet('График');
  const days = opts.lastDay - opts.firstDay + 1;
  const G = 7;
  const L = G + days - 1;
  const day = opts.oldSpelling ? 'Руз' : 'Рӯз';
  ws.mergeCells(2, L - 3, 2, L + 1);
  ws.getCell(2, L - 3).value = '"Тасдиқ мекунам"';
  ws.mergeCells(3, L - 3, 3, L + 1);
  ws.getCell(3, L - 3).value = opts.approverTitle;
  ws.mergeCells(4, L - 3, 4, L + 1);
  ws.getCell(4, L - 3).value = `${opts.approverName}________________`;
  ws.mergeCells(6, L - 3, 6, L + 1);
  ws.getCell(6, L - 3).value = `"_____"   ______________. ${opts.year}с`;
  ws.mergeCells(8, 2, 9, L);
  ws.getCell(8, 2).value = opts.monthWord
    ? `ҶАДВАЛИ НАВБАТДОРИИ МАЪМУРИ БЕХАТАРИИ ИТТИЛООТИ ҶСП "НАМУНА" - ${opts.monthWord} соли ${opts.year}.`
    : 'ҶАДВАЛИ НАВБАТДОРИИ МАЪМУРИ БЕХАТАРИИ ИТТИЛООТИ ҶСП "НАМУНА"';
  ws.mergeCells(10, 2, 11, 2);
  ws.getCell(10, 2).value = '№';
  ws.mergeCells(10, 3, 11, 4);
  ws.getCell(10, 3).value = 'Ном ва насаб';
  ws.mergeCells(10, 5, 11, 5);
  ws.getCell(10, 5).value = 'Вазифа';
  ws.mergeCells(10, 6, 11, 6);
  ws.getCell(10, 6).value = opts.oldSpelling ? 'Вакти шабонаруз' : 'Вақти шабонарӯз';
  ws.mergeCells(10, G, 10, L);
  ws.getCell(10, G).value = opts.oldSpelling ? 'РУЗҲОИ МОХ' : 'РӮЗҲОИ МОҲ';
  for (let i = 0; i < days; i += 1) ws.getCell(11, G + i).value = opts.firstDay + i;
  let r = 12;
  opts.people.forEach((p, k) => {
    ws.mergeCells(r, 2, r + 1, 2);
    ws.getCell(r, 2).value = k + 1;
    ws.mergeCells(r, 3, r + 1, 4);
    ws.getCell(r, 3).value = p.name;
    ws.mergeCells(r, 5, r + 1, 5);
    ws.getCell(r, 5).value = p.position;
    ws.getCell(r, 6).value = 'Шаб (22:00-10:00)';
    ws.getCell(r + 1, 6).value = `${day} (10:00-22:00)`;
    for (const d of p.nights) ws.getCell(r, G + d - opts.firstDay).value = `8сШаб\n4с${day}`;
    for (const d of p.days) ws.getCell(r + 1, G + d - opts.firstDay).value = `12с${day}`;
    // Отдых в настоящей форме — заливка; разбор её не читает, но в образце она есть.
    for (let d = opts.firstDay; d <= opts.lastDay; d += 1) {
      if (p.nights.includes(d) || p.days.includes(d)) continue;
      for (const row of [r, r + 1]) ws.getCell(row, G + d - opts.firstDay).fill = { type: 'pattern', pattern: 'solid', fgColor: { theme: 5, tint: 0.5999938962981048 } as unknown as ExcelJS.Color };
    }
    r += 2;
  });
  r += 1;
  ws.mergeCells(r, 3, r, 7);
  ws.getCell(r, 3).value = `ТАЙЁР КАРД:  ${opts.preparedBy} ______________`;
  ws.getCell(r + 2, 3).value = 'Бо ҷадвали навбатдорӣ шинос шудам:';
  return Buffer.from(await wb.xlsx.writeBuffer());
}
