// Доска на 4 000 задач (1.15.1): числа на чипах, в заголовках колонок и на карточках системных цепочек считает сервер
// по всем задачам; колонка отдаёт порцию и курсор; поиск — на сервере. Данные вымышленные; тест — в транзакции с откатом.
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { Prisma } from '../../generated/prisma/client.js';
import { actorFor, inTxLong, makeUser, type Tx } from '../../test/db.js';
import { boardColumnPage, boardView, COLUMN_PAGE, type BoardFilter } from './board.js';
import * as svc from './service.js';

const DAY = 86_400_000;
const today = new Date(new Date().toISOString().slice(0, 10) + 'T00:00:00Z').getTime();
const date = (days: number) => new Date(today + days * DAY);

async function catalog(tx: Tx, code: string) {
  return tx.catalogItem.findMany({ where: { catalogCode: code, archivedAt: null, deletedAt: null }, orderBy: { sortOrder: 'asc' } });
}

/**
 * 3 760 автозадач реестров в пяти системных цепочках («Уязвимости · Группа 1…5», в одной — 392 задачи Backlog, все
 * просрочены и не назначены), 240 ручных задач по категориям и колонкам. Как на проде: «Реестр 3 760», а BOARD_LIMIT = 500.
 */
async function synthetic(tx: Tx) {
  const user = await makeUser(tx, ['ib_staff']);
  const statuses = await catalog(tx, 'task_statuses');
  const st = (k: string) => statuses.find((s) => s.systemKey === k)?.id as string;
  const cats = await catalog(tx, 'task_categories');
  const register = cats.find((c) => c.systemKey === 'register')?.id as string;
  const manualCats = cats.filter((c) => c.systemKey !== 'register').map((c) => c.id);
  const priorityId = (await catalog(tx, 'task_priorities'))[0]?.id as string;
  const sizes = [392, 104, 1500, 1000, 764];
  const chains: { id: string; title: string }[] = [];
  for (const [i] of sizes.entries()) {
    chains.push(await tx.taskChain.create({
      data: { title: `Уязвимости · Группа ${i + 1} ${randomUUID().slice(0, 6)}`, titleKey: `syn-${randomUUID()}`, kind: 'system', sourceType: 'vuln_group', sourceId: randomUUID(), createdBy: user.id },
    }));
  }
  const rows: Prisma.TaskCreateManyInput[] = [];
  sizes.forEach((n, ci) => {
    for (let k = 0; k < n; k++) {
      const backlogOnly = ci === 0;
      const statusKey = backlogOnly ? 'new' : (['new', 'new', 'new', 'assigned', 'work', 'done'] as const)[k % 6] ?? 'new';
      rows.push({
        title: `CVE-2099-${String(10000 + ci * 2000 + k).padStart(5, '0')} пакет-${k}`, statusId: st(statusKey), priorityId, categoryId: register,
        // Доске источник не важен: настоящая автозадача требует записи и правила (tasks_automation_check).
        source: 'manual', chainId: chains[ci]?.id, dueDate: date(backlogOnly ? -5 - (k % 30) : (k % 60) - 20),
        assigneeId: statusKey === 'new' ? null : user.id, completedAt: statusKey === 'done' ? date(-1) : null,
      });
    }
  });
  for (let k = 0; k < 240; k++) {
    const statusKey = (['new', 'assigned', 'work', 'review', 'done'] as const)[k % 5] ?? 'new';
    rows.push({
      title: k === 239 ? 'Проверить права Пробного Г. в АБС' : `Ручная задача ${k}`, statusId: st(statusKey), priorityId, categoryId: manualCats[k % manualCats.length] as string,
      source: k % 3 === 0 ? 'mail' : 'manual', dueDate: k === 239 ? date(400) : date((k % 40) - 10), createdBy: user.id,
      assigneeId: statusKey === 'new' ? null : user.id, completedAt: statusKey === 'done' ? date(-2) : null,
    });
  }
  await tx.task.createMany({ data: rows });
  return { user, statusIds: statuses.map((s) => s.id), st, register, chains, manualCats };
}

const sumColumns = (v: Awaited<ReturnType<typeof boardView>>) => v.columns.reduce((s, c) => s + c.total, 0);

