// Доска задач: все числа считает сервер (1.15.1). Чипы категорий, правила автоматизаций, заголовки колонок,
// карточки цепочек и «Загрузка сотрудников» — по одному условию boardWhere; frontend ничего не досчитывает
// по загруженной порции. Колонка отдаёт первую порцию карточек и курсор, заголовок — полное число.
// Инвариант: число на выбранном чипе = сумма заголовков колонок при тех же остальных фильтрах.
import type { Prisma } from '../../generated/prisma/client.js';
import type { Db } from '../../lib/db.js';
import { todayIso } from '../../lib/today.js';
import { overdueTaskWhere, taskInclude, toTaskDto } from './service.js';

/** Карточек в первой порции колонки и в каждой следующей. */
export const COLUMN_PAGE = 50;
export const COLUMN_PAGE_MAX = 200;
export const SEARCH_MAX = 100;

export interface BoardFilter {
  archived: boolean;
  categoryId?: string;
  automationId?: string;
  overdue?: boolean;
  chainId?: string;
  /** Поиск: номер («123», «#123»), название задачи или цепочки; без регистра, «ё» = «е». */
  q?: string;
  /** «Группировать по цепочкам»: системные цепочки — карточками, без задач цепочек без активных (1.14.0). */
  group: boolean;
}

/** Системные цепочки свёрнуты в карточки только на обычной доске: с фильтром по правилу или цепочке — задачи по одной. */
export function systemGrouped(f: BoardFilter): boolean {
  return f.group && !f.automationId && !f.chainId;
}

const variants = (s: string): string[] => [...new Set([s, s.replace(/ё/g, 'е'), s.replace(/е/g, 'ё')])];

/** Условие поиска: номер целиком, подстрока названия задачи или цепочки. */
export function searchWhere(q: string): Prisma.TaskWhereInput | null {
  const s = q.trim().toLocaleLowerCase('ru').slice(0, SEARCH_MAX);
  if (!s) return null;
  const or: Prisma.TaskWhereInput[] = [];
  const num = /^#?(\d{1,9})$/.exec(s);
  if (num) or.push({ number: Number(num[1]) });
  for (const v of variants(s)) {
    or.push({ title: { contains: v, mode: 'insensitive' } });
    or.push({ chain: { is: { title: { contains: v, mode: 'insensitive' }, deletedAt: null } } });
  }
  return { OR: or };
}

/**
 * Системные цепочки на момент запроса (их единицы): все и без активных задач (1.14.0: на сгруппированной доске не видны).
 * Считаются один раз на запрос и подставляются списком — подзапрос на каждую строку на тысячах задач медленный.
 */
export interface BoardContext { system: string[]; idle: string[] }

export async function boardContext(db: Db): Promise<BoardContext> {
  const [system, active] = await Promise.all([
    db.taskChain.findMany({ where: { kind: 'system', deletedAt: null }, select: { id: true } }),
    db.task.groupBy({ by: ['chainId'], where: { deletedAt: null, archivedAt: null, completedAt: null, chain: { is: { kind: 'system' } } } }),
  ]);
  const busy = new Set(active.map((a) => a.chainId));
  const ids = system.map((c) => c.id);
  return { system: ids, idle: ids.filter((id) => !busy.has(id)) };
}

/**
 * Одно условие доски. skip — какой фильтр не применять: чипы категорий считаются без фильтра по категории,
 * список правил — без фильтра по правилу, остальные фильтры — те же.
 */
export function boardWhere(f: BoardFilter, today: string, ctx: BoardContext, skip: { category?: boolean; automation?: boolean } = {}): Prisma.TaskWhereInput {
  const and: Prisma.TaskWhereInput[] = [{ deletedAt: null, archivedAt: f.archived ? { not: null } : null }];
  if (f.categoryId && !skip.category) and.push({ categoryId: f.categoryId });
  if (f.automationId && !skip.automation) and.push({ automationId: f.automationId });
  if (f.overdue && !f.archived) and.push(overdueTaskWhere(today));
  if (f.chainId) and.push({ chainId: f.chainId });
  const s = f.q ? searchWhere(f.q) : null;
  if (s) and.push(s);
  // NOT IN с NULL в chain_id: задачи без цепочки должны остаться — отдельное условие.
  if (systemGrouped(f) && !f.archived && ctx.idle.length) and.push({ OR: [{ chainId: null }, { chainId: { notIn: ctx.idle } }] });
  return { AND: and };
}

