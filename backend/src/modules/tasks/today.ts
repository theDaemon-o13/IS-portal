// «Мой день» (1.16.0, задание, раздел 5): мои открытые задачи по сроку и задачи на моей проверке. Только чтение,
// прав не меняет: видимость — та же, что у доски (visibleTasksWhere), «на проверке» — то же правило, что у индикатора.
import type { Prisma } from '../../generated/prisma/client.js';
import type { Db } from '../../lib/db.js';
import { addDaysIso, todayIso } from '../../lib/today.js';
import { tasksWaiting } from '../attention/service.js';
import { visibleTasksWhere } from './chains.js';
import type { TaskActor } from './flow.js';
import { withActions } from './process.js';
import { taskInclude, toTaskDto } from './service.js';

export const TODAY_LIST_MAX = 20;

const day = (iso: string) => new Date(`${iso}T00:00:00Z`);

/** Последний день текущей недели (воскресенье) для даты YYYY-MM-DD: «на этой неделе» — после сегодня и до него. */
export function weekEnd(today: string): string {
  const dow = day(today).getUTCDay(); // 0 — воскресенье
  return addDaysIso(today, dow === 0 ? 0 : 7 - dow);
}

/** Группы «Моих задач»: просрочено (срок раньше сегодня), сегодня, на этой неделе; остальные — только числом. */
export function todayBuckets(today: string): Record<'overdue' | 'today' | 'week' | 'later' | 'noDue', Prisma.TaskWhereInput> {
  const end = weekEnd(today);
  return {
    overdue: { dueDate: { lt: day(today) } },
    today: { dueDate: day(today) },
    week: { dueDate: { gt: day(today), lte: day(end) } },
    later: { dueDate: { gt: day(end) } },
    noDue: { dueDate: null },
  };
}

export async function myDay(db: Db, actor: TaskActor) {
  const today = todayIso();
  const open: Prisma.TaskWhereInput = { AND: [visibleTasksWhere(actor), { deletedAt: null, archivedAt: null, completedAt: null, assigneeId: actor.id }] };
  const b = todayBuckets(today);
  const list = async (where: Prisma.TaskWhereInput) => {
    const rows = await db.task.findMany({
      where: { AND: [open, where] }, include: taskInclude,
      orderBy: [{ dueDate: { sort: 'asc', nulls: 'last' } }, { number: 'asc' }], take: TODAY_LIST_MAX,
    });
    return withActions(db, actor, rows.map((t) => toTaskDto(t, today)));
  };
  const count = (where: Prisma.TaskWhereInput) => db.task.count({ where: { AND: [open, where] } });
  const reviewWhere: Prisma.TaskWhereInput = {
    AND: [visibleTasksWhere(actor), { deletedAt: null, archivedAt: null, completedAt: null, status: { systemKey: 'review' }, reviewerId: actor.id }],
  };
  const [overdue, dueToday, week, counts, reviewRows, reviewTotal] = await Promise.all([
    list(b.overdue), list(b.today), list(b.week),
    Promise.all([count(b.overdue), count(b.today), count(b.week), count(b.later), count(b.noDue)]),
    db.task.findMany({ where: reviewWhere, include: taskInclude, orderBy: [{ updatedAt: 'asc' }, { number: 'asc' }], take: TODAY_LIST_MAX }),
    tasksWaiting(db, actor),
  ]);
  const [nOverdue, nToday, nWeek, nLater, nNoDue] = counts;
  return {
    today,
    weekEnd: weekEnd(today),
    mine: {
      counts: { overdue: nOverdue, today: nToday, week: nWeek, later: nLater, noDue: nNoDue, total: nOverdue + nToday + nWeek + nLater + nNoDue },
      overdue, today: dueToday, week,
    },
    review: { total: reviewTotal, items: await withActions(db, actor, reviewRows.map((t) => toTaskDto(t, today))) },
  };
}
