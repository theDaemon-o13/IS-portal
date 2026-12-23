// Доска задач: все числа считает сервер (1.15.1). Чипы категорий, правила автоматизаций, заголовки колонок,
// карточки цепочек и «Загрузка сотрудников» — по одному условию boardWhere; frontend ничего не досчитывает
// по загруженной порции. Колонка отдаёт первую порцию карточек и курсор, заголовок — полное число.
// Инвариант: число на выбранном чипе = сумма заголовков колонок при тех же остальных фильтрах.
import type { Prisma } from '../../generated/prisma/client.js';
import type { Db } from '../../lib/db.js';
import { todayIso } from '../../lib/today.js';
import { moduleWhere, operPlanWhere, scopeContext, scopeWhere, TASK_MODULES, type ScopeContext, type TaskModule, type TaskScope } from './scope.js';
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
  /** Быстрый вид (1.16.0): мои, не назначенные, просроченные, жду проверки (я проверяющий); без вида — «Все». */
  view?: TaskView;
  /** Кто смотрит: для «Мои» и «Жду проверки». */
  me?: string;
  /** Исполнители (1.16.0): id пользователей, 'none' — без исполнителя. Несколько — «или». */
  assignees?: string[];
  /** Срок (1.16.0): просрочено, сегодня, 7 дней (сегодня и 6 следующих), без срока. */
  due?: DueFilter;
  /** Источники (1.16.0) — категории задач, несколько — «или»; categoryId — прежний одиночный фильтр. */
  categoryIds?: string[];
  priorityId?: string;
  /** Колонка (1.16.0): список «Все выполненные» и выбор статуса в списке. */
  statusId?: string;
  /** «Выполнено» за период (1.16.0, tasks.board): выполненные раньше этой даты на доске не видны. */
  doneSince?: string;
  /** Раздел (1.18.0): без него — все задачи, как в 1.16.0. */
  scope?: TaskScope;
  /** Чип вкладки «Из разделов» (1.18.0). */
  module?: TaskModule;
  /** Автозадачи правил одного реестра (1.18.0): вкладка «Задачи» реестра. */
  registerId?: string;
  /** Узел «Уязвимостей» (1.18.0): подгруппа «узел × правило» вместе с automationId. */
  nodeId?: string;
  /** Только эскалации (1.18.0): «Эскалации п. 7.4». */
  escalations?: boolean;
}

export const TASK_VIEWS = ['mine', 'unassigned', 'overdue', 'review', 'operplan'] as const;
export type TaskView = (typeof TASK_VIEWS)[number];
export const DUE_FILTERS = ['overdue', 'today', 'week', 'none'] as const;
export type DueFilter = (typeof DUE_FILTERS)[number];

