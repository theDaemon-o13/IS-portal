// Обзорные виджеты дашборда (1.18.1): уязвимости за 12 недель, задачи по статусам, загрузка сотрудников, ключевые риски.
// Числа — тем же кодом, что разделы, куда ведут ссылки: vulnMetrics, фильтры «Задач», countRecords.
import { Prisma } from '../../generated/prisma/client.js';
import type { Db } from '../../lib/db.js';
import { formatDateRu, type Values } from '../../lib/register-values.js';
import { daysBetween } from '../../lib/today.js';
import type { Tone } from '../../lib/tones.js';
import type { RegisterDef } from '../registers/definition.js';
import { baseSql, countRecords, filterSql, registerLink, type RecordFilter } from '../registers/filter.js';
import { recordPath } from '../registers/paths.js';
import { RISK_FIELDS, riskField, type RiskFieldKey } from '../risks/definition.js';
import { overdueTaskWhere } from '../tasks/service.js';
import { vulnMetrics } from '../vulns/metrics.service.js';

export const VULNS_TREND_WIDGET = 'vulns.trend';
export const TASKS_STATUS_WIDGET = 'tasks.status';
export const TASKS_WORKLOAD_WIDGET = 'tasks.workload';
export const RISKS_KEY_WIDGET = 'risks.key';
/** Записей в «Ключевых рисках» и человек в «Загрузке». */
export const KEY_RISKS = 6;
export const WORKLOAD_PEOPLE = 10;

const OPEN_TASKS: Prisma.TaskWhereInput = { deletedAt: null, archivedAt: null, completedAt: null };

interface Row { label: string; count: number; link: string | null; tone: Tone | null }
interface Stat { label: string; value: number | null; tone: Tone | null; link: string | null }

/** Открытые на конец недели — строками; просроченные — в stats той же длины и порядка (подпись — неделя). */
export async function vulnsTrend(db: Db, today: string): Promise<{ rows: Row[]; stats: Stat[]; total: number | null }> {
  const { series } = await vulnMetrics(db, today);
  return {
    rows: series.map((s) => ({ label: s.date, count: s.open, link: null, tone: null })),
    stats: series.map((s) => ({ label: s.date, value: s.overdue, tone: 'crit' as const, link: null })),
    total: series.at(-1)?.open ?? null,
  };
}

/** Незавершённые задачи по колонкам доски, в порядке колонок. */
export async function tasksByStatus(db: Db): Promise<Row[]> {
  const groups = await db.task.groupBy({ by: ['statusId'], where: OPEN_TASKS, _count: { _all: true } });
  const count = new Map(groups.map((g) => [g.statusId, g._count._all]));
  const items = await db.catalogItem.findMany({
    where: { catalogCode: 'task_statuses', deletedAt: null, OR: [{ archivedAt: null }, { id: { in: [...count.keys()] } }] },
    select: { id: true, value: true, color: true, systemKey: true }, orderBy: [{ sortOrder: 'asc' }, { value: 'asc' }],
  });
  return items.filter((s) => s.systemKey !== 'done')
    .map((s) => ({ label: s.value, count: count.get(s.id) ?? 0, link: `/tasks?scope=all&status=${s.id}`, tone: (s.color as Tone | null) ?? null }));
}

/** Незавершённые задачи по исполнителям: от самого загруженного, «Не назначен» — последним; просроченные — в подписи. */
export async function tasksWorkload(db: Db, today: string): Promise<{ rows: Row[]; total: number; people: number }> {
  const [all, late] = await Promise.all([
    db.task.groupBy({ by: ['assigneeId'], where: OPEN_TASKS, _count: { _all: true } }),
    db.task.groupBy({ by: ['assigneeId'], where: overdueTaskWhere(today), _count: { _all: true } }),
  ]);
  const ids = all.map((g) => g.assigneeId).filter((x): x is string => !!x);
  const users = await db.user.findMany({ where: { id: { in: ids } }, select: { id: true, fullName: true } });
  const names = new Map(users.map((u) => [u.id, u.fullName]));
  const overdue = new Map(late.map((g) => [g.assigneeId, g._count._all]));
  const row = (g: (typeof all)[number]): Row => {
    const n = overdue.get(g.assigneeId) ?? 0;
    const name = g.assigneeId ? names.get(g.assigneeId) ?? 'Сотрудник' : 'Не назначен';
    return { label: n ? `${name} · просрочено ${n}` : name, count: g._count._all, link: `/tasks?scope=all&who=${g.assigneeId ?? 'none'}`, tone: n ? 'crit' : null };
  };
  const people = all.filter((g) => g.assigneeId).map(row).sort((a, b) => b.count - a.count || a.label.localeCompare(b.label, 'ru'));
  const none = all.filter((g) => !g.assigneeId).map(row);
  return { rows: [...people.slice(0, WORKLOAD_PEOPLE), ...none], total: all.reduce((s, g) => s + g._count._all, 0), people: people.length };
}

/** Открытые риски верхнего уровня (первое значение «Уровень (оценка ИБ)»): сначала с ближайшим пересмотром. */
export async function keyRisks(db: Db, reg: RegisterDef, today: string) {
  // Уровень, актив и заголовок — не системные поля (без system_key): ищем по названию из определения реестра.
  const field = (key: RiskFieldKey) => riskField(reg, key)
    ?? reg.fields.find((f) => !f.archived && f.label === RISK_FIELDS.find((x) => x.key === key)?.label) ?? null;
  const level = field('level');
  const top = level?.options.find((o) => !o.archived);
  if (!level || !top) return { total: null, link: registerLink(reg), items: [] };
  const filter: RecordFilter = { state: 'open', field: { fieldId: level.id, values: [top.id] } };
  const [title, due, asset] = [reg.fields.find((f) => f.isTitle), field('reviewDue'), field('asset')];
  const order = due ? Prisma.sql`r."values" ->> ${due.id} ASC NULLS LAST, r.number DESC` : Prisma.sql`r.number DESC`;
  const rows = await db.$queryRaw<{ id: string; number: number; values: Values }[]>`
    SELECT r.id::text, r.number, r."values" FROM register_records r WHERE ${baseSql(reg.id)} ${filterSql(reg, filter)}
    ORDER BY ${order} LIMIT ${KEY_RISKS}`;
  const assets = asset ? rows.map((r) => r.values[asset.id]).filter((x): x is string => typeof x === 'string') : [];
  const names = new Map((assets.length ? await db.catalogItem.findMany({ where: { id: { in: assets } }, select: { id: true, value: true } }) : []).map((i) => [i.id, i.value]));
  return {
    total: await countRecords(db, reg, filter), link: registerLink(reg, filter),
    items: rows.map((r) => {
      const d = due ? r.values[due.id] : undefined;
      const date = typeof d === 'string' ? d : null;
      return {
        id: r.id, title: String((title && r.values[title.id]) ?? `Риск #${r.number}`),
        sub: [`#${r.number}`, asset && names.get(String(r.values[asset.id])), date && `пересмотр до ${formatDateRu(date)}`].filter(Boolean).join(' · '),
        date, days: date ? daysBetween(today, date) : null, link: recordPath(reg, r.id),
      };
    }),
  };
}
