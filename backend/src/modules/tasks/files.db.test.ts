// Файлы в задачах (1.17.0, ADR-0057): приложить, показать, снять, пределы, архив, выдача, часовая очистка и права
// роли приложения на task_files. Данные — вымышленные; каждый тест в транзакции с откатом.
import { describe, expect, it } from 'vitest';
import { buildApp } from '../../app.js';
import { argon2Hasher } from '../../lib/passwords.js';
import { TEST_PORTAL_URL, TEST_SECRET } from '../../test/helpers.js';
import { actorFor, expectCode, inTx, makeFileRow, makeUser, must, type Tx } from '../../test/db.js';
import { prismaAuditWriter } from '../audit/audit.js';
import { prismaAuthRepository } from '../auth/repository.prisma.js';
import { sweepOrphanFiles } from '../files/links.js';
import { fileRefs } from '../files/service.js';
import * as files from './files.js';
import * as svc from './service.js';

async function setup(tx: Tx) {
  const author = await actorFor(tx, (await makeUser(tx, ['ib_staff'])).id);
  const other = await actorFor(tx, (await makeUser(tx, ['ib_staff'])).id);
  const category = await tx.catalogItem.findFirstOrThrow({ where: { catalogCode: 'task_categories', systemKey: 'register' } });
  const create = (fileIds?: string[]) => svc.createTask(tx, author, { title: 'Задача с файлами', categoryId: category.id, fileIds });
  const upload = async (by: { id: string }, n = 1, name = 'Файл') =>
    Promise.all(Array.from({ length: n }, (_, i) => makeFileRow(tx, by.id, { name: `${name} ${i + 1}.pdf` }))).then((r) => r.map((f) => f.id));
  return { author, other, create, upload };
}

/** Запрос, который БД должна отвергнуть, — в точке сохранения, чтобы транзакция теста жила дальше. */
async function rejected(tx: Tx, run: () => Promise<unknown>, pattern: RegExp) {
  await tx.$executeRaw`SAVEPOINT forbidden`;
  await expect(run()).rejects.toThrow(pattern);
  await tx.$executeRaw`ROLLBACK TO SAVEPOINT forbidden`;
}