const ORDER: Prisma.TaskOrderByWithRelationInput[] = [{ dueDate: { sort: 'asc', nulls: 'last' } }, { number: 'asc' }];
const ARCHIVE_ORDER: Prisma.TaskOrderByWithRelationInput[] = [{ archivedAt: 'desc' }, { number: 'desc' }];
const offsetOf = (cursor?: string) => (cursor && /^\d+$/.test(cursor) ? Number(cursor) : 0);

/** Карточки колонки вне карточек системных цепочек (при группировке их задачи — в карточке цепочки). */
function columnWhere(f: BoardFilter, today: string, ctx: BoardContext, statusId: string): Prisma.TaskWhereInput {
  const and: Prisma.TaskWhereInput[] = [boardWhere(f, today, ctx), { statusId }];
  if (systemGrouped(f) && ctx.system.length) and.push({ OR: [{ chainId: null }, { chainId: { notIn: ctx.system } }] });
  return { AND: and };
}

/** Следующая порция карточек колонки. */
export async function boardColumnPage(db: Db, f: BoardFilter, statusId: string, cursor: string | undefined, limit: number, context?: BoardContext) {
  const today = todayIso();
  const ctx = context ?? await boardContext(db);
  const offset = offsetOf(cursor);
  const rows = await db.task.findMany({
    where: columnWhere(f, today, ctx, statusId), include: taskInclude, orderBy: f.archived ? ARCHIVE_ORDER : ORDER, skip: offset, take: limit + 1,
  });
  return { items: rows.slice(0, limit).map((t) => toTaskDto(t, today)), nextCursor: rows.length > limit ? String(offset + limit) : null };
}

export interface SystemChainCell {
  chain: { id: string; title: string };
  /** Задач цепочки в колонке — по всем, а не по загруженным. */
  count: number;
  unassigned: number;
  overdue: number;
  /** Ближайший срок невыполненных задач цепочки в колонке. */
  nearestDue: string | null;
  /** У скольких есть «Взять себе» для этого пользователя (Backlog, без исполнителя, он среди кандидатов или их нет). */
  takeable: number;
}

type Cell = { statusId: string; chainId: string | null; _count: { _all: number } };
const key = (c: { statusId: string; chainId: string | null }) => `${c.statusId}:${c.chainId}`;
const isoDate = (d: Date | null | undefined) => (d ? d.toISOString().slice(0, 10) : null);

