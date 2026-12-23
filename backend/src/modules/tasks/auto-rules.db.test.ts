// Одна активная автозадача на запись (1.17.0, ADR-0057): ступени в линии исполнения, эскалация отдельной линией,
// закрытие и архив записи. Данные — вымышленные; каждый тест в транзакции с откатом.
import ExcelJS from 'exceljs';
import { describe, expect, it } from 'vitest';
import { RECIPIENTS_CATALOG } from '../../lib/catalogs.js';
import { actorFor, inTx, makeUser, must, type Tx } from '../../test/db.js';
import { makeRegister } from '../../test/registers-fixture.js';
import { createRule, runAutomations } from '../automations/service.js';
import * as bulk from '../registers/bulk.service.js';
import * as excel from '../registers/excel.service.js';
import * as records from '../registers/records.service.js';
import * as chains from './chains.js';
import { runAction } from './process.js';
import * as svc from './service.js';

// Срок записи — 13.11.2026 (выявлено 30.10 + 14 дней): напоминание с 10.11, просрочка с 14.11, эскалация — +10 рабочих дней.
const REMIND = new Date('2026-11-11T06:00:00Z');
const OVERDUE = new Date('2026-11-16T06:00:00Z');
const ESCALATE = new Date('2026-12-04T06:00:00Z');

async function setup(tx: Tx, opts: { member?: boolean; escalate?: boolean } = {}) {
  const x = await makeRegister(tx);
  const user = await makeUser(tx, ['ib_staff'], { fullName: 'Правила Исполнитель' });
  const label = async (value: string, member: boolean) => {
    const i = await tx.catalogItem.create({ data: { catalogCode: RECIPIENTS_CATALOG, value: `${value} ${Date.now().toString(36)}`, sortOrder: 9000 } });
    if (member) await tx.catalogItemUser.create({ data: { itemId: i.id, userId: user.id } });
    return i;
  };
  const dikt = await label('Метка исполнения', opts.member ?? false);
  const boss = await label('Метка руководства', false);
  const rule = (condition: object, eventType: 'remind' | 'notify' | 'escalate', itemId: string) =>
    createRule(tx, x.actor, x.reg.id, { condition: { fieldId: x.f.due, ...condition } as never, action: { eventType, recipients: [{ kind: 'label', itemId }] } });
  const remind = await rule({ kind: 'before', days: 3 }, 'remind', dikt.id);
  const overdue = await rule({ kind: 'overdue' }, 'notify', dikt.id);
  const escalate = opts.escalate ? await rule({ kind: 'overdue', workdays: 10 }, 'escalate', boss.id) : null;
  const rec = await records.createRecord(tx, x.actor, x.reg.id, {
    values: { [x.f.title]: 'Запись правил', [x.f.status]: x.opt('status', 'В работе'), [x.f.level]: x.opt('level', 'Высокий'), [x.f.found]: '2026-10-30' },
  });
  const run = (now: Date) => runAutomations(tx, { now, registerId: x.reg.id });
  const tasks = () => tx.task.findMany({ where: { recordId: rec.id }, orderBy: { number: 'asc' } });
  const active = async () => (await tasks()).filter((t) => !t.archivedAt && !t.completedAt);
  return { x, user, dikt, boss, remind, overdue, escalate, rec, run, tasks, active };
}