describe('файлы задачи', () => {
  it('при создании, в карточке и в комментарии: счётчик, список, журнал; комментарий только из файла', () =>
    inTx(async (tx) => {
      const s = await setup(tx);
      const t = await s.create(await s.upload(s.author, 2, 'При создании'));
      expect(t.fileCount).toBe(2);
      await files.addTaskFiles(tx, s.other, t.id, await s.upload(s.other, 1, 'Позже'));
      const c = await svc.addComment(tx, s.other, t.id, '', await s.upload(s.other, 1, 'В комментарии'));
      expect(c).toMatchObject({ body: 'Приложен файл', files: [{ file: { name: 'В комментарии 1.pdf' } }] });
      const list = await files.listTaskFiles(tx, s.author, t.id);
      expect(list.map((l) => l.file.name)).toEqual(['При создании 1.pdf', 'При создании 2.pdf', 'Позже 1.pdf', 'В комментарии 1.pdf']);
      expect(list.at(-1)?.commentId).toBe(c.id);
      expect((await svc.listComments(tx, t.id)).at(-1)?.files).toHaveLength(1);
      expect((await svc.getTask(tx, t.id)).fileCount).toBe(4);
      expect((await svc.taskHistory(tx, t.id)).map((h) => h.summary).join('\n')).toContain('приложен файл «Позже 1.pdf»');
      await expectCode(svc.addComment(tx, s.other, t.id, ' '), 'EMPTY_COMMENT');
    }));

  it('снять: приложивший, исполнитель, автор, tasks.assign; прочие — 403; второй раз — 409; файл без ссылок помечен удалённым', () =>
    inTx(async (tx) => {
      const s = await setup(tx);
      const t = await s.create(await s.upload(s.author));
      const link = must((await files.listTaskFiles(tx, s.other, t.id))[0]);
      expect(link.canRemove).toBe(false);
      await expectCode(files.removeTaskFile(tx, s.other, t.id, link.id), 'FORBIDDEN');
      const chief = await actorFor(tx, (await makeUser(tx, ['ib_staff', 'ib_head'])).id);
      expect((await files.listTaskFiles(tx, chief, t.id))[0]?.canRemove).toBe(chief.perms.has('tasks.assign'));
      expect(await files.removeTaskFile(tx, s.author, t.id, link.id)).toEqual([]);
      await expectCode(files.removeTaskFile(tx, s.author, t.id, link.id), 'FILE_REMOVED');
      expect(await tx.file.findUnique({ where: { id: link.file.id } })).toMatchObject({ deletedAt: expect.any(Date) });
      expect(await tx.taskFile.findUnique({ where: { id: link.id } })).toMatchObject({ removedBy: s.author.id });
    }));

  it('пределы: 10 за раз, 50 у задачи, чужой файл, повтор; задача в архиве — 409 и на приложить, и на снять', () =>
    inTx(async (tx) => {
      const s = await setup(tx);
      const t = await s.create();
      await expectCode(files.addTaskFiles(tx, s.author, t.id, await s.upload(s.author, 11)), 'TOO_MANY_FILES');
      await expectCode(files.addTaskFiles(tx, s.author, t.id, await s.upload(s.other)), 'FILE_NOT_YOURS');
      for (let i = 0; i < 5; i++) await files.addTaskFiles(tx, s.author, t.id, await s.upload(s.author, 10));
      await expectCode(files.addTaskFiles(tx, s.author, t.id, await s.upload(s.author)), 'TASK_FILES_LIMIT');
      const first = must((await files.listTaskFiles(tx, s.author, t.id))[0]);
      await expectCode(files.addTaskFiles(tx, s.author, t.id, [first.file.id]), 'FILE_ALREADY_ATTACHED');
      await svc.setTaskArchived(tx, s.author, t.id, t.version, true);
      await expectCode(files.addTaskFiles(tx, s.author, t.id, await s.upload(s.author)), 'TASK_ARCHIVED');
      await expectCode(files.removeTaskFile(tx, s.author, t.id, first.id), 'TASK_ARCHIVED');
      const seen = await files.listTaskFiles(tx, s.author, t.id);
      expect(seen).toHaveLength(50);
      expect(seen.every((l) => !l.canRemove)).toBe(true);
    }));

  it('часовая очистка приложенный файл не трогает, непривязанный — помечает; снятый в другой задаче остаётся целым', () =>
    inTx(async (tx) => {
      const s = await setup(tx);
      const [kept, lost] = await s.upload(s.author, 2);
      const a = await s.create([must(kept)]);
      const b = await s.create([must(kept)]);
      await sweepOrphanFiles(tx, new Date(Date.now() + 25 * 3_600_000));
      const state = async (id: string) => (await tx.file.findUniqueOrThrow({ where: { id } })).deletedAt;
      expect(await state(must(kept))).toBeNull();
      expect(await state(must(lost))).not.toBeNull();
      await files.removeTaskFile(tx, s.author, a.id, must((await files.listTaskFiles(tx, s.author, a.id))[0]).id);
      expect(await state(must(kept))).toBeNull();
      expect(await fileRefs(tx, must(kept))).toEqual([{ kind: 'task', id: b.id, label: `Задача #${b.number} «Задача с файлами»` }]);
      await svc.deleteTask(tx, s.author, b.id, b.version);
      expect(await fileRefs(tx, must(kept))).toEqual([]);
    }));

  it('роль приложения: читает, добавляет, снимает один раз; удалить, очистить, изменить или вернуть связь — нельзя', () =>
    inTx(async (tx) => {
      const s = await setup(tx);
      const [f, gone] = await s.upload(s.author, 2);
      const t = await s.create([must(f)]);
      const link = must(await tx.taskFile.findFirst({ where: { taskId: t.id } }));
      const [role] = await tx.$queryRaw<{ member: boolean; owner: boolean; rights: string }[]>`
        SELECT pg_has_role(current_user, 'ibportal_app', 'MEMBER') AS member,
               (SELECT tableowner = current_user FROM pg_tables WHERE tablename = 'task_files') AS owner,
               (SELECT string_agg(p, ',' ORDER BY p) FROM unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE']) p
                 WHERE has_table_privilege(current_user, 'task_files', p)) AS rights`;
      expect(role).toEqual({ member: true, owner: false, rights: 'INSERT,SELECT,UPDATE' });
      await rejected(tx, () => tx.$executeRaw`DELETE FROM task_files WHERE id = ${link.id}::uuid`, /permission denied/);
      await rejected(tx, () => tx.$executeRaw`TRUNCATE task_files`, /permission denied/);
      await rejected(tx, () => tx.$executeRaw`UPDATE task_files SET created_at = now() WHERE id = ${link.id}::uuid`, /task_files/);
      await rejected(tx, () => tx.$executeRaw`UPDATE task_files SET removed_at = now() WHERE id = ${link.id}::uuid`, /task_files_removed_check/);
      await tx.taskFile.update({ where: { id: link.id }, data: { removedAt: new Date(), removedBy: s.author.id } });
      await rejected(tx, () => tx.$executeRaw`UPDATE task_files SET removed_at = NULL, removed_by = NULL WHERE id = ${link.id}::uuid`, /task_files/);
      // Файл, помеченный удалённым, не приложить и в обход сервиса.
      await tx.file.update({ where: { id: must(gone) }, data: { deletedAt: new Date() } });
      await rejected(tx, () => tx.taskFile.create({ data: { taskId: t.id, fileId: must(gone), createdBy: s.author.id } }), /файл удалён/);
      await rejected(tx, () => tx.$executeRaw`UPDATE tasks SET archive_reason = 'replaced' WHERE id = ${t.id}::uuid`, /tasks_replaced_check/);
      await rejected(tx, () => tx.$executeRaw`UPDATE tasks SET replaced_by_id = id WHERE id = ${t.id}::uuid`, /tasks_replaced_check/);
    }));

  it('по HTTP: приложить, показать, снять — ib.work; «Читателю документов» — 403', () =>
    inTx(async (tx) => {
      const s = await setup(tx);
      const PASSWORD = 'Task-Files-Http-2026';
      const passwordHash = await argon2Hasher.hash(PASSWORD);
      const staff = await makeUser(tx, ['ib_staff'], { passwordHash });
      const reader = await makeUser(tx, ['doc_reader'], { passwordHash });
      const app = await buildApp({ db: tx, repo: prismaAuthRepository(tx), audit: prismaAuditWriter(tx), hasher: argon2Hasher, sessionSecret: TEST_SECRET, portalUrl: TEST_PORTAL_URL });
      const login = async (l: string) => {
        const res = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { login: l, password: PASSWORD } });
        return { cookie: `ib_session=${res.cookies.find((c) => c.name === 'ib_session')?.value}` };
      };
      const t = await s.create();
      const url = `/api/v1/tasks/${t.id}/files`;
      const headers = await login(staff.login);
      const added = await app.inject({ method: 'POST', url, headers, payload: { fileIds: await s.upload(staff) } });
      expect(added.statusCode).toBe(201);
      const link = added.json().items[0];
      expect(link).toMatchObject({ canRemove: true, addedBy: { id: staff.id }, file: { size: 1024 } });
      expect((await app.inject({ url: `/api/v1/files/${link.file.id}`, headers })).json().refs).toEqual([{ kind: 'task', id: t.id, label: `Задача #${t.number} «Задача с файлами»` }]);
      const outsider = await login(reader.login);
      expect((await app.inject({ url, headers: outsider })).statusCode).toBe(403);
      expect((await app.inject({ url: `/api/v1/files/${link.file.id}`, headers: outsider })).statusCode).toBe(404);
      expect((await app.inject({ method: 'POST', url: `${url}/${link.id}/remove`, headers })).json()).toEqual({ items: [] });
    }));
});
