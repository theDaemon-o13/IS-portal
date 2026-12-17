// Разбор утверждённой формы графика (.xlsx, docs/specs/duty.md, п. 8). Только чтение книги, без БД.
// Всё ищется по текстам, без привязки к номерам строк: лист — первый, где есть столбец «Вақти шабонарӯз» и над днями
// номера 1…31 подряд; дежурный — две строки: «Шаб…» (ночь) и «Рӯз…» (день); любая непустая ячейка в столбце дня —
// смена. Заливка не читается. Старое («Руз», «РУЗҲОИ МОХ») и исправленное написание равны (normTj).
import ExcelJS from 'exceljs';

/** Сравнение таджикского текста: без регистра, кавычек и лишних пробелов; ӯ=у, ҳ=х, ӣ=и, қ=к, ҷ=ч, ғ=г, ё=е. */
export function normTj(s: string): string {
  return s.toLowerCase()
    .replace(/[ӯ]/g, 'у').replace(/[ҳ]/g, 'х').replace(/[ӣ]/g, 'и').replace(/[қ]/g, 'к')
    .replace(/[ҷ]/g, 'ч').replace(/[ғ]/g, 'г').replace(/ё/g, 'е')
    .replace(/["«»“”„']/g, '').replace(/\s+/g, ' ').trim();
}

/** Основы названий месяцев: таджикское (старое и новое) и русское написание начинаются одинаково. */
const MONTH_STEMS = ['январ', 'феврал', 'март', 'апрел', 'май', 'июн', 'июл', 'август', 'сентябр', 'октябр', 'ноябр', 'декабр'];
const MONTH_EXTRA: Record<string, number> = { мая: 4, мои: 4 };

export function monthIndex(word: string, custom: readonly string[] = []): number | null {
  const w = normTj(word).replace(/[^a-zа-я]/g, '');
  if (!w) return null;
  const byCustom = custom.findIndex((m) => normTj(m) === w);
  if (byCustom >= 0) return byCustom;
  const byStem = MONTH_STEMS.findIndex((s) => w.startsWith(s) || (s.length > 4 && s.startsWith(w) && w.length >= 4));
  if (byStem >= 0) return byStem;
  return MONTH_EXTRA[w] ?? null;
}

export function cellText(v: ExcelJS.CellValue): string {
  if (v === null || v === undefined) return '';
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (typeof v === 'object') {
    if ('richText' in v && Array.isArray(v.richText)) return v.richText.map((r) => r.text).join('');
    if ('text' in v && typeof v.text === 'string') return v.text;
    if ('result' in v) return cellText(v.result as ExcelJS.CellValue);
    if ('error' in v) return '';
  }
  return '';
}

/** Значение ячейки; у объединённой — значение главной ячейки. */
function textAt(ws: ExcelJS.Worksheet, row: number, col: number): string {
  const c = ws.getCell(row, col);
  return cellText(c.isMerged ? c.master.value : c.value).trim();
}
/** Только собственное значение: у подчинённой ячейки объединения — пусто (ячейки дней не наследуют соседей). */
function ownTextAt(ws: ExcelJS.Worksheet, row: number, col: number): string {
  const c = ws.getCell(row, col);
  if (c.isMerged && c.master.address !== c.address) return '';
  return cellText(c.value).trim();
}

export interface ParsedRow {
  /** Номер строки «Шаб» в файле (1-based) — для сообщений. */
  line: number;
  formName: string;
  formPosition: string;
  /** Дни месяца, у которых ночь (в строке «Шаб») и день (в строке «Рӯз»). */
  nights: number[];
  days: number[];
}

export interface ParsedForm {
  sheet: string;
  /** Месяц 0–11 и год из заголовка; null — не найдены, спросить в предпросмотре. */
  month: number | null;
  year: number | null;
  /** Номера дней в шапке по порядку (21…31 или 1…31). */
  dayNumbers: number[];
  rows: ParsedRow[];
  approverTitle: string;
  approverName: string;
  preparedByName: string;
  warnings: string[];
}

export class FormParseError extends Error {}

const stripLine = (s: string) => s.replace(/_+/g, ' ').replace(/\s+/g, ' ').trim();

interface Layout { headerRow: number; daysRow: number; colTime: number; colName: number; colPos: number; dayCols: { col: number; day: number }[] }

function findLayout(ws: ExcelJS.Worksheet, timeTitle: string): Layout | null {
  const want = normTj(timeTitle);
  const last = Math.min(ws.rowCount, 200);
  for (let r = 1; r <= last; r += 1) {
    const cols = Math.min(ws.columnCount || 60, 80);
    let colTime = 0;
    for (let c = 1; c <= cols; c += 1) {
      const t = normTj(textAt(ws, r, c));
      if (t && (t === want || t === 'вакти шабонаруз')) { colTime = c; break; }
    }
    if (!colTime) continue;
    for (const dr of [r, r + 1, r + 2]) {
      const dayCols: { col: number; day: number }[] = [];
      for (let c = colTime + 1; c <= cols; c += 1) {
        const t = ownTextAt(ws, dr, c);
        if (!/^\d{1,2}$/.test(t)) { if (dayCols.length) break; continue; }
        const d = Number(t);
        const prev = dayCols[dayCols.length - 1];
        if (prev && d !== prev.day + 1) break;
        dayCols.push({ col: c, day: d });
      }
      if (dayCols.length && dayCols.every((x) => x.day >= 1 && x.day <= 31)) {
        let colName = 0;
        let colPos = 0;
        for (let c = 1; c < colTime; c += 1) {
          const t = normTj(textAt(ws, r, c));
          if (!colName && t.startsWith('ном')) colName = c;
          if (!colPos && t.startsWith('вазифа')) colPos = c;
        }
        return { headerRow: r, daysRow: dr, colTime, colName: colName || Math.max(1, colTime - 3), colPos: colPos || Math.max(1, colTime - 1), dayCols };
      }
    }
  }
  return null;
}

function findTitle(ws: ExcelJS.Worksheet, before: number, months: readonly string[]): { month: number | null; year: number | null } {
  for (let r = 1; r < before; r += 1) {
    for (let c = 1; c <= Math.min(ws.columnCount || 40, 80); c += 1) {
      const t = textAt(ws, r, c);
      const m = /([^\s\-–—.,]+)\s+соли\s+(\d{4})/i.exec(t);
      if (m) return { month: monthIndex(m[1] ?? '', months), year: Number(m[2]) };
    }
  }
  return { month: null, year: null };
}

function findSignatures(ws: ExcelJS.Worksheet, headerRow: number, form: { approveCaption: string; preparedCaption: string }) {
  const out = { approverTitle: '', approverName: '', preparedByName: '' };
  const approve = normTj(form.approveCaption);
  const prepared = normTj(form.preparedCaption).replace(/:$/, '');
  const cols = Math.min(ws.columnCount || 40, 80);
  for (let r = 1; r < headerRow; r += 1) {
    for (let c = 1; c <= cols; c += 1) {
      const t = normTj(textAt(ws, r, c));
      if (t && (t === approve || t === 'тасдик мекунам')) {
        const next: string[] = [];
        for (let k = r + 1; k < headerRow && next.length < 2; k += 1) {
          const v = textAt(ws, k, c);
          if (v && !/^["«»\s_]*$/.test(v)) next.push(v);
        }
        out.approverTitle = next[0] ?? '';
        out.approverName = stripLine(next[1] ?? '');
        if (/^\d|соли|^с$/.test(out.approverName)) out.approverName = '';
        r = headerRow;
        break;
      }
    }
  }
  for (let r = headerRow; r <= Math.min(ws.rowCount, headerRow + 200); r += 1) {
    for (let c = 1; c <= cols; c += 1) {
      const raw = textAt(ws, r, c);
      const t = normTj(raw);
      if (t.startsWith(prepared) || t.startsWith('тайер кард')) {
        out.preparedByName = stripLine(raw.replace(/^[^:]*:/, ''));
        return out;
      }
    }
  }
  return out;
}

/** Разобрать книгу. form — тексты раздела (подпись столбца времени, «Тасдиқ мекунам», «ТАЙЁР КАРД:», месяцы). */
export async function parseDutyForm(
  buffer: Buffer,
  form: { colShift: string; approveCaption: string; preparedCaption: string; months: readonly string[] },
): Promise<ParsedForm> {
  const wb = new ExcelJS.Workbook();
  try {
    await wb.xlsx.load(buffer as unknown as ArrayBuffer);
  } catch {
    throw new FormParseError('Файл не читается как .xlsx');
  }
  for (const ws of wb.worksheets) {
    const layout = findLayout(ws, form.colShift);
    if (!layout) continue;
    const warnings: string[] = [];
    const rows: ParsedRow[] = [];
    let current: ParsedRow | null = null;
    let blank = 0;
    for (let r = layout.daysRow + 1; r <= ws.rowCount && blank < 6; r += 1) {
      const kind = normTj(ownTextAt(ws, r, layout.colTime) || textAt(ws, r, layout.colTime));
      const marks = layout.dayCols.filter((d) => ownTextAt(ws, r, d.col) !== '').map((d) => d.day);
      if (kind.startsWith('шаб')) {
        blank = 0;
        current = { line: r, formName: textAt(ws, r, layout.colName), formPosition: textAt(ws, r, layout.colPos), nights: marks, days: [] };
        if (!current.formName) warnings.push(`Строка ${r}: нет ФИО — строка пропущена`);
        else rows.push(current);
        continue;
      }
      if (kind.startsWith('руз')) {
        blank = 0;
        const name = textAt(ws, r, layout.colName);
        if (current && (!name || name === current.formName)) {
          current.days = marks;
        } else if (name) {
          current = { line: r, formName: name, formPosition: textAt(ws, r, layout.colPos), nights: [], days: marks };
          rows.push(current);
          warnings.push(`Строка ${r}: «${name}» без строки ночи`);
        }
        current = null;
        continue;
      }
      if (normTj(textAt(ws, r, layout.colName)).startsWith('тайер кард') || kind.startsWith('тайер кард')) break;
      blank += 1;
    }
    if (!rows.length) throw new FormParseError('В форме нет строк дежурных («Шаб» / «Рӯз»)');
    const title = findTitle(ws, layout.headerRow, form.months);
    const sig = findSignatures(ws, layout.headerRow, form);
    return { sheet: ws.name, month: title.month, year: title.year, dayNumbers: layout.dayCols.map((d) => d.day), rows, ...sig, warnings };
  }
  throw new FormParseError('Не найден лист графика: нужен столбец «Вақти шабонарӯз» и номера дней в шапке');
}
