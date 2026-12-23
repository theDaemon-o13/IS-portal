// «Задачи» 1.16.0: быстрые виды, фильтры исполнителя и срока, период «Выполнено», список с курсором и сортировкой,
// массовые действия. Данные вымышленные («Иванов И.», CVE-2099-NNNNN); каждый тест — в транзакции с откатом.
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { Prisma } from '../../generated/prisma/client.js';
import { addDaysIso, todayIso } from '../../lib/today.js';
import { actorFor, inTx, makeUser, type Tx } from '../../test/db.js';
import { boardContext, boardView, boardWhere, taskList, viewCounts, type BoardFilter } from './board.js';
import { BULK_ACTION_MAX, runBulk } from './bulk-actions.js';

async function catalog(tx: Tx, code: string) {
  return tx.catalogItem.findMany({ where: { catalogCode: code, archivedAt: null, deletedAt: null }, orderBy: { sortOrder: 'asc' } });
}
const d = (iso: string) => new Date(`${iso}T00:00:00Z`);

/** Метка прогона в названии: фильтр поиска отделяет задачи теста от задач dev-базы. */
async function setup(tx: Tx) {
  const tag = `T${randomUUID().slice(0, 8)}`;
  const me = await makeUser(tx, ['ib_staff']);
  const other = await makeUser(tx, ['ib_staff']);
  const statuses = await catalog(tx, 'task_statuses');
  const st = (k: string) => statuses.find((s) => s.systemKey === k)?.id as string;
  const cats = (await catalog(tx, 'task_categories')).filter((c) => c.systemKey !== 'register');
  const priorityId = (await catalog(tx, 'task_priorities'))[0]?.id as string;
  const today = todayIso();
  const rows: Prisma.TaskCreateManyInput[] = [];
  const add = (title: string, extra: Partial<Prisma.TaskCreateManyInput>) =>
    rows.push({ title: `${tag} ${title}`, statusId: st('assigned'), priorityId, categoryId: cats[0]?.id as string, source: 'manual', assigneeId: me.id, ...extra });
  add('мой просроченный CVE-2099-00001', { dueDate: d(addDaysIso(today, -2)) });
  add('мой сегодня', { dueDate: d(today), categoryId: cats[1]?.id as string });
  add('мой через 5 дней', { dueDate: d(addDaysIso(today, 5)) });
  add('мой без срока', {});
  add('не назначен просроченный', { assigneeId: null, statusId: st('new'), dueDate: d(addDaysIso(today, -1)) });
  add('чужой через 20 дней', { assigneeId: other.id, dueDate: d(addDaysIso(today, 20)) });
  add('на моей проверке', { assigneeId: other.id, statusId: st('review'), reviewerId: me.id });
  add('выполнен вчера', { statusId: st('done'), completedAt: d(addDaysIso(today, -1)) });
  add('выполнен 90 дней назад', { statusId: st('done'), completedAt: d(addDaysIso(today, -90)) });
  await tx.task.createMany({ data: rows });
  const f = (extra: Partial<BoardFilter> = {}): BoardFilter => ({ archived: false, group: false, q: tag, me: me.id, ...extra });
  return { tag, me, other, st, cats, today, f };
}

const titles = (items: { title: string }[], tag: string) => items.map((t) => t.title.replace(`${tag} `, '')).sort();

describe('задачи 1.16.0: виды и фильтры', () => {
  it('числа быстрых видов = числу задач в виде; «Все» = сумме колонок', () => inTx(async (tx) => {
    const x = await setup(tx);
    const ctx = await boardContext(tx);
    const v = await viewCounts(tx, x.f(), x.today, ctx);
    expect(v).toEqual({ all: 9, mine: 4, unassigned: 1, overdue: 2, review: 1, operplan: 0, escalations: 0 });
    for (const view of ['mine', 'unassigned', 'overdue', 'review'] as const) {
      expect(await tx.task.count({ where: boardWhere(x.f({ view }), x.today, ctx) })).toBe(v[view]);
    }
    const statuses = (await catalog(tx, 'task_statuses')).map((s) => s.id);
    const b = await boardView(tx, x.me.id, x.f(), statuses);
    expect(b.columns.reduce((s, c) => s + c.total, 0)).toBe(b.views.all);
    // Вид выбран: числа видов не зависят от выбранного вида, сумма колонок = числу вида.
    const mine = await boardView(tx, x.me.id, x.f({ view: 'mine' }), statuses);
    expect(mine.views).toEqual(b.views);
    expect(mine.columns.reduce((s, c) => s + c.total, 0)).toBe(4);
  }));

  it('срок, исполнитель (в том числе «без исполнителя»), источники, период «Выполнено»', () => inTx(async (tx) => {
    const x = await setup(tx);
    const list = async (extra: Partial<BoardFilter>) => titles((await taskList(tx, x.f(extra), { sort: 'number', dir: 'asc', limit: 100 })).items, x.tag);
    expect(await list({ due: 'overdue' })).toEqual(['мой просроченный CVE-2099-00001', 'не назначен просроченный']);
    expect(await list({ due: 'today' })).toEqual(['мой сегодня']);
    expect(await list({ due: 'week' })).toEqual(['мой сегодня', 'мой через 5 дней']);
    expect((await list({ due: 'none' })).length).toBe(4);
    expect(await list({ assignees: ['none'] })).toEqual(['не назначен просроченный']);
    expect((await list({ assignees: ['none', x.other.id] })).length).toBe(3);
    expect(await list({ categoryIds: [x.cats[1]?.id as string] })).toEqual(['мой сегодня']);
    expect(await list({ statusId: x.st('done') })).toEqual(['выполнен 90 дней назад', 'выполнен вчера']);
    const since = addDaysIso(x.today, -30);
    expect((await list({ doneSince: since })).filter((t) => t.startsWith('выполнен'))).toEqual(['выполнен вчера']);
    expect((await list({ doneSince: since, archived: true })).length).toBe(0);
  }));

  it('список: курсор без пропусков и повторов, сортировка по сроку и по исполнителю', () => inTx(async (tx) => {
    const x = await setup(tx);
    const seen: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await taskList(tx, x.f(), { sort: 'due', dir: 'asc', limit: 2, cursor });
      expect(page.total).toBe(9);
      seen.push(...page.items.map((t) => t.id));
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
    expect(seen.length).toBe(9);
    expect(new Set(seen).size).toBe(9);
    const byDue = (await taskList(tx, x.f(), { sort: 'due', dir: 'asc', limit: 100 })).items.map((t) => t.dueDate);
    const withDue = byDue.filter((v): v is string => !!v);
    expect(withDue).toEqual([...withDue].sort());
    expect(byDue.slice(withDue.length).every((v) => v === null)).toBe(true);
    const byAssignee = (await taskList(tx, x.f(), { sort: 'assignee', dir: 'asc', limit: 100 })).items.map((t) => t.assignee?.fullName ?? null);
    const named = byAssignee.filter((v): v is string => !!v);
    expect(named).toEqual([...named].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)));
  }));
});

