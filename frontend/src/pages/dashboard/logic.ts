// Дашборд и мониторинг: чистые функции без React (тесты — logic.test.ts).

/** «Обновлено в 14:05» из ISO-времени расчёта на сервере. */
export function timeOf(iso: string | null | undefined, withSeconds = false): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}${withSeconds ? `:${p(d.getSeconds())}` : ''}`;
}

/** ГГГГ-ММ-ДД → ДД.ММ.ГГГГ. */
export function dateRu(iso: string | null | undefined): string {
  if (!iso) return '—';
  const [y, m, d] = iso.split('-');
  return `${d}.${m}.${y}`;
}

/** Число на плитке: целое — как есть, дробное — с запятой, нет данных — «—». */
export function num(v: number | null | undefined): string {
  if (v === null || v === undefined) return '—';
  return Number.isInteger(v) ? String(v) : v.toFixed(1).replace('.', ',');
}

/** Плашка дней до срока на мониторинге (как daysBox в прототипе). */
export function daysBox(days: number | null): { value: string; caption: string; tone: '' | 'over' | 'soon' } {
  if (days === null) return { value: '—', caption: 'без срока', tone: '' };
  if (days < 0) return { value: `−${-days}`, caption: 'дн. просрочки', tone: 'over' };
  return { value: String(days), caption: days === 0 ? 'срок сегодня' : 'дн. осталось', tone: days <= 7 ? 'soon' : '' };
}

/** «просрочено 3 дн.» / «сегодня» / «через 5 дн.» — ближайшие даты сроков. */
export function daysText(days: number): string {
  if (days < 0) return `просрочено ${-days} дн.`;
  if (days === 0) return 'сегодня';
  return `через ${days} дн.`;
}

/** Ширина полосы — доля от максимума строк, в процентах. */
export function barWidth(count: number, rows: readonly { count: number }[]): number {
  const max = Math.max(1, ...rows.map((r) => r.count));
  return (count / max) * 100;
}

/**
 * Сколько строк помещается на страницу мониторинга по высоте экрана (как в прототипе):
 * шрифт растёт с размером экрана, на строку — около трёх строк текста.
 */
export function rowsPerPage(height: number, width: number): number {
  const fs = Math.min(22, Math.max(12, height * 0.0125 + width * 0.0035));
  return Math.max(4, Math.floor((height * 0.66 - fs * 5) / (fs * 2.95)));
}

/** Страница списка по номеру шага листания: шаг идёт по кругу. */
export function pageOf<T>(items: readonly T[], perPage: number, step: number): { items: T[]; page: number; pages: number } {
  const pages = Math.max(1, Math.ceil(items.length / perPage));
  const page = ((step % pages) + pages) % pages;
  return { items: items.slice(page * perPage, page * perPage + perPage), page, pages };
}

export const MONITOR_FLIP_MS = 12_000;
export const MONITOR_REFRESH_MS = 60_000;
export const MONITOR_IDLE_MS = 3_500;

// ---------------------------------------------------------------- раскладка (релиз 1.1.0, задача 5)

export type LayoutGroup = 'kpi' | 'tile' | 'widget';
export type LayoutSize = 's' | 'm' | 'l';
export interface LayoutEntry {
  key: string;
  hidden: boolean;
  size: LayoutSize;
}

export const groupOf = (key: string): LayoutGroup => (key.startsWith('kpi:') ? 'kpi' : key.startsWith('tile:') ? 'tile' : 'widget');

/**
 * Дашборд без пустых мест (1.16.0): сколько колонок у сетки группы при ширине контейнера и сколько занимает элемент.
 * Показатели — 4 / 2 / 1 в ряд; плитки — по 240 px; виджеты — сетка 12: треть, половина, вся ширина
 * (на средней ширине треть становится половиной, на узкой всё — во всю ширину).
 */
export function gridOf(group: LayoutGroup, width: number): number {
  if (group === 'kpi') return width >= 900 ? 4 : width >= 440 ? 2 : 1;
  if (group === 'tile') return Math.max(1, Math.floor((width + 12) / (240 + 12)));
  return 12;
}

export function unitsOf(group: LayoutGroup, size: LayoutSize, width: number, cols: number): number {
  if (group === 'kpi') return 1;
  if (group === 'tile') return size === 'l' ? cols : size === 'm' ? Math.min(2, cols) : 1;
  if (width < 600 || size === 'l') return 12;
  return size === 'm' || width < 900 ? 6 : 4;
}

/**
 * Разложить элементы по рядам в порядке раскладки и растянуть каждый ряд на всю ширину: остаток ряда делится
 * между его элементами поровну, лишняя единица — последним. Так в конце ряда не остаётся пустой ячейки.
 */
export function fillSpans(widths: readonly number[], cols: number): number[] {
  const out: number[] = [];
  let row: number[] = [];
  let used = 0;
  const flush = () => {
    if (!row.length) return;
    const left = cols - used;
    const add = Math.floor(left / row.length);
    const rem = left - add * row.length;
    row.forEach((w, i) => out.push(w + add + (i >= row.length - rem ? 1 : 0)));
    row = [];
    used = 0;
  };
  for (const raw of widths) {
    const w = Math.min(Math.max(1, Math.round(raw)), cols);
    if (used + w > cols) flush();
    row.push(w);
    used += w;
  }
  flush();
  return out;
}

/** Перенести элемент from на место to (перетаскивание мышью). */
export function moveEntry<T extends { key: string }>(items: readonly T[], fromKey: string, toKey: string): T[] {
  const from = items.findIndex((i) => i.key === fromKey);
  const to = items.findIndex((i) => i.key === toKey);
  if (from < 0 || to < 0 || from === to) return [...items];
  const next = [...items];
  const [moved] = next.splice(from, 1);
  if (moved) next.splice(to, 0, moved);
  return next;
}

export function patchEntry<T extends { key: string }>(items: readonly T[], key: string, patch: Partial<T>): T[] {
  return items.map((i) => (i.key === key ? { ...i, ...patch } : i));
}