describe('ступени одной линии', () => {
  it('напоминание никто не взял → просрочка: прежняя в архиве «Заменена задачей #N», активна одна; повторный прогон ничего не добавляет', () =>
    inTx(async (tx) => {
      const s = await setup(tx);
      await s.run(REMIND);
      const [first] = await s.active();
      expect(first).toMatchObject({ automationId: s.remind.id, assigneeId: null });
      await s.run(OVERDUE);
      const act = await s.active();
      expect(act).toHaveLength(1);
      const next = must(act[0]);
      expect(next.automationId).toBe(s.overdue.id);
      const old = await svc.getTask(tx, must(first).id);
      expect(old).toMatchObject({ archived: true, archiveReason: { code: 'replaced', text: `Заменена задачей #${next.number}`, replacedBy: { id: next.id, number: next.number } } });
      const log = must(await tx.auditLog.findFirst({ where: { action: 'task.archived', entityId: old.id } }));
      expect(log).toMatchObject({ userId: null, diff: { reason: 'replaced', after: { via: 'automation', replacedById: next.id } } });
      await s.run(OVERDUE);
      expect(await s.tasks()).toHaveLength(2);
      // Заменённую вернули на доску — причина снята.
      expect(await svc.setTaskArchived(tx, s.x.actor, old.id, old.version, false)).toMatchObject({ archived: false, archiveReason: null });
    }));

  it('напоминание взяли → просрочка новой не создаёт: «Новый этап» в ленте, срок и исполнитель прежние', () =>
    inTx(async (tx) => {
      const s = await setup(tx);
      await s.run(REMIND);
      const t = must((await s.active())[0]);
      await runAction(tx, await actorFor(tx, s.user.id), t.id, 'take', { version: t.version });
      const before = must(await tx.task.findUnique({ where: { id: t.id } }));
      const r = await s.run(OVERDUE);
      expect(r).toMatchObject({ created: 1, tasksCreated: 0, tasksCommented: 1 });
      const act = await s.active();
      expect(act.map((a) => a.id)).toEqual([t.id]);
      expect(act[0]).toMatchObject({ assigneeId: s.user.id, dueDate: before.dueDate, version: before.version });
      const c = await svc.listComments(tx, t.id);
      expect(c.at(-1)).toMatchObject({ body: 'Новый этап: срок прошёл 13.11.2026', author: null, automatic: true });
    }));

  it('получатель назначен правилом сразу — то же: одна задача, «Новый этап»', () =>
    inTx(async (tx) => {
      const s = await setup(tx, { member: true });
      await s.run(REMIND);
      await s.run(OVERDUE);
      const all = await s.tasks();
      expect(all).toHaveLength(1);
      expect(all[0]).toMatchObject({ assigneeId: s.user.id, automationId: s.remind.id });
    }));

  it('два правила сработали одним прогоном — одна задача с обоими получателями, второе правило — комментарием', () =>
    inTx(async (tx) => {
      const s = await setup(tx);
      const second = await createRule(tx, s.x.actor, s.x.reg.id, {
        condition: { kind: 'overdue', fieldId: s.x.f.due }, action: { eventType: 'notify', recipients: [{ kind: 'label', itemId: s.boss.id }] },
      });
      await s.run(OVERDUE);
      const all = await s.tasks();
      expect(all).toHaveLength(1);
      expect(all[0]).toMatchObject({ automationId: s.overdue.id, recipientLabel: `${s.dikt.value}, ${s.boss.value}` });
      expect((await svc.listComments(tx, must(all[0]).id)).map((c) => c.body)).toEqual([expect.stringContaining('Также сработало 2026-11-16')]);
      expect(await tx.automationEvent.count({ where: { automationId: second.id, status: 'processed' } })).toBe(1);
    }));

  it('задачу, отвязанную человеком от системной цепочки, портал не заменяет и не снимает', () =>
    inTx(async (tx) => {
      const s = await setup(tx);
      await s.run(REMIND);
      const t = must((await s.active())[0]);
      await chains.detachTask(tx, s.x.actor, must(t.chainId), t.id, t.version);
      await s.run(OVERDUE);
      expect((await s.active()).map((a) => a.automationId)).toEqual([s.remind.id, s.overdue.id]);
      const rec = await records.getRecord(tx, s.rec.id);
      await records.updateRecord(tx, s.x.actor, rec.id, { version: rec.version, values: { [s.x.f.status]: s.x.opt('status', 'Закрыт') } });
      expect((await s.active()).map((a) => a.id)).toEqual([t.id]);
    }));
});

describe('эскалация — своя линия', () => {
  it('создаётся при взятой задаче исполнения и отмечается в ней; повтор — комментарий в эскалацию', () =>
    inTx(async (tx) => {
      const s = await setup(tx, { member: true, escalate: true });
      await s.run(OVERDUE);
      const work = must((await s.active())[0]);
      await s.run(ESCALATE);
      const act = await s.active();
      expect(act).toHaveLength(2);
      const esc = must(act.find((t) => t.automationId === s.escalate?.id));
      expect((await svc.listComments(tx, work.id)).map((c) => c.body)).toContain(`Запись эскалирована руководству: задача #${esc.number}`);
      const links = await tx.automationEventTask.findMany({ where: { taskId: work.id } });
      expect(links.every((l) => l.action === 'created')).toBe(true);
    }));

  it('не взятая задача исполнения при эскалации остаётся — линии независимы', () =>
    inTx(async (tx) => {
      const s = await setup(tx, { escalate: true });
      await s.run(OVERDUE);
      await s.run(ESCALATE);
      expect((await s.active()).map((t) => t.automationId).sort()).toEqual([s.overdue.id, must(s.escalate).id].sort());
    }));
});

