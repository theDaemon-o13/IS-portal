// Разделы «Задач» (1.18.0): каждая задача — ровно в одном разделе, сумма разделов = все задачи в каждом виде.
// Данные вымышленные; каждый тест — в транзакции с откатом.
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { Prisma } from '../../generated/prisma/client.js';
import { addDaysIso, todayIso } from '../../lib/today.js';
import { actorFor, inTx, makeUser, must, type Tx } from '../../test/db.js';
import { makeRegister } from '../../test/registers-fixture.js';
import { boardContext, boardView, boardWhere, taskList, viewCounts, type BoardFilter } from './board.js';
import { vulnTaskGroups } from './auto-groups.js';
import { cleanupPreview } from './auto-cleanup.js';
import { systemDiscoverPreview } from './system-chain-discover.js';
import { myScopes, OPER_PLAN_KEY, PART_SCOPES } from './scope.js';

const d = (iso: string) => new Date(`${iso}T00:00:00Z`);

async function setup(tx: Tx) {
  const tag = `S${randomUUID().slice(0, 8)}`;
  const me = await makeUser(tx, ['ib_staff']);
  const items = await tx.catalogItem.findMany({ where: { catalogCode: { in: ['task_statuses', 'task_categories', 'task_priorities'] }, deletedAt: null } });
  const by = (code: string, key: string) => must(items.find((i) => i.catalogCode === code && i.systemKey === key), `${code}.${key}`).id;
  const oper = by('task_categories', OPER_PLAN_KEY);
  const plain = must(items.find((i) => i.catalogCode === 'task_categories' && i.systemKey === null)).id;
  const x = await makeRegister(tx);
  const vulns = await tx.register.findUniqueOrThrow({ where: { systemKey: 'vulns' } });
  const rule = (registerId: string, eventType: string) =>
    tx.registerAutomation.create({ data: { registerId, condition: { kind: 'overdue' }, action: { eventType, recipients: [] } } });
  const vWork = await rule(vulns.id, 'notify');
  const vEsc = await rule(vulns.id, 'escalate');
  const rWork = await rule(x.reg.id, 'notify');
  const today = todayIso();
  const add = (title: string, extra: Partial<Prisma.TaskUncheckedCreateInput> = {}) => tx.task.create({
    data: {
      title: `${tag} ${title}`, statusId: by('task_statuses', 'assigned'), priorityId: by('task_priorities', 'normal'), categoryId: plain,
      source: 'manual', assigneeId: me.id, dueDate: d(addDaysIso(today, -1)), ...extra,
    },
  });
  await add('ручная');
  await add('оперплан', { categoryId: oper });
  await add('письмо', { source: 'mail' });
  await add('письмо в оперплане', { source: 'mail', categoryId: oper });
  const mailing = await add('рассылка');
  await tx.awarenessLetter.create({ data: { title: 'Письмо', kind: 'planned', createdBy: me.id, taskId: mailing.id } });
  await add('уязвимость', { source: 'automation', automationId: vWork.id });
  await add('эскалация', { source: 'automation', automationId: vEsc.id });
  // Категория «Оперплан» автозадачу в «Задачи» не переносит.
  await add('реестр', { source: 'automation', automationId: rWork.id, categoryId: oper });
  await add('на моей проверке', { source: 'mail', assigneeId: null, reviewerId: me.id, statusId: by('task_statuses', 'review') });
  await add('без исполнителя', { assigneeId: null, statusId: by('task_statuses', 'new'), dueDate: null });
  const f = (extra: Partial<BoardFilter> = {}): BoardFilter => ({ archived: false, group: false, q: tag, me: me.id, ...extra });
  const titles = async (extra: Partial<BoardFilter>) =>
    (await taskList(tx, f(extra), { sort: 'number', dir: 'asc', limit: 100 })).items.map((t) => t.title.replace(`${tag} `, ''));
  return { me, f, titles, today, registerId: x.reg.id, vulnsId: vulns.id };
}

