// Кто видит и ведёт отчёты (1.18.0, ADR-0059): одно правило для списка, чисел, карточки, файлов и журнала.
// Аудит и отчёты регулятору — только reports.manage и назначенные поимённо; остальным не видно, что отчёт есть (404).
import { Prisma } from '../../generated/prisma/client.js';
import type { Db } from '../../lib/db.js';

export const REPORT_TYPES = ['soc_shift', 'quarterly', 'audit', 'risk', 'regulator'] as const;
export type ReportType = (typeof REPORT_TYPES)[number];
export const REPORT_TYPE_LABELS: Record<ReportType, string> = {
  soc_shift: 'Отчёт смены SOC', quarterly: 'Квартальный отчёт', audit: 'Отчёт аудита', risk: 'Отчёт по рискам (ОУР)', regulator: 'Отчёт регулятору',
};
/** Доступ поимённый: права reports.view и reports.soc сами по себе не открывают. */
export const RESTRICTED_TYPES: readonly ReportType[] = ['audit', 'regulator'];
export const REPORT_PERMS = ['reports.view', 'reports.soc', 'reports.manage'] as const;
/** Права, с которыми сотрудника можно назначить: без них раздел «Отчёты» ему не открыт. */
export const VIEWER_PERMS = ['reports.view', 'reports.soc'] as const;

export interface ReportViewerIdentity { id: string; perms: ReadonlySet<string> }

const hasSection = (a: ReportViewerIdentity) => a.perms.has('ib.work') && REPORT_PERMS.some((p) => a.perms.has(p));

/** Ведёт тип: создаёт, правит, видит черновики. */
export function canManageType(a: ReportViewerIdentity, type: string): boolean {
  if (!a.perms.has('ib.work')) return false;
  return a.perms.has('reports.manage') || (type === 'soc_shift' && a.perms.has('reports.soc'));
}

/** Условие видимости (вместе с deletedAt: null). Черновик — только тем, кто ведёт тип. */
export function visibleReportsWhere(a: ReportViewerIdentity): Prisma.ReportWhereInput {
  if (!hasSection(a)) return { id: { in: [] } };
  if (a.perms.has('reports.manage')) return { deletedAt: null };
  const or: Prisma.ReportWhereInput[] = [
    { type: { in: [...RESTRICTED_TYPES] }, status: { not: 'draft' }, series: { viewers: { some: { userId: a.id, revokedAt: null } } } },
  ];
  if (a.perms.has('reports.soc')) or.push({ type: 'soc_shift' });
  if (a.perms.has('reports.view')) or.push({ type: { in: ['soc_shift', 'quarterly', 'risk'] }, status: { not: 'draft' } });
  return { deletedAt: null, OR: or };
}

/** То же условие в SQL — для журнала; r — строка reports. */
function visibleSql(a: ReportViewerIdentity): Prisma.Sql {
  if (!hasSection(a)) return Prisma.sql`FALSE`;
  const or = [Prisma.sql`(r.type IN ('audit', 'regulator') AND r.status <> 'draft' AND EXISTS (
    SELECT 1 FROM report_viewers w WHERE w.series_id = r.series_id AND w.user_id = ${a.id}::uuid AND w.revoked_at IS NULL))`];
  if (a.perms.has('reports.soc')) or.push(Prisma.sql`r.type = 'soc_shift'`);
  if (a.perms.has('reports.view')) or.push(Prisma.sql`(r.type IN ('soc_shift', 'quarterly', 'risk') AND r.status <> 'draft')`);
  return Prisma.sql`r.deleted_at IS NULL AND (${Prisma.join(or, ' OR ')})`;
}

/**
 * Записи журнала (audit_log a), которые можно показать: об отчёте и о его файлах — только тем, кому открыт отчёт.
 * null — ограничения нет (reports.manage).
 */
export function auditReportsSql(a: ReportViewerIdentity): Prisma.Sql | null {
  if (a.perms.has('ib.work') && a.perms.has('reports.manage')) return null;
  const v = visibleSql(a);
  return Prisma.sql`(a.entity IS NULL OR a.entity NOT IN ('report', 'file')
    OR (a.entity = 'report' AND a.entity_id IN (SELECT r.id::text FROM reports r WHERE ${v}))
    OR (a.entity = 'file' AND (a.entity_id NOT IN (SELECT rf.file_id::text FROM report_files rf)
      OR a.entity_id IN (SELECT rf.file_id::text FROM report_files rf JOIN reports r ON r.id = rf.report_id WHERE ${v}))))`;
}

export async function reportVisible(db: Db, a: ReportViewerIdentity, reportId: string): Promise<boolean> {
  return (await db.report.count({ where: { AND: [{ id: reportId }, visibleReportsWhere(a)] } })) > 0;
}

/** «Отчёт аудита № 7» — без названия: так отчёт называют журнал и метаданные файла. */
export const reportLabel = (type: string, seriesNumber: number, versionNo = 1) =>
  `${REPORT_TYPE_LABELS[type as ReportType] ?? 'Отчёт'} № ${seriesNumber}${versionNo > 1 ? `, версия ${versionNo}` : ''}`;
