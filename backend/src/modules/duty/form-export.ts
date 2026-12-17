// Выгрузка графика по утверждённой форме и для анализа (docs/specs/duty.md, п. 9). Только сборка книги из данных —
// без БД. Тексты формы — настройки раздела (duty.form), подписи смен — справочник «Смены SOC».
import ExcelJS from 'exceljs';
import type { DutyForm } from '../../lib/duty-settings.js';
import { fromLocal, nightMinutes, shiftInterval, type NightWindow } from '../../lib/duty-time.js';

export const FORM_FONT = 'Palatino Linotype';
/** Цвет отдыха: тема 5 (акцент 2) с осветлением 60 % — как в утверждённом файле; в теме Office это #F8CBAD. */
export const REST_FILL: ExcelJS.Fill = {
  type: 'pattern', pattern: 'solid',
  fgColor: { theme: 5, tint: 0.5999938962981048 } as unknown as Partial<ExcelJS.Color>,
};
export const WIDTHS = { A: 3.66, B: 5.11, C: 17.44, D: 7.44, E: 14, F: 16.55, day: 7.22 };
export const ROW_HEIGHTS = { night: 20.4, day: 15 };
/** Первый столбец дней — G. */
export const FIRST_DAY_COL = 7;

export interface FormShift { id: string; formName: string; formCaption: string; startsAt: number; endsAt: number }

export interface FormInput {
  form: DutyForm;
  year: number;
  /** 0–11. */
  month: number;
  dates: string[];
  approverTitle: string;
  approverName: string;
  preparedByName: string;
  members: { userId: string; formName: string; formPosition: string }[];
  /** Ночная смена — первая строка дежурного, дневная — вторая. */
  night: FormShift;
  day: FormShift;
  cells: { date: string; userId: string; shiftId: string }[];
  absences: { userId: string; dateFrom: string; dateTo: string }[];
}

const hm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const thin: Partial<ExcelJS.Border> = { style: 'thin' };
const box: Partial<ExcelJS.Borders> = { top: thin, left: thin, bottom: thin, right: thin };

function put(ws: ExcelJS.Worksheet, row: number, col: number, value: ExcelJS.CellValue, font: Partial<ExcelJS.Font> = {}, alignment?: Partial<ExcelJS.Alignment>) {
  const c = ws.getCell(row, col);
  c.value = value;
  c.font = { name: FORM_FONT, size: 11, ...font };
  if (alignment) c.alignment = alignment;
  return c;
}

