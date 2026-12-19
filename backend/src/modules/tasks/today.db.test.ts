// «Мой день» (1.16.0): мои открытые задачи по сроку и задачи на моей проверке. Данные вымышленные; транзакция с откатом.
import { describe, expect, it } from 'vitest';
import { addDaysIso, todayIso } from '../../lib/today.js';
import { actorFor, inTx, makeUser, type Tx } from '../../test/db.js';
import { myDay, TODAY_LIST_MAX, weekEnd } from './today.js';

async function catalog(tx: Tx, code: string) {
  return tx.catalogItem.findMany({ where: { catalogCode: code, archivedAt: null, deletedAt: null }, orderBy: { sortOrder: 'asc' } });
}

describe('«Мой день» (1.16.0)', () => {
  it('конец недели — воскресенье', () => {
    expect(weekEnd('2026-12-14')).toBe('2026-12-20'); // понедельник
    expect(weekEnd('2026-12-18')).toBe('2026-12-20'); // пятница
    expect(weekEnd('2026-12-20')).toBe('2026-12-20'); // воскресенье
  });

  it('группы по сроку, только мои открытые; на проверке — где я проверяющий', () => inTx(async (tx) => {
    const me = await makeUser(tx, ['ib_staff']);
    const other = await makeUser(tx, ['ib_staff']);
    const statuses = await catalog(tx, 'task_statuses');
    const st = (k: string) => statuses.find((s) => s.systemKey === k)?.id as string;
    const priorityId = (await catalog(tx, 'task_priorities'))[0]?.id as string;
    const categoryId = (await catalog(tx, 'task_categories')).find((c) => c.systemKey !== 'register')?.id as string;
    const today = todayIso();
    const end = weekEnd(today);
    const d = (iso: string | null) => (iso ? new Date(`${iso}T00:00:00Z`) : null);
    const base = { statusId: st('work'), priorityId, categoryId, source: 'manual', createdBy: other.id };
    const mk = (title: string, due: string | null, extra: Record<string, unknown> = {}) =>
      tx.task.create({ data: { ...base, title, dueDate: d(due), assigneeId: me.id, ...extra } });

    await mk('Просрочена Иванову И.', addDaysIso(today, -3));
    await mk('Сегодня', today);
    if (end !== today) await mk('На этой неделе', end);
    await mk('Позже', addDaysIso(end, 10));
    await mk('Без срока', null);
    await mk('Выполнена', addDaysIso(today, -1), { completedAt: new Date(), statusId: st('done') });
    await mk('В архиве', addDaysIso(today, -1), { archivedAt: new Date() });
    await mk('Чужая', addDaysIso(today, -1), { assigneeId: other.id });
    await mk('Жду моей проверки', today, { assigneeId: other.id, statusId: st('review'), reviewerId: me.id });

    const r = await myDay(tx, await actorFor(tx, me.id));
    expect(r.today).toBe(today);
    expect(r.mine.overdue.map((t) => t.title)).toEqual(['Просрочена Иванову И.']);
    expect(r.mine.today.map((t) => t.title)).toEqual(['Сегодня']);
    expect(r.mine.week.map((t) => t.title)).toEqual(end !== today ? ['На этой неделе'] : []);
    expect(r.mine.counts).toEqual({ overdue: 1, today: 1, week: end !== today ? 1 : 0, later: 1, noDue: 1, total: end !== today ? 5 : 4 });
    expect(r.review.total).toBe(1);
    expect(r.review.items.map((t) => t.title)).toEqual(['Жду моей проверки']);
    expect(r.review.items[0]?.actions).toContain('accept');
    expect(r.mine.overdue[0]?.overdue).toBe(true);
  }));

  it(`список группы — не больше ${TODAY_LIST_MAX}, число — полное`, () => inTx(async (tx) => {
    const me = await makeUser(tx, ['ib_staff']);
    const statuses = await catalog(tx, 'task_statuses');
    const statusId = statuses.find((s) => s.systemKey === 'work')?.id as string;
    const priorityId = (await catalog(tx, 'task_priorities'))[0]?.id as string;
    const categoryId = (await catalog(tx, 'task_categories'))[0]?.id as string;
    const due = new Date(`${addDaysIso(todayIso(), -2)}T00:00:00Z`);
    await tx.task.createMany({ data: Array.from({ length: TODAY_LIST_MAX + 5 }, (_, i) => ({ title: `Просрочена ${i}`, statusId, priorityId, categoryId, source: 'manual', dueDate: due, assigneeId: me.id })) });
    const r = await myDay(tx, await actorFor(tx, me.id));
    expect(r.mine.overdue).toHaveLength(TODAY_LIST_MAX);
    expect(r.mine.counts.overdue).toBe(TODAY_LIST_MAX + 5);
  }));
});