describe('доска на 4 000 задач (1.15.1)', () => {
  it('прежняя выдача: чип «Реестр» — по всем задачам, карточек — первые 500; новая доска: чип = сумме колонок при каждом фильтре', () =>
    inTxLong(async (tx) => {
      const x = await synthetic(tx);
      // Причина: GET /tasks отдаёт BOARD_LIMIT карточек, а чипы — groupBy по всем задачам; колонки считались по карточкам.
      const old = await svc.listTasks(tx, { archived: false, limit: svc.BOARD_LIMIT });
      const chipRegister = old.categories.find((c) => c.categoryId === x.register)?.count ?? 0;
      expect(chipRegister).toBeGreaterThanOrEqual(3760);
      expect(old.items.length).toBe(svc.BOARD_LIMIT);
      expect(old.total).toBeGreaterThan(old.items.length);

      for (const group of [false, true]) {
        const all: BoardFilter = { archived: false, group };
        const v = await boardView(tx, x.user.id, all, x.statusIds);
        // «Все» = сумма чипов категорий = сумма колонок.
        expect(sumColumns(v)).toBe(v.categories.reduce((s, c) => s + c.count, 0));
        for (const c of v.categories) {
          const f = await boardView(tx, x.user.id, { ...all, categoryId: c.categoryId }, x.statusIds);
          expect(sumColumns(f), `категория ${c.categoryId}, группировка ${group}`).toBe(c.count);
        }
        for (const a of v.automations) {
          const f = await boardView(tx, x.user.id, { ...all, automationId: a.automationId }, x.statusIds);
          expect(sumColumns(f)).toBe(a.count);
        }
      }
      const reg = await boardView(tx, x.user.id, { archived: false, group: false, categoryId: x.register }, x.statusIds);
      expect(sumColumns(reg)).toBe(chipRegister);
      // Просроченные: чип категорий тоже по просроченным.
      const od = await boardView(tx, x.user.id, { archived: false, group: true, overdue: true }, x.statusIds);
      expect(sumColumns(od)).toBe(od.categories.reduce((s, c) => s + c.count, 0));
      expect(od.columns.find((c) => c.statusId === x.st('done'))?.total).toBe(0);
    }));

  it('карточки системных цепочек — по всем задачам колонки; карточки колонки — порциями с курсором, заголовок — полное число', () =>
    inTxLong(async (tx) => {
      const x = await synthetic(tx);
      const actor = await actorFor(tx, x.user.id);
      const f: BoardFilter = { archived: false, group: true };
      const v = await boardView(tx, actor.id, f, x.statusIds);
      const backlog = v.columns.find((c) => c.statusId === x.st('new'));
      const big = backlog?.systemChains.find((c) => c.chain.id === x.chains[0]?.id);
      expect(big).toMatchObject({ count: 392, unassigned: 392, overdue: 392, takeable: 392 });
      expect(big?.nearestDue).toBe(date(-34).toISOString().slice(0, 10));
      for (const col of v.columns) {
        // Колонка = карточки системных цепочек + остальные карточки (все порции).
        let standalone = 0;
        let cursor: string | undefined;
        do {
          const p = await boardColumnPage(tx, f, col.statusId, cursor, 200);
          standalone += p.items.length;
          cursor = p.nextCursor ?? undefined;
        } while (cursor);
        expect(col.systemChains.reduce((s, c) => s + c.count, 0) + standalone).toBe(col.total);
        expect(col.items.length).toBeLessThanOrEqual(COLUMN_PAGE);
      }
      // Без группировки — задачи цепочек обычными карточками: первая порция и курсор.
      const flat = await boardView(tx, actor.id, { archived: false, group: false }, x.statusIds);
      const flatBacklog = flat.columns.find((c) => c.statusId === x.st('new'));
      expect(flatBacklog?.items.length).toBe(COLUMN_PAGE);
      expect(flatBacklog?.nextCursor).toBe(String(COLUMN_PAGE));
      expect(flatBacklog?.systemChains).toEqual([]);
      // «Загрузка сотрудников» — по всем открытым задачам, а не по загруженным.
      const open = await tx.task.count({ where: { deletedAt: null, archivedAt: null, completedAt: null, assigneeId: x.user.id } });
      expect(flat.workload.find((w) => w.userId === x.user.id)?.count).toBe(open);
    }));

  it('поиск — на сервере: задача вне первой порции находится по номеру, названию и названию цепочки; «ё» = «е»', () =>
    inTxLong(async (tx) => {
      const x = await synthetic(tx);
      const far = await tx.task.findFirstOrThrow({ where: { title: 'Проверить права Пробного Г. в АБС' } });
      const page = await svc.listTasks(tx, { archived: false, limit: svc.BOARD_LIMIT });
      expect(page.items.some((t) => t.id === far.id)).toBe(false);
      const found = async (q: string) => {
        const v = await boardView(tx, x.user.id, { archived: false, group: false, q }, x.statusIds);
        return { total: sumColumns(v), ids: v.columns.flatMap((c) => c.items.map((t) => t.id)) };
      };
      expect((await found(`#${far.number}`)).ids).toContain(far.id);
      expect((await found('пробного г. в абс')).ids).toEqual([far.id]);
      expect((await found(x.chains[1]?.title as string)).total).toBe(104);
      // «ё» = «е»: название с «ё» находится запросом с «е».
      await tx.task.update({ where: { id: far.id }, data: { title: 'Проверить учётку Пробного Г.' } });
      expect((await found('учетку пробного')).ids).toEqual([far.id]);
    }));

  it('системная цепочка без активных задач на сгруппированной доске не видна — ни карточкой, ни в числах', () =>
    inTxLong(async (tx) => {
      const x = await synthetic(tx);
      const chain = x.chains[1];
      await tx.task.updateMany({ where: { chainId: chain?.id }, data: { completedAt: date(-1), statusId: x.st('done') } });
      const v = await boardView(tx, x.user.id, { archived: false, group: true }, x.statusIds);
      expect(v.columns.flatMap((c) => c.systemChains).some((c) => c.chain.id === chain?.id)).toBe(false);
      expect(sumColumns(v)).toBe(v.categories.reduce((s, c) => s + c.count, 0));
      const flat = await boardView(tx, x.user.id, { archived: false, group: false }, x.statusIds);
      expect(sumColumns(flat) - sumColumns(v)).toBe(104);
    }));
});