/** Книга по утверждённой форме: один лист, A4 альбомная, по ширине в одну страницу. */
export function buildFormWorkbook(input: FormInput): ExcelJS.Workbook {
  const { form } = input;
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Портал ИБ';
  const ws = wb.addWorksheet('График', {
    pageSetup: {
      paperSize: 9, orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0,
      margins: { left: 0.25, right: 0.25, top: 0.5, bottom: 0.5, header: 0.3, footer: 0.3 },
    },
  });
  const n = input.dates.length;
  const G = FIRST_DAY_COL;
  const L = G + n - 1;
  ws.getColumn(1).width = WIDTHS.A;
  ws.getColumn(2).width = WIDTHS.B;
  ws.getColumn(3).width = WIDTHS.C;
  ws.getColumn(4).width = WIDTHS.D;
  ws.getColumn(5).width = WIDTHS.E;
  ws.getColumn(6).width = WIDTHS.F;
  for (let c = G; c <= L + 1; c += 1) ws.getColumn(c).width = WIDTHS.day;

  // Блок утверждения: строки 2–6, по 5 столбцов, заканчивается на столбце после последнего дня.
  const a0 = L + 1 - 4;
  const approve: [number, string, Partial<ExcelJS.Font>][] = [
    [2, form.approveCaption, { bold: true }],
    [3, input.approverTitle, {}],
    [4, `${input.approverName}________________`, {}],
    [5, '', {}],
    [6, `"_____"   ______________. ${input.year}с`, {}],
  ];
  for (const [row, text, font] of approve) {
    ws.mergeCells(row, a0, row, L + 1);
    put(ws, row, a0, text, font, { horizontal: 'center', vertical: 'middle', wrapText: true });
  }

  // Заголовок: строки 8–9, от B до последнего дня.
  ws.mergeCells(8, 2, 9, L);
  put(ws, 8, 2, `${form.title} - ${form.months[input.month] ?? ''} соли ${input.year}.`, { bold: true, size: 10 }, { horizontal: 'center', vertical: 'middle', wrapText: true });

  // Шапка: строки 10–11.
  const head: [number, number, string][] = [[2, 2, form.colNumber], [3, 4, form.colName], [5, 5, form.colPosition], [6, 6, form.colShift]];
  for (const [c1, c2, text] of head) {
    ws.mergeCells(10, c1, 11, c2);
    put(ws, 10, c1, text, { bold: true, size: 10 }, { horizontal: 'center', vertical: 'middle', wrapText: true });
  }
  ws.mergeCells(10, G, 10, L);
  put(ws, 10, G, form.colDays, { bold: true, size: 10 }, { horizontal: 'center', vertical: 'middle' });
  input.dates.forEach((d, i) => put(ws, 11, G + i, Number(d.slice(8, 10)), { bold: true, size: 10 }, { horizontal: 'center', vertical: 'middle' }));

  // Дежурные: по две строки, с 12-й.
  const byKey = new Map(input.cells.map((c) => [`${c.date}|${c.userId}`, c.shiftId]));
  const absent = (userId: string, date: string) => input.absences.some((a) => a.userId === userId && a.dateFrom <= date && date <= a.dateTo);
  const nightLabel = `${input.night.formName} (${hm(input.night.startsAt)}-${hm(input.night.endsAt)})`;
  const dayLabel = `${input.day.formName} (${hm(input.day.startsAt)}-${hm(input.day.endsAt)})`;
  let r = 12;
  input.members.forEach((m, k) => {
    ws.getRow(r).height = ROW_HEIGHTS.night;
    ws.getRow(r + 1).height = ROW_HEIGHTS.day;
    ws.mergeCells(r, 2, r + 1, 2);
    put(ws, r, 2, k + 1, {}, { horizontal: 'center', vertical: 'middle' });
    ws.mergeCells(r, 3, r + 1, 4);
    put(ws, r, 3, m.formName, { bold: true }, { horizontal: 'left', vertical: 'middle' });
    ws.mergeCells(r, 5, r + 1, 5);
    put(ws, r, 5, m.formPosition, { size: 9 }, { horizontal: 'center', vertical: 'middle', wrapText: true });
    put(ws, r, 6, nightLabel, { size: 10 }, { horizontal: 'center', vertical: 'middle' });
    put(ws, r + 1, 6, dayLabel, { size: 10 }, { horizontal: 'center', vertical: 'middle' });
    input.dates.forEach((date, i) => {
      const col = G + i;
      const shiftId = absent(m.userId, date) ? undefined : byKey.get(`${date}|${m.userId}`);
      const top = ws.getCell(r, col);
      const bottom = ws.getCell(r + 1, col);
      top.font = { name: FORM_FONT, size: 6, bold: true };
      bottom.font = { name: FORM_FONT, size: 6, bold: true };
      if (shiftId === input.night.id) {
        top.value = input.night.formCaption;
        top.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
        top.border = { ...box, diagonal: { up: false, down: true, style: 'thin' } };
      } else if (shiftId === input.day.id) {
        bottom.value = input.day.formCaption;
        bottom.alignment = { horizontal: 'center', vertical: 'middle' };
      } else {
        top.fill = REST_FILL;
        bottom.fill = REST_FILL;
      }
    });
    r += 2;
  });
  const lastRow = r - 1;
  for (let row = 10; row <= lastRow; row += 1) {
    for (let col = 2; col <= L; col += 1) {
      const c = ws.getCell(row, col);
      c.border = { ...box, ...(c.border?.diagonal ? { diagonal: c.border.diagonal } : {}) };
      if (!c.font?.name) c.font = { name: FORM_FONT, size: 11 };
    }
  }

  // Под таблицей: «ТАЙЁР КАРД», «шинос шудам» и линии подписи на каждого дежурного — через строку.
  let b = lastRow + 2;
  ws.mergeCells(b, 3, b, 7);
  put(ws, b, 3, `${form.preparedCaption}  ${input.preparedByName} ______________`, { bold: true }, { horizontal: 'left', vertical: 'middle' });
  b += 2;
  put(ws, b, 3, form.acquaintedCaption, { bold: true }, { horizontal: 'left', vertical: 'middle' });
  for (let k = 0; k < input.members.length; k += 1) {
    b += 2;
    put(ws, b, 3, '______________________');
    put(ws, b, 4, '______________________');
  }
  ws.pageSetup.printArea = `A1:${ws.getColumn(L + 1).letter}${b}`;
  return wb;
}