describe('разделы «Задач» (1.18.0)', () => {
  it('состав разделов; рассылка — не в «Задачах», письмо с категорией «Оперплан» — в них', () => inTx(async (tx) => {
    const s = await setup(tx);
    expect(await s.titles({ scope: 'work' })).toEqual(['ручная', 'оперплан', 'письмо в оперплане', 'без исполнителя']);
    expect(await s.titles({ scope: 'modules' })).toEqual(['письмо', 'рассылка', 'на моей проверке']);
    expect(await s.titles({ scope: 'vulns' })).toEqual(['уязвимость', 'эскалация']);
    expect(await s.titles({ scope: 'registers' })).toEqual(['реестр']);
    expect(await s.titles({ scope: 'vulns', view: 'escalations' })).toEqual(['эскалация']);
    expect(await s.titles({ scope: 'registers', registerId: s.registerId })).toEqual(['реестр']);
    expect(await s.titles({ scope: 'registers', registerId: s.vulnsId })).toEqual([]);
    expect(await s.titles({ scope: 'work', view: 'operplan' })).toEqual(['оперплан', 'письмо в оперплане']);
    // Без раздела — всё, как в 1.16.0.
    expect(await s.titles({})).toHaveLength(10);
    expect(await s.titles({ scope: 'all' })).toHaveLength(10);
  }));

  it('work + modules + vulns + registers = all в каждом виде — и на всех задачах базы, и в архиве', () => inTx(async (tx) => {
    const s = await setup(tx);
    const ctx = await boardContext(tx);
    const n = (f: BoardFilter) => tx.task.count({ where: boardWhere(f, s.today, ctx) });
    for (const base of [s.f(), s.f({ q: undefined }), s.f({ q: undefined, archived: true })]) {
      for (const view of [undefined, 'mine', 'unassigned', 'overdue', 'operplan'] as const) {
        const parts = await Promise.all(PART_SCOPES.map((scope) => n({ ...base, view, scope })));
        expect(parts.reduce((a, b) => a + b, 0), `вид ${view ?? 'все'}`).toBe(await n({ ...base, view, scope: 'all' }));
      }
    }
  }));

  it('«Жду проверки» в «Задачах» — по всем разделам, число равно списку', () => inTx(async (tx) => {
    const s = await setup(tx);
    const v = await viewCounts(tx, s.f({ scope: 'work' }), s.today, await boardContext(tx));
    expect(v).toMatchObject({ all: 4, mine: 3, unassigned: 1, review: 1, operplan: 2 });
    expect(await s.titles({ scope: 'work', view: 'review' })).toEqual(['на моей проверке']);
  }));

  it('чипы «Из разделов»: сумма = разделу; выбранный чип числа остальных не меняет; доска и список согласованы', () => inTx(async (tx) => {
    const s = await setup(tx);
    const q = { sort: 'number', dir: 'asc', limit: 100 } as const;
    const r = await taskList(tx, s.f({ scope: 'modules' }), q);
    expect(r.modules).toEqual([
      { module: 'mail', count: 2 }, { module: 'document', count: 0 }, { module: 'evidence', count: 0 }, { module: 'document_control', count: 0 }, { module: 'awareness', count: 1 },
    ]);
    const one = await taskList(tx, s.f({ scope: 'modules', module: 'awareness' }), q);
    expect([one.total, one.modules]).toEqual([1, r.modules]);
    expect((await taskList(tx, s.f({ scope: 'work' }), q)).modules).toEqual([]);
    const statuses = (await tx.catalogItem.findMany({ where: { catalogCode: 'task_statuses' } })).map((i) => i.id);
    const b = await boardView(tx, s.me.id, s.f({ scope: 'modules' }), statuses);
    expect([b.total, b.modules]).toEqual([3, r.modules]);
  }));

  it('«Ещё N ваших задач»: только мои открытые, по разделам', () => inTx(async (tx) => {
    const s = await setup(tx);
    const r = await myScopes(tx, s.me.id);
    expect(r.mine).toEqual({ work: 3, modules: 2, vulns: 2, registers: 1 });
    expect(r.operPlanCategoryId).not.toBeNull();
  }));

  it('ключа «Оперплан» нет: вид пуст, разделы по-прежнему дают все задачи', () => inTx(async (tx) => {
    const s = await setup(tx);
    await tx.catalogItem.updateMany({ where: { catalogCode: 'task_categories', systemKey: OPER_PLAN_KEY }, data: { systemKey: null } });
    expect(await s.titles({ view: 'operplan' })).toEqual([]);
    const parts = await Promise.all(PART_SCOPES.map(async (scope) => (await s.titles({ scope })).length));
    expect(parts.reduce((a, b) => a + b, 0)).toBe(10);
    expect((await myScopes(tx, s.me.id)).operPlanCategoryId).toBeNull();
  }));
});

