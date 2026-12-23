// Разделы «Задач» (1.18.0, ТЗ, раздел 4): ручные и оперплан, «Из разделов», автозадачи «Уязвимостей» и остальных
// реестров. Данные не меняются: раздел вычисляется запросом. Каждая задача — ровно в одном разделе:
// work + modules + vulns + registers = all.
import type { Prisma } from '../../generated/prisma/client.js';
import type { Db } from '../../lib/db.js';
import { VULN_REGISTER_KEY } from '../vulns/definition.js';

export const TASK_SCOPES = ['all', 'work', 'modules', 'vulns', 'registers'] as const;
export type TaskScope = (typeof TASK_SCOPES)[number];
export const PART_SCOPES = ['work', 'modules', 'vulns', 'registers'] as const;

/** Чипы вкладки «Из разделов». Рассылки записаны как ручные: их отличают только таблицы модуля писем. */
export const TASK_MODULES = ['mail', 'document', 'evidence', 'document_control', 'awareness'] as const;
export type TaskModule = (typeof TASK_MODULES)[number];

/** Ключ категории «Оперплан»: ставит seed один раз (tasks.oper_plan.v1_18_0), название можно менять. */
export const OPER_PLAN_KEY = 'oper_plan';
const NONE = '00000000-0000-0000-0000-000000000000';

/** id, по которым считается раздел: системный ключ бывает NULL, поэтому отрицание — по id, а не по ключу. */
export interface ScopeContext { operPlanId: string | null; vulnRegisterId: string | null }

export async function scopeContext(db: Db): Promise<ScopeContext> {
  const [oper, vulns] = await Promise.all([
    db.catalogItem.findFirst({ where: { catalogCode: 'task_categories', systemKey: OPER_PLAN_KEY, deletedAt: null }, select: { id: true } }),
    db.register.findFirst({ where: { systemKey: VULN_REGISTER_KEY }, select: { id: true } }),
  ]);
  return { operPlanId: oper?.id ?? null, vulnRegisterId: vulns?.id ?? null };
}

/** Задача модуля писем — та же связь, по которой карточка показывает происхождение (awareness-letters/origin.ts). */
const AWARENESS: Prisma.TaskWhereInput = {
  OR: [{ awarenessRun: { isNot: null } }, { awarenessLetters: { some: {} } }, { awarenessEvents: { some: { action: 'returned' } } }],
};
const NOT_AUTO: Prisma.TaskWhereInput = { source: { not: 'automation' } };

export const operPlanWhere = (c: ScopeContext): Prisma.TaskWhereInput => ({ categoryId: c.operPlanId ?? NONE });

export function scopeWhere(scope: TaskScope, c: ScopeContext): Prisma.TaskWhereInput {
  switch (scope) {
    case 'all': return {};
    case 'work': return { AND: [NOT_AUTO, { OR: [operPlanWhere(c), { source: 'manual', NOT: AWARENESS }] }] };
    case 'modules': return { AND: [NOT_AUTO, { categoryId: { not: c.operPlanId ?? NONE } }, { OR: [{ source: { not: 'manual' } }, AWARENESS] }] };
    case 'vulns': return { source: 'automation', automation: { is: { registerId: c.vulnRegisterId ?? NONE } } };
    case 'registers': return { source: 'automation', automation: { is: { registerId: { not: c.vulnRegisterId ?? NONE } } } };
  }
}

export const moduleWhere = (m: TaskModule): Prisma.TaskWhereInput => (m === 'awareness' ? { source: 'manual', AND: [AWARENESS] } : { source: m });

/** Открытые задачи пользователя по разделам — строка «Ещё N ваших задач». */
export async function myScopes(db: Db, userId: string) {
  const c = await scopeContext(db);
  const n = (s: TaskScope) => db.task.count({ where: { AND: [{ deletedAt: null, archivedAt: null, completedAt: null, assigneeId: userId }, scopeWhere(s, c)] } });
  const [work, modules, vulns, registers] = await Promise.all([n('work'), n('modules'), n('vulns'), n('registers')]);
  return { mine: { work, modules, vulns, registers }, operPlanCategoryId: c.operPlanId };
}