describe('массовые действия 1.16.0', () => {
  it('срок: применяется к своим, «было» — для отмены; журнал — по записи на задачу', () => inTx(async (tx) => {
    const x = await setup(tx);
    const actor = await actorFor(tx, x.me.id);
    const mine = await tx.task.findMany({ where: { title: { startsWith: x.tag }, assigneeId: x.me.id, completedAt: null }, orderBy: { number: 'asc' } });
    const due = addDaysIso(x.today, 10);
    const r = await runBulk(tx, actor, 'due', { items: mine.map((t) => ({ id: t.id, version: t.version })), dueDate: due });
    expect(r).toMatchObject({ done: 4, failed: 0 });
    expect(r.results.every((t) => t.task?.dueDate === due)).toBe(true);
    expect(r.results.find((t) => t.id === mine[0]?.id)?.before?.dueDate).toBe(addDaysIso(x.today, -2));
    const audit = await tx.auditLog.count({ where: { entity: 'task', entityId: { in: mine.map((t) => t.id) }, action: 'task.updated' } });
    expect(audit).toBe(4);
  }));

  it('чего нельзя — в итоге с причиной, остальное применено', () => inTx(async (tx) => {
    const x = await setup(tx);
    const actor = await actorFor(tx, x.me.id);
    const all = await tx.task.findMany({ where: { title: { startsWith: x.tag } } });
    const stale = all.find((t) => t.title.endsWith('мой без срока'));
    const items = all.map((t) => ({ id: t.id, version: t === stale ? t.version + 7 : t.version }));
    // Взять себе можно только задачу Backlog без исполнителя; у одной — чужая версия.
    const r = await runBulk(tx, actor, 'take', { items });
    expect(r.done).toBe(1);
    expect(r.failed).toBe(8);
    expect(r.results.find((t) => t.id === stale?.id)?.error?.code).toBe('VERSION_CONFLICT');
    expect(r.results.filter((t) => !t.ok).every((t) => t.error?.message)).toBe(true);
    // Другого исполнителя без tasks.assign — 403 на каждой, ничего не применено.
    const a = await runBulk(tx, actor, 'assign', { items: all.slice(0, 2).map((t) => ({ id: t.id, version: t.version })), assigneeId: x.other.id });
    expect(a.done).toBe(0);
  }));

  it(`больше ${BULK_ACTION_MAX} или повтор — 400`, () => inTx(async (tx) => {
    const x = await setup(tx);
    const actor = await actorFor(tx, x.me.id);
    const id = randomUUID();
    await expect(runBulk(tx, actor, 'archive', { items: Array.from({ length: BULK_ACTION_MAX + 1 }, () => ({ id: randomUUID(), version: 1 })) })).rejects.toMatchObject({ code: 'TOO_MANY' });
    await expect(runBulk(tx, actor, 'archive', { items: [{ id, version: 1 }, { id, version: 1 }] })).rejects.toMatchObject({ code: 'DUPLICATE_TASK' });
  }));
});

describe('выгрузка списка в Excel (1.16.0, п. 6.4)', () => {
  it('отчёт по id из фильтра списка — ровно те задачи, что в списке', () => inTx(async (tx) => {
    const { f, me } = await setup(tx);
    const { taskReport } = await import('./report.js');
    const where = boardWhere(f({ view: 'overdue' }), todayIso(), await boardContext(tx));
    const ids = (await tx.task.findMany({ where, select: { id: true } })).map((t) => t.id);
    const lines = await taskReport(tx, { ids });
    expect(lines.map((l) => l.title.replace(/^T\w+ /, '')).sort()).toEqual(['мой просроченный CVE-2099-00001', 'не назначен просроченный']);
    expect(lines.every((l) => l.overdueDays > 0)).toBe(true);
    expect(me.id).toBeTruthy();
  }));
});