describe('запись закрыта или в архиве', () => {
  it('закрыли импортом Excel — автозадача в архиве вместе с применением; предпросмотр её не трогает', () =>
    inTx(async (tx) => {
      const s = await setup(tx);
      await s.run(OVERDUE);
      expect(await s.active()).toHaveLength(1);
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load((await excel.exportRegister(tx, s.x.reg.id)).buffer as unknown as ExcelJS.Buffer);
      const ws = must(wb.getWorksheet('Реестр'));
      let status = 0;
      ws.getRow(1).eachCell((c, n) => { if (c.value === s.x.reg.fields.find((f) => f.id === s.x.f.status)?.label) status = n; });
      ws.getRow(2).getCell(status).value = 'Закрыт';
      const p = await excel.previewImport(tx, s.x.actor, s.x.reg.id, Buffer.from(await wb.xlsx.writeBuffer()), 'закрытие.xlsx');
      expect(await s.active()).toHaveLength(1);
      await excel.applyImport(tx, s.x.actor, p.id);
      expect(await s.active()).toHaveLength(0);
      expect((await s.tasks())[0]?.archiveReason).toBe('record_closed');
    }));

  it('закрытие снимает все её активные автозадачи, взятые — с комментарием и уведомлением; выполненная и ручная целы; повторное открытие не возвращает', () =>
    inTx(async (tx) => {
      const s = await setup(tx, { member: true, escalate: true });
      await s.run(OVERDUE);
      await s.run(ESCALATE);
      const manual = await svc.createTask(tx, s.x.actor, { title: 'Ручная', categoryId: (await tx.catalogItem.findFirstOrThrow({ where: { catalogCode: 'task_categories', systemKey: 'register' } })).id });
      const rec = await records.getRecord(tx, s.rec.id);
      const set = (version: number, label: string) => records.updateRecord(tx, s.x.actor, rec.id, { version, values: { [s.x.f.status]: s.x.opt('status', label) } });
      const closed = await set(rec.version, 'Закрыт');
      const all = await s.tasks();
      expect(all).toHaveLength(2);
      expect(all.every((t) => t.archiveReason === 'record_closed' && t.archivedAt !== null)).toBe(true);
      const mine = must(all.find((t) => t.assigneeId === s.user.id));
      expect((await svc.listComments(tx, mine.id)).at(-1)?.body).toBe('Запись закрыта — задача снята');
      expect(await tx.notification.count({ where: { taskId: mine.id, userId: s.user.id, kind: 'task_auto_archived' } })).toBe(1);
      expect(await svc.getTask(tx, manual.id)).toMatchObject({ archived: false });
      await set(closed.version, 'В работе');
      expect(await s.active()).toHaveLength(0);
    }));

  it('задачи записи, закрытой раньше, правка другого поля не трогает — их убирает только очистка', () =>
    inTx(async (tx) => {
      const s = await setup(tx);
      await s.run(OVERDUE);
      // Как до 1.17.0: запись закрыта, задача осталась.
      const row = must(await tx.registerRecord.findUnique({ where: { id: s.rec.id } }));
      await tx.registerRecord.update({ where: { id: row.id }, data: { values: { ...(row.values as object), [s.x.f.status]: s.x.opt('status', 'Закрыт') } } });
      await records.updateRecord(tx, s.x.actor, row.id, { version: row.version, values: { [s.x.f.score]: 5 } });
      expect(await s.active()).toHaveLength(1);
    }));

  it('архив записи — карточкой и массово — «Запись в архиве»', () =>
    inTx(async (tx) => {
      const s = await setup(tx);
      await s.run(OVERDUE);
      const rec = await records.getRecord(tx, s.rec.id);
      const back = await records.setRecordArchived(tx, s.x.actor, rec.id, rec.version, true);
      expect((await s.tasks())[0]).toMatchObject({ archiveReason: 'record_archived' });
      await records.setRecordArchived(tx, s.x.actor, rec.id, back.version, false);
      const t = must((await s.tasks())[0]);
      await svc.setTaskArchived(tx, s.x.actor, t.id, t.version, false);
      const sel = { ids: [rec.id] };
      const p = await bulk.previewBulk(tx, s.x.reg.id, 'archive', sel as never);
      await bulk.applyBulk(tx, s.x.actor, s.x.reg.id, 'archive', sel as never, p as never);
      expect((await s.tasks())[0]).toMatchObject({ archiveReason: 'record_archived' });
    }));

  it('правило «Поле = значение» закрывает запись — задачи снимаются тем же прогоном', () =>
    inTx(async (tx) => {
      const s = await setup(tx);
      await s.run(OVERDUE);
      await createRule(tx, s.x.actor, s.x.reg.id, {
        condition: { kind: 'overdue', fieldId: s.x.f.due }, action: { eventType: 'set_option', fieldId: s.x.f.status, optionId: s.x.opt('status', 'Закрыт'), fromOptionIds: [s.x.opt('status', 'В работе')] },
      } as never);
      await s.run(new Date('2026-11-17T06:00:00Z'));
      expect((await s.tasks())[0]).toMatchObject({ archiveReason: 'record_closed' });
    }));
});