const day = (iso: string) => new Date(`${iso}T00:00:00Z`);
const addDays = (iso: string, n: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/** Условие быстрого вида. «Жду проверки» — открытая задача «На проверке», где я проверяющий (ADR-0028). */
export function viewWhere(view: TaskView, me: string | undefined, today: string, ctx: ScopeContext): Prisma.TaskWhereInput {
  switch (view) {
    case 'mine': return { assigneeId: me ?? '00000000-0000-0000-0000-000000000000', completedAt: null };
    case 'unassigned': return { assigneeId: null, completedAt: null };
    case 'overdue': return overdueTaskWhere(today);
    case 'review': return { status: { systemKey: 'review' }, completedAt: null, reviewerId: me ?? '00000000-0000-0000-0000-000000000000' };
    case 'operplan': return { ...operPlanWhere(ctx), completedAt: null };
  }
}

/** Условие срока; «просрочено» — то же правило, что везде (overdueTaskWhere). */
export function dueWhere(due: DueFilter, today: string): Prisma.TaskWhereInput {
  switch (due) {
    case 'overdue': return overdueTaskWhere(today);
    case 'today': return { dueDate: day(today) };
    case 'week': return { dueDate: { gte: day(today), lte: day(addDays(today, 6)) } };
    case 'none': return { dueDate: null };
  }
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
export interface BoardContext extends ScopeContext { system: string[]; idle: string[] }

export async function boardContext(db: Db): Promise<BoardContext> {
  const [scope, system, active] = await Promise.all([
    scopeContext(db),
    db.taskChain.findMany({ where: { kind: 'system', deletedAt: null }, select: { id: true } }),
    db.task.groupBy({ by: ['chainId'], where: { deletedAt: null, archivedAt: null, completedAt: null, chain: { is: { kind: 'system' } } } }),
  ]);
  const busy = new Set(active.map((a) => a.chainId));
  const ids = system.map((c) => c.id);
  return { ...scope, system: ids, idle: ids.filter((id) => !busy.has(id)) };
}

/**
 * Одно условие доски. skip — какой фильтр не применять: чипы категорий считаются без фильтра по категории,
 * список правил — без фильтра по правилу, остальные фильтры — те же.
 */
export function boardWhere(
  f: BoardFilter, today: string, ctx: BoardContext, skip: { category?: boolean; automation?: boolean; view?: boolean; done?: boolean; module?: boolean } = {},
): Prisma.TaskWhereInput {
  const and: Prisma.TaskWhereInput[] = [{ deletedAt: null, archivedAt: f.archived ? { not: null } : null }];
  if (f.categoryId && !skip.category) and.push({ categoryId: f.categoryId });
  if (f.categoryIds?.length && !skip.category) and.push({ categoryId: { in: f.categoryIds } });
  if (f.view && !skip.view) and.push(viewWhere(f.view, f.me, today, ctx));
  // «Жду проверки» на странице «Задачи» — по всем разделам: число равно индикатору в меню.
  if (f.scope && !(f.scope === 'work' && f.view === 'review' && !skip.view)) and.push(scopeWhere(f.scope, ctx));
  if (f.module && !skip.module) and.push(moduleWhere(f.module));
  if (f.registerId) and.push({ automation: { is: { registerId: f.registerId } } });
  if (f.nodeId) and.push({ record: { is: { vuln: { is: { nodeId: f.nodeId } } } } });
  if (f.escalations) and.push({ automation: { is: { action: { path: ['eventType'], equals: 'escalate' } } } });
  if (f.assignees?.length) {
    const ids = f.assignees.filter((a) => a !== 'none');
    const or: Prisma.TaskWhereInput[] = [];
    if (ids.length) or.push({ assigneeId: { in: ids } });
    if (f.assignees.includes('none')) or.push({ assigneeId: null });
    and.push({ OR: or });
  }
  if (f.due) and.push(dueWhere(f.due, today));
  if (f.priorityId) and.push({ priorityId: f.priorityId });
  if (f.statusId) and.push({ statusId: f.statusId });
  // Выполненные раньше периода — не на доске (в архиве и в списке «Все выполненные» период не действует).
  if (f.doneSince && !f.archived && !skip.done) and.push({ OR: [{ completedAt: null }, { completedAt: { gte: day(f.doneSince) } }] });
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
    db.task.count({ where: { AND: [{ deletedAt: null, archivedAt: { not: null } }, f.scope ? scopeWhere(f.scope, ctx) : {}] } }),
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
    views: await viewCounts(db, f, today, ctx),
    modules: await moduleCounts(db, f, today, ctx),
    archivedTotal,
    categories: byCategory.map((c) => ({ categoryId: c.categoryId, count: c._count._all })),
    automations: byAutomation.flatMap((a) => (a.automationId ? [{ automationId: a.automationId, count: a._count._all }] : [])),
    columns,
    workload: workloadRows
      .map((w) => ({ userId: w.assigneeId, fullName: w.assigneeId ? names.get(w.assigneeId) ?? 'Сотрудник' : 'Не назначен', count: w._count._all }))
      .sort((a, b) => b.count - a.count || a.fullName.localeCompare(b.fullName, 'ru')),
  };
}

/** Числа быстрых видов (1.16.0) при тех же остальных фильтрах: «Все» и четыре вида. */
export async function viewCounts(db: Db, f: BoardFilter, today: string, ctx: BoardContext) {
  const n = (view?: TaskView) => db.task.count({ where: boardWhere({ ...f, view }, today, ctx) });
  const [all, mine, unassigned, overdue, review, operplan] = await Promise.all([n(), ...TASK_VIEWS.map((v) => n(v))]);
  return { all: all ?? 0, mine: mine ?? 0, unassigned: unassigned ?? 0, overdue: overdue ?? 0, review: review ?? 0, operplan: operplan ?? 0 };
}

/** Числа чипов «Из разделов» при тех же остальных фильтрах; вне этой вкладки — пусто. */
async function moduleCounts(db: Db, f: BoardFilter, today: string, ctx: BoardContext) {
  if (f.scope !== 'modules') return [];
  const base = boardWhere(f, today, ctx, { module: true });
  return Promise.all(TASK_MODULES.map(async (module) => ({ module, count: await db.task.count({ where: { AND: [base, moduleWhere(module)] } }) })));
}

export const LIST_SORTS = ['due', 'status', 'assignee', 'source', 'created', 'number'] as const;
export type ListSort = (typeof LIST_SORTS)[number];
export const LIST_PAGE = 50;
export const LIST_PAGE_MAX = 200;

/** Порядок списка: выбранное поле, затем номер — порядок устойчив между страницами. */
export function listOrder(sort: ListSort, dir: 'asc' | 'desc'): Prisma.TaskOrderByWithRelationInput[] {
  const tail: Prisma.TaskOrderByWithRelationInput = { number: dir };
  switch (sort) {
    case 'due': return [{ dueDate: { sort: dir, nulls: 'last' } }, tail];
    case 'status': return [{ status: { sortOrder: dir } }, tail];
    case 'assignee': return [{ assignee: { fullName: dir } }, tail];
    case 'source': return [{ category: { value: dir } }, tail];
    case 'created': return [{ createdAt: dir }, tail];
    case 'number': return [tail];
  }
}

export interface ListQuery { sort: ListSort; dir: 'asc' | 'desc'; cursor?: string; limit: number }

/**
 * Список задач (1.16.0): порция по курсору, полное число, числа быстрых видов и, при группировке, строки системных
 * цепочек (их задачи в порцию не входят). Условие — то же boardWhere, что у доски.
 */
export async function taskList(db: Db, f: BoardFilter, q: ListQuery) {
  const today = todayIso();
  const ctx = await boardContext(db);
  const where = boardWhere(f, today, ctx);
  const grouped = systemGrouped(f) && ctx.system.length > 0;
  const rowsWhere: Prisma.TaskWhereInput = grouped ? { AND: [where, { OR: [{ chainId: null }, { chainId: { notIn: ctx.system } }] }] } : where;
  const inSystem: Prisma.TaskWhereInput = { AND: [where, { chainId: { in: ctx.system } }] };
  const offset = offsetOf(q.cursor);
  const byChain = (w: Prisma.TaskWhereInput) => db.task.groupBy({ by: ['chainId'], where: w, _count: { _all: true } });
  const [rows, total, rowsTotal, views, chains, chainsOverdue, chainsSoon, chainsUnassigned, chainsOpen, byCategory, byAutomation, archivedTotal] = await Promise.all([
    db.task.findMany({ where: rowsWhere, include: taskInclude, orderBy: listOrder(q.sort, q.dir), skip: offset, take: q.limit + 1 }),
    db.task.count({ where }),
    grouped ? db.task.count({ where: rowsWhere }) : Promise.resolve(-1),
    viewCounts(db, f, today, ctx),
    grouped ? byChain(inSystem) : Promise.resolve([]),
    grouped ? byChain({ AND: [inSystem, overdueTaskWhere(today)] }) : Promise.resolve([]),
    grouped ? byChain({ AND: [inSystem, { completedAt: null, dueDate: { gte: day(today), lte: day(addDays(today, 7)) } }] }) : Promise.resolve([]),
    grouped ? byChain({ AND: [inSystem, { assigneeId: null, completedAt: null }] }) : Promise.resolve([]),
    grouped ? byChain({ AND: [inSystem, { completedAt: null }] }) : Promise.resolve([]),
    db.task.groupBy({ by: ['categoryId'], where: boardWhere(f, today, ctx, { category: true }), _count: { _all: true } }),
    db.task.groupBy({ by: ['automationId'], where: { AND: [boardWhere(f, today, ctx, { automation: true }), { automationId: { not: null } }] }, _count: { _all: true } }),
    db.task.count({ where: { AND: [{ deletedAt: null, archivedAt: { not: null } }, f.scope ? scopeWhere(f.scope, ctx) : {}] } }),
  ]);
  const ids = chains.map((c) => c.chainId).filter((x): x is string => !!x);
  const titles = new Map((ids.length ? await db.taskChain.findMany({ where: { id: { in: ids } }, select: { id: true, title: true } }) : []).map((c) => [c.id, c.title]));
  const m = (cells: { chainId: string | null; _count: { _all: number } }[]) => new Map(cells.map((c) => [c.chainId, c._count._all]));
  const ov = m(chainsOverdue), sn = m(chainsSoon), un = m(chainsUnassigned), op = m(chainsOpen);
  return {
    total,
    /** Строк задач в порции по всем страницам (без задач системных цепочек при группировке). */
    rowsTotal: rowsTotal < 0 ? total : rowsTotal,
    views,
    modules: await moduleCounts(db, f, today, ctx),
    archivedTotal,
    categories: byCategory.map((c) => ({ categoryId: c.categoryId, count: c._count._all })),
    automations: byAutomation.flatMap((a) => (a.automationId ? [{ automationId: a.automationId, count: a._count._all }] : [])),
    items: rows.slice(0, q.limit).map((t) => toTaskDto(t, today)),
    nextCursor: rows.length > q.limit ? String(offset + q.limit) : null,
    systemChains: chains
      .filter((c) => c.chainId)
      .map((c) => {
        const count = c._count._all, open = op.get(c.chainId) ?? 0, overdue = ov.get(c.chainId) ?? 0, soon = sn.get(c.chainId) ?? 0;
        // Полоса сроков: открытые — просрочено · ≤ 7 дн · позже (и без срока); выполненные — только в count.
        return { chain: { id: c.chainId as string, title: titles.get(c.chainId as string) ?? 'Цепочка' }, count, open, overdue, soon, later: Math.max(0, open - overdue - soon), unassigned: un.get(c.chainId) ?? 0 };
      })
      .sort((a, b) => b.overdue - a.overdue || a.chain.title.localeCompare(b.chain.title, 'ru')),
  };
}
