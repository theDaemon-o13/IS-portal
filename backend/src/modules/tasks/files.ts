// Файлы задач и комментариев (1.17.0, ADR-0057). Загрузка — общий модуль files (POST /files), здесь только связь
// task_files: приложить, показать, снять (мягко, один раз — триггер). Правила — раздел 3.7 CLAUDE.md: до 25 МБ,
// тип по содержимому; .eml и .msg не принимаются.
import type { Prisma } from '../../generated/prisma/client.js';
import { withTx, type Db } from '../../lib/db.js';
import { AppError, badRequest, conflict, notFound } from '../../lib/errors.js';
import { claimFiles, deleteIfUnreferenced, fileDto, withUploader } from '../files/links.js';
import { auditSettings, type Actor } from '../settings/common.js';
import type { TaskActor } from './flow.js';

export const TASK_FILES_MAX = 50;
export const TASK_FILES_AT_ONCE = 10;

const include = { file: { include: withUploader }, adder: { select: { id: true, fullName: true } } } as const;
type LinkRow = Prisma.TaskFileGetPayload<{ include: typeof include }>;
interface TaskHead { assigneeId: string | null; createdBy: string | null; archivedAt: Date | null }

/** Снимает загрузивший, исполнитель, автор задачи и держатель tasks.assign; у задачи в архиве — никто. */
const canRemove = (actor: TaskActor, t: TaskHead, link: { createdBy: string }) => t.archivedAt === null
  && (link.createdBy === actor.id || t.assigneeId === actor.id || t.createdBy === actor.id || actor.perms.has('tasks.assign'));

const toDto = (l: LinkRow, removable: boolean) => ({
  id: l.id, file: fileDto(l.file), commentId: l.commentId, addedBy: l.adder, addedAt: l.createdAt.toISOString(), canRemove: removable,
});
export type TaskFileDto = ReturnType<typeof toDto>;

const ORDER = [{ createdAt: 'asc' as const }, { id: 'asc' as const }];

/**
 * Приложить загруженные файлы к задаче (и к её комментарию). Строка задачи блокируется: предел в 50 файлов не обойти
 * двумя одновременными запросами. log: false — запись журнала делает вызывающий (создание задачи, комментарий).
 */
export async function attachTx(
  tx: Db, actor: Actor, taskId: string, fileIds: readonly string[], opts: { commentId?: string; log?: boolean } = {},
): Promise<{ id: string; name: string; sha256: string }[]> {
  const ids = [...new Set(fileIds)];
  if (!ids.length) return [];
  if (ids.length > TASK_FILES_AT_ONCE) throw badRequest('TOO_MANY_FILES', `За один раз — не больше ${TASK_FILES_AT_ONCE} файлов`);
  const [t] = await tx.$queryRaw<{ number: number; archived_at: Date | null }[]>`
    SELECT number, archived_at FROM tasks WHERE id = ${taskId}::uuid AND deleted_at IS NULL FOR UPDATE`;
  if (!t) throw notFound('Задача');
  if (t.archived_at) throw conflict('TASK_ARCHIVED', `Задача #${t.number} в архиве. Верните её на доску, чтобы приложить файл`);
  const files = await claimFiles(tx, actor.id, ids);
  const has = new Set((await tx.taskFile.findMany({ where: { taskId, removedAt: null }, select: { fileId: true } })).map((l) => l.fileId));
  const again = files.find((f) => has.has(f.id));
  if (again) throw conflict('FILE_ALREADY_ATTACHED', `Файл «${again.originalName}» уже приложен к задаче`);
  if (has.size + files.length > TASK_FILES_MAX) throw conflict('TASK_FILES_LIMIT', `У задачи не больше ${TASK_FILES_MAX} файлов: сейчас ${has.size}`);
  const base = Date.now();
  await tx.taskFile.createMany({
    data: files.map((f, i) => ({ taskId, fileId: f.id, commentId: opts.commentId ?? null, createdBy: actor.id, createdAt: new Date(base + i) })),
  });
  const brief = files.map((f) => ({ id: f.id, name: f.originalName, sha256: f.sha256 }));
  if (opts.log !== false) {
    await auditSettings(tx, actor, {
      action: 'task.files_added', entity: 'task', entityId: taskId,
      summary: `Задача #${t.number}: ${files.length > 1 ? 'приложены файлы' : 'приложен файл'} ${files.map((f) => `«${f.originalName}»`).join(', ')}`,
      after: { files: brief },
    });
  }
  return brief;
}

async function head(db: Db, taskId: string) {
  const t = await db.task.findFirst({ where: { id: taskId, deletedAt: null }, select: { number: true, assigneeId: true, createdBy: true, archivedAt: true } });
  if (!t) throw notFound('Задача');
  return t;
}

export async function listTaskFiles(db: Db, actor: TaskActor, taskId: string): Promise<TaskFileDto[]> {
  const t = await head(db, taskId);
  const rows = await db.taskFile.findMany({ where: { taskId, removedAt: null }, include, orderBy: ORDER });
  return rows.map((l) => toDto(l, canRemove(actor, t, l)));
}

export async function addTaskFiles(db: Db, actor: TaskActor, taskId: string, fileIds: readonly string[]): Promise<TaskFileDto[]> {
  if (!fileIds.length) throw badRequest('NO_FILE', 'Выберите файл');
  return withTx(db, async (tx) => {
    await attachTx(tx, actor, taskId, fileIds);
    return listTaskFiles(tx, actor, taskId);
  });
}

export async function removeTaskFile(db: Db, actor: TaskActor, taskId: string, linkId: string): Promise<TaskFileDto[]> {
  return withTx(db, async (tx) => {
    const t = await head(tx, taskId);
    if (t.archivedAt) throw conflict('TASK_ARCHIVED', `Задача #${t.number} в архиве. Верните её на доску, чтобы убрать файл`);
    const link = await tx.taskFile.findFirst({ where: { id: linkId, taskId }, include });
    if (!link) throw notFound('Файл задачи');
    if (!canRemove(actor, t, link)) {
      throw new AppError(403, 'FORBIDDEN', 'Убрать файл может тот, кто его приложил, исполнитель, автор задачи или пользователь с правом «Задачи: постановка другим»');
    }
    const res = await tx.taskFile.updateMany({ where: { id: linkId, removedAt: null }, data: { removedAt: new Date(), removedBy: actor.id } });
    if (!res.count) throw conflict('FILE_REMOVED', 'Файл уже убрали. Обновите карточку');
    const gone = await deleteIfUnreferenced(tx, actor, link.fileId, `убран из задачи #${t.number}`);
    await auditSettings(tx, actor, {
      action: 'task.file_removed', entity: 'task', entityId: taskId,
      summary: `Задача #${t.number}: убран файл «${link.file.originalName}»`,
      after: { fileId: link.fileId, name: link.file.originalName, sha256: link.file.sha256, fileDeleted: gone },
    });
    return listTaskFiles(tx, actor, taskId);
  });
}

/** Файлы комментариев задачи: id комментария → файлы. */
export async function filesOfComments(db: Db, taskId: string): Promise<Map<string, { linkId: string; file: ReturnType<typeof fileDto> }[]>> {
  const rows = await db.taskFile.findMany({ where: { taskId, removedAt: null, commentId: { not: null } }, include: { file: { include: withUploader } }, orderBy: ORDER });
  const out = new Map<string, { linkId: string; file: ReturnType<typeof fileDto> }[]>();
  for (const l of rows) out.set(l.commentId as string, [...(out.get(l.commentId as string) ?? []), { linkId: l.id, file: fileDto(l.file) }]);
  return out;
}