describe('подгруппы автозадач «Уязвимостей» (1.18.0)', () => {
  it('главное число — записи, а не задачи; число задач подгруппы = списку с её фильтрами', () => inTx(async (tx) => {
    const s = await setup(tx);
    const admin = await makeUser(tx, ['super_admin']);
    const type = await tx.catalogItem.findFirstOrThrow({ where: { catalogCode: 'system_types', deletedAt: null } });
    const group = await tx.vulnGroup.create({ data: { name: `Группа ${randomUUID().slice(0, 6)}`, kind: 'service', createdBy: admin.id } });
    const node = await tx.vulnNode.create({ data: { groupId: group.id, systemTypeId: type.id, createdBy: admin.id } });
    const rec = async (n: number) => {
      const r = await tx.registerRecord.create({ data: { registerId: s.vulnsId, number: 900_000 + n, values: {}, searchText: '' } });
      await tx.vulnRecord.create({ data: { recordId: r.id, nodeId: node.id, keyNorm: `пакет ${n}` } });
      return r.id;
    };
    const [a, b] = [await rec(1), await rec(2)];
    const tasks = await tx.task.findMany({ where: { source: 'automation', automation: { registerId: s.vulnsId }, assigneeId: s.me.id }, orderBy: { number: 'asc' } });
    const [work, esc] = [must(tasks[0]), must(tasks[1])];
    await tx.task.update({ where: { id: work.id }, data: { recordId: a } });
    await tx.task.update({ where: { id: esc.id }, data: { recordId: a } });
    await tx.task.create({
      data: {
        title: 'Вторая запись', source: 'automation', automationId: work.automationId, recordId: b, statusId: work.statusId, priorityId: work.priorityId, categoryId: work.categoryId, dueDate: work.dueDate,
      },
    });
    const g = must((await vulnTaskGroups(tx)).groups.find((x) => x.groupId === group.id));
    expect(g).toMatchObject({ records: 2, tasks: 3, unassigned: 1, overdue: 3 });
    expect(g.items.map((i) => [i.node, i.escalation, i.records, i.tasks])).toEqual([[type.value, true, 1, 1], [type.value, false, 2, 2]]);
    for (const i of g.items) {
      expect((await taskList(tx, s.f({ q: undefined, scope: 'vulns', nodeId: node.id, automationId: i.automationId }), { sort: 'number', dir: 'asc', limit: 50 })).total).toBe(i.tasks);
    }
  }));

  it('сборка цепочек и очистка: «Уязвимости» и остальные реестры вместе дают то же, что без разделения', () => inTx(async (tx) => {
    await setup(tx);
    const actor = await actorFor(tx, (await makeUser(tx, ['ib_staff', 'ib_head'])).id);
    const [all, v, r] = [await systemDiscoverPreview(tx, actor), await systemDiscoverPreview(tx, actor, 'vuln_group'), await systemDiscoverPreview(tx, actor, 'register')];
    expect(v.tasks + r.tasks).toBe(all.tasks);
    expect(v.unknownTotal + r.unknownTotal).toBe(all.unknownTotal);
    expect(r.groups.every((g) => g.sourceType === 'register') && v.groups.every((g) => g.sourceType === 'vuln_group')).toBe(true);
    const c = [await cleanupPreview(tx, actor), await cleanupPreview(tx, actor, 'vuln_group'), await cleanupPreview(tx, actor, 'register')].map((x) => x.active);
    expect(must(c[1]) + must(c[2])).toBe(must(c[0]));
  }));
});
