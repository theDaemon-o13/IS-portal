// Одна активная автозадача на запись (1.17.0, ADR-0057; план docs/plans/release-1.16.0.md, раздел 5).
// Ключ — «запись + линия + получатель». Линий две: исполнение (напоминание, уведомление) и эскалация.
//   новая ступень, прежняя никем не взята → прежняя в архив «Заменена задачей #N», создаётся новая;
//   новая ступень, прежняя назначена      → новой нет, в прежней «Новый этап: …», срок её не меняется;
//   эскалация создаётся всегда            → в назначенных задачах исполнения «Запись эскалирована руководству: …»;
//   запись закрыли или убрали в архив     → её активные автозадачи в архив, в той же транзакции.
// Трогаются только задачи в системных цепочках: ручные и отвязанные человеком правила не касаются их никогда.
// Причина — tasks.archive_reason; возврат задачи на доску её снимает (service.ts, setTaskArchived).
import type { Prisma } from '../../generated/prisma/client.js';
import { chunks, createManyChunked } from '../../lib/bulk.js';
import type { Db } from '../../lib/db.js';
import type { Values } from '../../lib/register-values.js';
import { isClosed, type RegisterDef } from '../registers/definition.js';
import { notifyAutoArchivedMany } from '../notifications/service.js';
import type { Actor } from '../settings/common.js';
import { writeAudit } from './system-chains.js';

export const ARCHIVE_REASONS = ['replaced', 'record_closed', 'record_archived', 'cleanup_duplicate'] as const;
export type ArchiveReason = (typeof ARCHIVE_REASONS)[number];

export type TaskLine = 'work' | 'escalation';
/** Линия по виду события или действию правила. */
export const lineOf = (eventType: string | undefined): TaskLine => (eventType === 'escalate' ? 'escalation' : 'work');
export const lineOfAction = (action: unknown): TaskLine => lineOf((action as { eventType?: string } | null)?.eventType);

/** Подпись причины в карточке, списке и журнале. */
export function archiveReasonText(reason: string, replacedByNumber?: number | null): string {
  switch (reason) {
    case 'replaced': return replacedByNumber ? `Заменена задачей #${replacedByNumber}` : 'Заменена новой задачей';
    case 'record_closed': return 'Запись закрыта — задача снята';
    case 'record_archived': return 'Запись в архиве — задача снята';
    case 'cleanup_duplicate': return 'Дубль по той же записи — убран очисткой';
    default: return 'Убрана порталом';
  }
}

export interface AutoArchiveItem {
  id: string;
  number: number;
  title: string;
  assigneeId: string | null;
  reason: ArchiveReason;
  replacedBy?: { id: string; number: number };
}

/**
 * Автозадачи в архив с причиной: пачками, журнал на каждую. Уже выполненные, архивные и удалённые не меняются.
 * actor — кто запустил очистку; null — портал по правилу. Назначенным — комментарий в ленте и уведомление.
 */
export async function archiveAutoTasks(tx: Db, items: readonly AutoArchiveItem[], by: { actor: Actor | null; via: 'automation' | 'cleanup' }): Promise<number> {
  const done: AutoArchiveItem[] = [];
  for (const part of chunks(items, 1000)) {
    const json = JSON.stringify(part.map((i) => ({ id: i.id, reason: i.reason, by: i.replacedBy?.id ?? null })));
    const rows = await tx.$queryRaw<{ id: string }[]>`
      UPDATE tasks AS t
         SET archived_at = now(), archive_reason = d.reason, replaced_by_id = d.by, version = t.version + 1, updated_at = now()
        FROM jsonb_to_recordset(${json}::jsonb) AS d(id uuid, reason text, by uuid)
       WHERE t.id = d.id AND t.completed_at IS NULL AND t.archived_at IS NULL AND t.deleted_at IS NULL
      RETURNING t.id::text`;
    const ok = new Set(rows.map((r) => r.id));
    done.push(...part.filter((i) => ok.has(i.id)));
  }
  if (!done.length) return 0;
  const text = (i: AutoArchiveItem) => archiveReasonText(i.reason, i.replacedBy?.number);
  await writeAudit(tx, done.map((i) => ({
    userId: by.actor?.id ?? null, ip: by.actor?.ip ?? null, action: 'task.archived', entity: 'task', entityId: i.id,
    diff: {
      summary: `Задача #${i.number} «${i.title}» отправлена в архив: ${text(i)}`,
      reason: i.reason,
      after: { reason: i.reason, via: by.via, ...(i.replacedBy ? { replacedById: i.replacedBy.id } : {}) },
    } as Prisma.InputJsonValue,
  })));
  const taken = done.filter((i) => i.assigneeId);
  await createManyChunked(taken.map((i) => ({ taskId: i.id, authorId: null, body: text(i) })), 3, (data) => tx.taskComment.createMany({ data }));
  await notifyAutoArchivedMany(tx, taken.map((i) => ({ task: i, assigneeId: i.assigneeId as string, body: text(i) })), by.actor?.id ?? null);
  return done.length;
}

/** Активные автозадачи записей, которыми распоряжается портал: в системной цепочке, не выполнены и не в архиве. */
export const activeAutoTaskWhere = {
  source: 'automation', completedAt: null, archivedAt: null, deletedAt: null, chain: { is: { kind: 'system', deletedAt: null } },
} satisfies Prisma.TaskWhereInput;

async function archiveTasksOfRecords(tx: Db, recordIds: readonly string[], reason: 'record_closed' | 'record_archived'): Promise<number> {
  const items: AutoArchiveItem[] = [];
  for (const ids of chunks([...new Set(recordIds)], 1000)) {
    const rows = await tx.task.findMany({
      where: { ...activeAutoTaskWhere, recordId: { in: ids } }, select: { id: true, number: true, title: true, assigneeId: true }, orderBy: { number: 'asc' },
    });
    items.push(...rows.map((t) => ({ ...t, reason })));
  }
  return archiveAutoTasks(tx, items, { actor: null, via: 'automation' });
}

/**
 * Правка записей закончена: у закрывшихся этой правкой (статус был открытый, стал закрывающий) автозадачи снимаются.
 * Записи, закрытые раньше, не трогаются — их задачи убирает только очистка с предпросмотром (auto-cleanup.ts).
 */
export async function onRecordsChanged(tx: Db, reg: RegisterDef, rows: readonly { id: string; before: Values; after: Values }[]): Promise<number> {
  const closed = rows.filter((r) => !isClosed(reg, r.before) && isClosed(reg, r.after)).map((r) => r.id);
  return closed.length ? archiveTasksOfRecords(tx, closed, 'record_closed') : 0;
}

/** Записи ушли в архив — их автозадачи снимаются. */
export async function onRecordsArchived(tx: Db, recordIds: readonly string[]): Promise<number> {
  return recordIds.length ? archiveTasksOfRecords(tx, recordIds, 'record_archived') : 0;
}