export const formFileName = (periodStart: string, versionNo: number) => `График_SOC_${periodStart.slice(0, 7)}_v${versionNo}.xlsx`;

// ---------------------------------------------------------------- для анализа

export interface AnalysisInput {
  label: string;
  versionNo: number;
  statusLabel: string;
  night: NightWindow;
  shifts: { id: string; name: string; startsAt: number; endsAt: number }[];
  names: Map<string, string>;
  cells: { date: string; userId: string; shiftId: string; source: 'auto' | 'manual' }[];
}

const WEEKDAYS = ['вс', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб'];
const ddmmyyyy = (iso: string) => iso.split('-').reverse().join('.');
const round1 = (x: number) => Math.round(x * 10) / 10;

export const ANALYSIS_HEADERS = ['Дата', 'День недели', 'Дежурный', 'Смена', 'Начало', 'Конец', 'Часов', 'Ночных часов', 'Ручная правка', 'График', 'Версия', 'Статус'];

/** Одна строка — одна смена; заголовок закреплён, автофильтр, без объединений. */
export function buildAnalysisWorkbook(input: AnalysisInput): ExcelJS.Workbook {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Портал ИБ';
  const ws = wb.addWorksheet('Смены', { views: [{ state: 'frozen', ySplit: 1 }] });
  ws.addRow(ANALYSIS_HEADERS).font = { bold: true };
  const shiftById = new Map(input.shifts.map((s) => [s.id, s]));
  // По фактическому началу смены: ночь на D (с 22:00 D−1) — раньше дня D.
  const startOf = (c: AnalysisInput['cells'][number]) => { const s = shiftById.get(c.shiftId); return s ? shiftInterval(c.date, s).start : 0; };
  const rows = [...input.cells].sort((a, b) => startOf(a) - startOf(b));
  for (const c of rows) {
    const s = shiftById.get(c.shiftId);
    if (!s) continue;
    const iv = shiftInterval(c.date, s);
    const start = fromLocal(iv.start);
    const end = fromLocal(iv.end);
    ws.addRow([
      ddmmyyyy(c.date), WEEKDAYS[new Date(`${c.date}T00:00:00Z`).getUTCDay()], input.names.get(c.userId) ?? '—', s.name,
      `${ddmmyyyy(start.date)} ${start.time}`, `${ddmmyyyy(end.date)} ${end.time}`,
      round1((iv.end - iv.start) / 60), round1(nightMinutes(iv, input.night) / 60), c.source === 'manual' ? 'да' : 'нет',
      input.label, input.versionNo, input.statusLabel,
    ]);
  }
  const widths = [12, 12, 32, 12, 18, 18, 8, 13, 14, 22, 8, 16];
  widths.forEach((w, i) => { ws.getColumn(i + 1).width = w; });
  ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: ANALYSIS_HEADERS.length } };
  return wb;
}

export const analysisFileName = (periodStart: string, versionNo: number) => `Смены_SOC_${periodStart.slice(0, 7)}_v${versionNo}.xlsx`;