/** Доска целиком: чипы, правила, колонки с первой порцией, карточки цепочек, загрузка сотрудников. */
export async function boardView(db: Db, actorId: string, f: BoardFilter, statusIds: readonly string[], perColumn = COLUMN_PAGE) {
  const today = todayIso();
  const ctx = await boardContext(db);
  const where = boardWhere(f, today, ctx);
  const grouped = systemGrouped(f) && ctx.system.length > 0;
  const inSystem: Prisma.TaskWhereInput = { AND: [where, { chainId: { in: ctx.system } }] };
  const inManual: Prisma.TaskWhereInput = { AND: [where, { chainId: { not: null, notIn: ctx.system } }] };
  const cellBy = (w: Prisma.TaskWhereInput) => db.task.groupBy({ by: ['statusId', 'chainId'], where: w, _count: { _all: true } }) as unknown as Promise<Cell[]>;

  const [byStatus, byCategory, byAutomation, archivedTotal, workloadRows, pages, sys, sysUnassigned, sysOverdue, sysDue, sysTake, manual] = await Promise.all([
    db.task.groupBy({ by: ['statusId'], where, _count: { _all: true } }),
    db.task.groupBy({ by: ['categoryId'], where: boardWhere(f, today, ctx, { category: true }), _count: { _all: true } }),
    db.task.groupBy({ by: ['automationId'], where: { AND: [boardWhere(f, today, ctx, { automation: true }), { automationId: { not: null } }] }, _count: { _all: true } }),
    db.task.count({ where: { deletedAt: null, archivedAt: { not: null } } }),
    db.task.groupBy({ by: ['assigneeId'], where: { AND: [where, { completedAt: null, archivedAt: null }] }, _count: { _all: true } }),
    Promise.all(statusIds.map((id) => boardColumnPage(db, f, id, undefined, perColumn, ctx))),
    grouped ? cellBy(inSystem) : Promise.resolve([] as Cell[]),
    grouped ? cellBy({ AND: [inSystem, { assigneeId: null }] }) : Promise.resolve([] as Cell[]),
    grouped ? cellBy({ AND: [inSystem, overdueTaskWhere(today)] }) : Promise.resolve([] as Cell[]),
    grouped
      ? (db.task.groupBy({ by: ['statusId', 'chainId'], where: { AND: [inSystem, { completedAt: null }] }, _min: { dueDate: true } }) as unknown as Promise<
        { statusId: string; chainId: string | null; _min: { dueDate: Date | null } }[]>)
      : Promise.resolve([]),
    grouped && !f.archived
      ? cellBy({
        AND: [inSystem, { status: { systemKey: 'new' }, assigneeId: null }, { OR: [{ candidates: { none: {} } }, { candidates: { some: { userId: actorId } } }] }],
      })
      : Promise.resolve([] as Cell[]),
    f.group ? cellBy(inManual) : Promise.resolve([] as Cell[]),
  ]);

  const chainIds = [...new Set(sys.map((c) => c.chainId).filter((x): x is string => !!x))];
  const userIds = workloadRows.map((w) => w.assigneeId).filter((x): x is string => !!x);
  const [chainRows, users] = await Promise.all([
    chainIds.length ? db.taskChain.findMany({ where: { id: { in: chainIds } }, select: { id: true, title: true } }) : [],
    userIds.length ? db.user.findMany({ where: { id: { in: userIds } }, select: { id: true, fullName: true } }) : [],
  ]);
  const titles = new Map(chainRows.map((c) => [c.id, c.title]));
  const names = new Map(users.map((u) => [u.id, u.fullName]));
  const m = (cells: Cell[]) => new Map(cells.map((c) => [key(c), c._count._all]));
  const un = m(sysUnassigned);
  const ov = m(sysOverdue);
  const tk = m(sysTake);
  const due = new Map(sysDue.map((c) => [key(c), isoDate(c._min.dueDate)]));
  const counts = new Map(byStatus.map((s) => [s.statusId, s._count._all]));

  const columns = statusIds.map((statusId, i) => {
    const page = pages[i] ?? { items: [], nextCursor: null };
    const systemChains: SystemChainCell[] = sys
      .filter((c) => c.statusId === statusId && c.chainId)
      .map((c) => ({
        chain: { id: c.chainId as string, title: titles.get(c.chainId as string) ?? 'Цепочка' },
        count: c._count._all,
        unassigned: un.get(key(c)) ?? 0,
        overdue: ov.get(key(c)) ?? 0,
        nearestDue: due.get(key(c)) ?? null,
        takeable: tk.get(key(c)) ?? 0,
      }))
      .sort((a, b) => (a.nearestDue ?? '9999').localeCompare(b.nearestDue ?? '9999') || a.chain.title.localeCompare(b.chain.title, 'ru'));
    const chainCounts = manual.filter((c) => c.statusId === statusId && c.chainId).map((c) => ({ chainId: c.chainId as string, count: c._count._all }));
    return { statusId, total: counts.get(statusId) ?? 0, items: page.items, nextCursor: page.nextCursor, systemChains, chainCounts };
  });

  return {
    total: byStatus.reduce((s, x) => s + x._count._all, 0),
    archivedTotal,
    categories: byCategory.map((c) => ({ categoryId: c.categoryId, count: c._count._all })),
    automations: byAutomation.flatMap((a) => (a.automationId ? [{ automationId: a.automationId, count: a._count._all }] : [])),
    columns,
    workload: workloadRows
      .map((w) => ({ userId: w.assigneeId, fullName: w.assigneeId ? names.get(w.assigneeId) ?? 'Сотрудник' : 'Не назначен', count: w._count._all }))
      .sort((a, b) => b.count - a.count || a.fullName.localeCompare(b.fullName, 'ru')),
  };
}
