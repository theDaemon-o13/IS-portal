// Очистка автозадач реестров (1.17.0, ADR-0057): предпросмотр = результат, взятые и эскалации целы, повтор — ноль,
// изменилось — 409. Данные — вымышленные; каждый тест в транзакции с откатом.
import { describe, expect, it } from 'vitest';
import { actorFor, expectCode, inTx, makeUser, must, type Tx } from '../../test/db.js';
import { makeRegister } from '../../test/registers-fixture.js';
import { createRule } from '../automations/service.js';
import * as records from '../registers/records.service.js';
import { cleanupApply, cleanupPreview } from './auto-cleanup.js';
import { ensureSystemChain } from './system-chains.js';
import * as svc from './service.js';

/** Накопленное до 1.17.0: задачи нескольких правил по одной записи, задачи закрытых и архивных записей. */
async function legacy(tx: Tx) {
  const x = await makeRegister(tx);
  const user = await makeUser(tx, ['ib_staff'], { fullName: 'Очистка Исполнитель' });
  const rule = (eventType: 'remind' | 'notify' | 'escalate', workdays: number) => createRule(tx, x.actor, x.reg.id, {
    condition: { kind: 'overdue', fieldId: x.f.due, workdays }, action: { eventType, recipients: [{ kind: 'user', userId: user.id }] },
  });
  const [remind, notify, escalate] = [await rule('remind', 1), await rule('notify', 2), await rule('escalate', 10)];
  const chain = await ensureSystemChain(tx, { type: 'register', id: x.reg.id, name: x.reg.name });
  const item = async (catalogCode: string, systemKey: string) => (await tx.catalogItem.findFirstOrThrow({ where: { catalogCode, systemKey } })).id;
  const ids = { statusId: await item('task_statuses', 'new'), priorityId: await item('task_priorities', 'normal'), categoryId: await item('task_categories', 'register') };
  const rec = (status: string) => records.createRecord(tx, x.actor, x.reg.id, { values: { [x.f.title]: `Запись ${status}`, [x.f.status]: x.opt('status', status) } });
  const task = (recordId: string, automationId: string, due: string, extra: { assigneeId?: string; chainId?: null } = {}) =>
    tx.task.create({ data: { ...ids, title: 'Автозадача', source: 'automation', recordId, automationId, dueDate: new Date(due), chainId: chain.id, ...extra } });
  const open = await rec('В работе');
  const closed = await rec('Закрыт');
  const archived = await rec('В работе');
  await tx.registerRecord.update({ where: { id: archived.id }, data: { archivedAt: new Date() } });
  const t = {
    far: await task(open.id, remind.id, '2026-12-01'),
    near: await task(open.id, notify.id, '2026-11-20'),
    escalation: await task(open.id, escalate.id, '2026-12-05'),
    closedFree: await task(closed.id, notify.id, '2026-11-01'),
    closedEscalation: await task(closed.id, escalate.id, '2026-11-01'),
    closedTaken: await task(closed.id, remind.id, '2026-11-01', { assigneeId: user.id }),
    archivedFree: await task(archived.id, notify.id, '2026-11-01'),
    unchained: await task(closed.id, notify.id, '2026-11-01', { assigneeId: x.actor.id, chainId: null }),
  };
  const mine = (p: Awaited<ReturnType<typeof cleanupPreview>>) => must(p.chains.find((c) => c.chain.id === chain.id));
  return { x, chain, t, open, mine };
}

describe('очистка автозадач реестров', () => {
  it('предпросмотр совпадает с результатом; взятые, эскалация по открытой записи и задачи вне цепочки целы; повтор — ноль', () =>
    inTx(async (tx) => {
      const s = await legacy(tx);
      const p = await cleanupPreview(tx, s.x.actor);
      const c = s.mine(p);
      expect(c).toMatchObject({ active: 7, recordClosed: 2, recordArchived: 1, duplicates: 1, remain: 3, taken: 1 });
      expect(p.taken).toContainEqual(expect.objectContaining({ id: s.t.closedTaken.id, assignee: 'Очистка Исполнитель', recordState: 'closed' }));
      const expected = [{ chainId: s.chain.id, fingerprint: c.fingerprint }];
      await expectCode(cleanupApply(tx, s.x.actor, { expected, confirm: 3 }), 'CONFIRM_NUMBER');
      expect(await cleanupApply(tx, s.x.actor, { expected, confirm: 4 })).toEqual({ archived: 4, recordClosed: 2, recordArchived: 1, duplicates: 1 });
      const reason = async (id: string) => (await tx.task.findUniqueOrThrow({ where: { id } })).archiveReason;
      expect(await reason(s.t.far.id)).toBe('cleanup_duplicate');
      expect(await reason(s.t.closedFree.id)).toBe('record_closed');
      expect(await reason(s.t.closedEscalation.id)).toBe('record_closed');
      expect(await reason(s.t.archivedFree.id)).toBe('record_archived');
      const alive = await tx.task.findMany({ where: { id: { in: Object.values(s.t).map((t) => t.id) }, archivedAt: null } });
      expect(alive.map((t) => t.id).sort()).toEqual([s.t.near, s.t.escalation, s.t.closedTaken, s.t.unchained].map((t) => t.id).sort());
      expect(await tx.auditLog.findFirst({ where: { action: 'task.archived', entityId: s.t.far.id } })).toMatchObject({ userId: s.x.actor.id, diff: { reason: 'cleanup_duplicate' } });
      expect(await tx.auditLog.count({ where: { action: 'tasks.auto_cleanup' } })).toBe(1);
      const again = s.mine(await cleanupPreview(tx, s.x.actor));
      expect(again).toMatchObject({ active: 3, recordClosed: 0, recordArchived: 0, duplicates: 0, remain: 3 });
      await expectCode(cleanupApply(tx, s.x.actor, { expected: [{ chainId: s.chain.id, fingerprint: again.fingerprint }], confirm: 0 }), 'NOTHING_SELECTED');
    }));

  it('задачу взяли после предпросмотра — 409, ничего не изменилось; без права — 403', () =>
    inTx(async (tx) => {
      const s = await legacy(tx);
      const c = s.mine(await cleanupPreview(tx, s.x.actor));
      const far = must(await tx.task.findUnique({ where: { id: s.t.far.id } }));
      await svc.updateTask(tx, s.x.actor, far.id, { version: far.version, assigneeId: s.x.actor.id });
      await expectCode(cleanupApply(tx, s.x.actor, { expected: [{ chainId: s.chain.id, fingerprint: c.fingerprint }], confirm: 4 }), 'BULK_CHANGED');
      expect(await tx.task.count({ where: { chainId: s.chain.id, archivedAt: { not: null } } })).toBe(0);
      const staff = await actorFor(tx, (await makeUser(tx, ['ib_staff'])).id);
      await expectCode(cleanupPreview(tx, staff), 'FORBIDDEN');
    }));
});
