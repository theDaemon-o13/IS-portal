// Чистая логика «Отчётов» (1.18.0): права на раздел, фильтры в адресе, кварталы, отказ писем файлом.
import type { Report, ReportQuery, ReportRow, ReportType } from '../../api/reports';
import { precheck } from '../../api/files';

export const REPORT_TYPES: { key: ReportType; label: string }[] = [
  { key: 'soc_shift', label: 'Смены SOC' },
  { key: 'quarterly', label: 'Квартальные' },
  { key: 'audit', label: 'Аудит' },
  { key: 'risk', label: 'По рискам' },
  { key: 'regulator', label: 'Регулятору' },
];
export const STATUS_TONE: Record<ReportRow['status'], string> = { draft: 'high', final: 'low', superseded: '' };

/** Хранимые отчёты: ib.work и один из кодов reports.*; «По задачам» — tasks.report. */
export const canSeeReports = (perms: readonly string[]) => perms.includes('ib.work') && ['reports.view', 'reports.soc', 'reports.manage'].some((p) => perms.includes(p));
export const canSeeTaskStats = (perms: readonly string[]) => perms.includes('ib.work') && perms.includes('tasks.report');

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f-]{27}$/i;
export function parseQuery(p: URLSearchParams): ReportQuery {
  const day = (k: string) => (DAY.test(p.get(k) ?? '') ? (p.get(k) as string) : undefined);
  const status = p.get('status');
  return {
    type: REPORT_TYPES.find((t) => t.key === p.get('type'))?.key,
    status: status === 'draft' || status === 'final' ? status : undefined,
    from: day('from'), to: day('to'),
    authorId: UUID.test(p.get('author') ?? '') ? (p.get('author') as string) : undefined,
    q: p.get('q')?.slice(0, 200) || undefined,
    archived: p.get('archived') === '1',
  };
}
export const hasFilters = (q: ReportQuery) => !!(q.type || q.status || q.from || q.to || q.authorId || q.q || q.archived);

const p2 = (n: number) => String(n).padStart(2, '0');
/** Границы квартала: сервер принимает для квартального отчёта только их. */
export function quarterRange(year: number, quarter: number): { periodStart: string; periodEnd: string } {
  const last = quarter * 3;
  return { periodStart: `${year}-${p2(last - 2)}-01`, periodEnd: `${year}-${p2(last)}-${new Date(Date.UTC(year, last, 0)).getUTCDate()}` };
}
/** Последний законченный квартал на дату. */
export function lastQuarter(today: string): { year: number; quarter: number } {
  const q = Math.floor((Number(today.slice(5, 7)) - 1) / 3);
  return q === 0 ? { year: Number(today.slice(0, 4)) - 1, quarter: 4 } : { year: Number(today.slice(0, 4)), quarter: q };
}
export const quarterOf = (periodStart: string) => ({ year: Number(periodStart.slice(0, 4)), quarter: Math.floor((Number(periodStart.slice(5, 7)) - 1) / 3) + 1 });

const ru = (iso: string) => iso.split('-').reverse().join('.');
export function periodText(r: Pick<ReportRow, 'type' | 'periodStart' | 'periodEnd' | 'shiftName'>): string {
  if (r.type === 'soc_shift') return `${ru(r.periodStart)}${r.shiftName ? `, ${r.shiftName}` : ''}`;
  if (r.type === 'quarterly') { const q = quarterOf(r.periodStart); return `${q.quarter} квартал ${q.year}`; }
  return r.periodStart === r.periodEnd ? ru(r.periodStart) : `${ru(r.periodStart)} — ${ru(r.periodEnd)}`;
}

/** Название по умолчанию; пока его не правили, оно следует за периодом. */
export function defaultTitle(r: Pick<ReportRow, 'type' | 'periodStart' | 'periodEnd' | 'shiftName'>): string {
  if (!r.periodStart || !r.periodEnd) return '';
  if (r.type === 'soc_shift') return `Отчёт смены SOC за ${periodText(r)}`;
  if (r.type === 'quarterly') return `Квартальный отчёт за ${periodText(r)}`;
  return '';
}

/** Письма в форме больше нет: блок в карточке — только у отчётов, где письмо уже заполнено. */
export const hasLetter = (l: Report['letter']) => [l.subject, l.to, l.number, l.on, l.body].some((v) => !!v?.trim());

/** Письмо файлом не принимается: вложения внутри него проверка типа не видит (ADR-0059). */
export const reportPrecheck = (f: { name: string; size: number }) => (/\.(eml|msg)$/i.test(f.name) ? 'Письма (.eml, .msg) не принимаются. Сохраните письмо в PDF и приложите его' : precheck(f));
