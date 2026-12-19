// Массовые действия над задачами (1.16.0, задание, п. 6.4; решение владельца 18.12.2026, п. 8 — до 500 за раз).
// Каждая задача проходит тот же путь, что одиночное действие: те же проверки прав и переходов, своя транзакция,
// своя запись в audit_log и уведомления. Что нельзя изменить — в итоге с причиной; остальное применяется.
import type { Db } from '../../lib/db.js';
import { AppError, badRequest } from '../../lib/errors.js';
import type { TaskActor } from './flow.js';
import { runAction } from './process.js';
import { setTaskArchived, updateTask, type TaskDto } from './service.js';

export const BULK_ACTION_MAX = 500;
export const BULK_ACTIONS = ['take', 'assign', 'status', 'due', 'priority', 'archive', 'restore'] as const;
export type BulkAction = (typeof BULK_ACTIONS)[number];

export interface BulkInput {
  items: { id: string; version: number }[];
  /** assign: исполнитель, null — снять. */
  assigneeId?: string | null;
  /** status: колонка (как перетаскивание — право tasks.status.override). */
  statusId?: string;
  /** due: срок, null — без срока. */
  dueDate?: string | null;
  priorityId?: string;
  comment?: string;
}

export interface BulkItemResult {
  id: string;
  ok: boolean;
  number?: number;
  /** Для «Отменить»: что было до действия (только у применённых). */
  before?: { assigneeId: string | null; dueDate: string | null; priorityId: string; statusId: string };
  task?: TaskDto;
  error?: { code: string; message: string };
}

function validate(action: BulkAction, input: BulkInput) {
  if (!input.items.length) throw badRequest('NOTHING_SELECTED', 'Выберите задачи');
  if (input.items.length > BULK_ACTION_MAX) throw badRequest('TOO_MANY', `Не больше ${BULK_ACTION_MAX} задач за раз`);
  if (new Set(input.items.map((r) => r.id)).size !== input.items.length) throw badRequest('DUPLICATE_TASK', 'Задача указана дважды');
  if (action === 'assign' && input.assigneeId === undefined) throw badRequest('ASSIGNEE_REQUIRED', 'Выберите исполнителя');
  if (action === 'status' && !input.statusId) throw badRequest('STATUS_REQUIRED', 'Выберите статус');
  if (action === 'due' && input.dueDate === undefined) throw badRequest('DUE_REQUIRED', 'Укажите срок');
  if (action === 'priority' && !input.priorityId) throw badRequest('PRIORITY_REQUIRED', 'Выберите приоритет');
}

async function one(db: Db, actor: TaskActor, action: BulkAction, ref: { id: string; version: number }, input: BulkInput): Promise<TaskDto> {
  const base = { version: ref.version };
  switch (action) {
    case 'take': return runAction(db, actor, ref.id, 'take', { ...base, comment: input.comment });
    case 'assign': return updateTask(db, actor, ref.id, { ...base, assigneeId: input.assigneeId ?? null });
    case 'status': return updateTask(db, actor, ref.id, { ...base, statusId: input.statusId, comment: input.comment });
    case 'due': return updateTask(db, actor, ref.id, { ...base, dueDate: input.dueDate ?? null });
    case 'priority': return updateTask(db, actor, ref.id, { ...base, priorityId: input.priorityId });
    case 'archive': return setTaskArchived(db, actor, ref.id, ref.version, true);
    case 'restore': return setTaskArchived(db, actor, ref.id, ref.version, false);
  }
}

/** Применить действие к каждой задаче по очереди. Ошибка одной не отменяет остальные. */
export async function runBulk(db: Db, actor: TaskActor, action: BulkAction, input: BulkInput) {
  validate(action, input);
  const prev = new Map((await db.task.findMany({
    where: { id: { in: input.items.map((r) => r.id) } },
    select: { id: true, number: true, version: true, assigneeId: true, dueDate: true, priorityId: true, statusId: true },
  })).map((t) => [t.id, t]));
  const results: BulkItemResult[] = [];
  for (const ref of input.items) {
    const p = prev.get(ref.id);
    if (!p) {
      results.push({ id: ref.id, ok: false, error: { code: 'NOT_FOUND', message: 'Задача не найдена' } });
      continue;
    }
    try {
      const task = await one(db, actor, action, ref, input);
      results.push({
        id: ref.id, ok: true, number: p.number, task,
        before: { assigneeId: p.assigneeId, dueDate: p.dueDate ? p.dueDate.toISOString().slice(0, 10) : null, priorityId: p.priorityId, statusId: p.statusId },
      });
    } catch (e) {
      if (!(e instanceof AppError)) throw e;
      results.push({ id: ref.id, ok: false, number: p.number, error: { code: e.code, message: e.message } });
    }
  }
  return { done: results.filter((r) => r.ok).length, failed: results.filter((r) => !r.ok).length, results };
}
