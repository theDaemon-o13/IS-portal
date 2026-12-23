// Показатели обзора (1.18.1) на вымышленных записях, которые можно пересчитать вручную. «Сегодня» — 23.12.2026.
import { describe, expect, it } from 'vitest';
import type { Prisma } from '../../generated/prisma/client.js';
import { inTx, makeFileRow, makeUser, must, type Tx } from '../../test/db.js';
import { handedOverRecord, vulnRegister } from '../../test/vulns-fixture.js';
import { VULN_REGISTER_KEY } from './definition.js';
import * as groups from './groups.service.js';
import { vulnMetrics } from './metrics.service.js';
import { overview } from './section.service.js';

const TODAY = '2026-12-23';
const noon = (day: string) => new Date(`${day}T07:00:00Z`);

async function setup(tx: Tx) {
  const x = await vulnRegister(tx);
  // Записи других тестов и демо-данных не мешают: считаем только свои.
  await tx.registerRecord.updateMany({ where: { register: { systemKey: VULN_REGISTER_KEY }, archivedAt: null }, data: { archivedAt: new Date() } });
  const type = await tx.catalogItem.findFirstOrThrow({ where: { catalogCode: groups.SYSTEM_TYPES_CATALOG, value: 'Windows' } });
  const g = await groups.createGroup(tx, x.actor, { name: `Показатели ${Date.now().toString(36)}`, kind: 'service', systemTypeIds: [type.id] });
  const nodeId = must(g.nodes[0]).id;

  const scan = async (scanDate: string, createdAt: string) => tx.vulnScan.create({
    data: {
      importId: (await tx.registerImport.create({
        data: { registerId: x.reg.id, kind: 'scan', status: 'applied', fileName: 'scan.xlsx', fileSha256: 'b'.repeat(64), summary: {}, payload: {}, createdBy: x.adminId, expiresAt: new Date() },
      })).id,
      fileId: (await makeFileRow(tx, x.adminId, { name: `scan-${scanDate}.xlsx` })).id,
      nodeId, fileName: `scan-${scanDate}.xlsx`, fileSha256: 'b'.repeat(64), scanDate: new Date(scanDate), createdBy: x.adminId, createdAt: noon(createdAt),
    },
  });
  const add = async (cve: string, o: { crit?: string; status?: string; created: string; notified?: string; extra?: Record<string, unknown> }) => {
    const r = await handedOverRecord(tx, x, {
      [x.vf.cve.id]: cve, [x.vf.status.id]: x.opt('status', o.status ?? 'open'), [x.vf.crit.id]: x.opt('crit', o.crit ?? 'critical'),
      ...(o.notified ? { [x.vf.notified.id]: o.notified } : {}), ...o.extra,
    });
    await tx.registerRecord.update({ where: { id: r.id }, data: { createdAt: noon(o.created) } });
    const v = { nodeId, keyNorm: cve.toLowerCase() };
    await tx.vulnRecord.upsert({ where: { recordId: r.id }, create: { recordId: r.id, ...v }, update: v });
    return r.id;
  };
  const log = (id: string, day: string, field: { id: string; label: string }, from: string, to: string, extra: object = {}) => tx.auditLog.create({
    data: {
      at: noon(day), userId: x.adminId, action: 'register_record.updated', entity: 'register_record', entityId: id,
      diff: { summary: 'тест', after: { changes: [{ fieldId: field.id, label: field.label, from, to }], ...extra } } as Prisma.InputJsonValue,
    },
  });
  return { x, nodeId, scan, add, log };
}

async function scenario(tx: Tx) {
  const s = await setup(tx);
  const { x, add, log, scan } = s;
  const status = (id: string, day: string, from: string, to: string, scanId?: string) => log(id, day, x.vf.status, from, to, scanId ? { via: 'scan_import', scanId } : {});
  const dec = { created: '2026-12-01', notified: '2026-12-01' }; // критическая: срок 15.12, высокая: 31.12

  const overdue = await add('TEST-OVERDUE', dec);
  await add('TEST-OPEN-HIGH', { ...dec, crit: 'high' });
  await status(await add('TEST-FIXED-IN-TIME', { ...dec, status: 'fixed' }), '2026-12-10', 'Открыта', 'Устранена');
  // Скан от 20.12 загружен 22.12: устранена 20.12, позже срока 15.12.
  const late = await scan('2026-12-20', '2026-12-22');
  await status(await add('TEST-FIXED-LATE', { ...dec, status: 'fixed' }), '2026-12-22', 'В работе', 'Устранена', late.id);
  // Срок 31.10.2026 — суббота, переносится на 02.11.
  await status(await add('TEST-FIXED-NOV', { created: '2026-10-01', notified: '2026-10-01', crit: 'high', status: 'fixed' }), '2026-11-10', 'Открыта', 'Устранена');
  await status(await add('TEST-FIXED-OLD', { created: '2026-07-01', notified: '2026-07-01', status: 'fixed' }), '2026-08-01', 'Открыта', 'Устранена');
  const annulled = await scan('2026-12-12', '2026-12-12');
  await tx.deletion.create({ data: { entity: 'vuln_scan', entityId: annulled.id, title: 'тест', reasonCode: 'other', reason: 'тест', counts: {}, deletedBy: x.adminId } });
  await status(await add('TEST-FIXED-ANNULLED', { ...dec, status: 'fixed' }), '2026-12-12', 'Открыта', 'Устранена', annulled.id);
  const extended = await add('TEST-EXTENDED', { ...dec, extra: { [x.vf.extDays.id]: 10 } });
  await log(extended, '2026-12-18', x.vf.due, '15.12.2026', '25.12.2026');
  const reopened = await add('TEST-REOPENED', { created: '2026-11-01' });
  await status(reopened, '2026-11-20', 'Открыта', 'Устранена');
  await status(reopened, '2026-12-20', 'Устранена', 'Открыта');
  await status(await add('TEST-ACCEPTED', { ...dec, status: 'accepted' }), '2026-12-05', 'Открыта', 'Риск принят');
  return { ...s, overdue, extended };
}

describe('показатели обзора уязвимостей', () => {
  it('устранено за 30 дней: по дате скана или отметки; повторно открытые и «Риск принят» не считаются, аннулированный скан — без даты', () =>
    inTx(async (tx) => {
      await scenario(tx);
      expect((await vulnMetrics(tx, TODAY)).fixed).toEqual({ days: 30, count: 2, previous: 1, undated: 1 });
    }));

  it('выполнение сроков за 90 дней: в срок, позже и ещё открытые с истёкшим сроком; нет записей — нет процента', () =>
    inTx(async (tx) => {
      await scenario(tx);
      const m = await vulnMetrics(tx, TODAY);
      expect(m.onTime.levels).toEqual([
        { level: 'critical', onTime: 1, late: 1, overdue: 1, total: 3, percent: 33 },
        { level: 'high', onTime: 0, late: 1, overdue: 0, total: 1, percent: 0 },
        { level: 'medium', onTime: 0, late: 0, overdue: 0, total: 0, percent: null },
        { level: 'low', onTime: 0, late: 0, overdue: 0, total: 0, percent: null },
      ]);
    }));

  it('12 недель: прошлые точки — по состоянию того дня, продление не убирает прошлую просрочку', () =>
    inTx(async (tx) => {
      await scenario(tx);
      const m = await vulnMetrics(tx, TODAY);
      expect(m.series).toHaveLength(12);
      const at = (date: string) => must(m.series.find((p) => p.date === date));
      expect(at('2026-12-23')).toEqual({ date: '2026-12-23', open: 4, overdue: 1, fixed: 1 });
      expect(at('2026-12-16')).toEqual({ date: '2026-12-16', open: 4, overdue: 3, fixed: 1 });
      expect(at('2026-12-09')).toMatchObject({ open: 6, overdue: 0 });
      expect(at('2026-12-02')).toMatchObject({ open: 7, overdue: 0 });
      expect(at('2026-11-18')).toMatchObject({ open: 1, overdue: 0 });
      expect(at('2026-11-11')).toMatchObject({ open: 1, fixed: 1 });
      expect(at('2026-11-04')).toMatchObject({ open: 2, overdue: 1 });
    }));

  it('эскалации: только по действующему сроку и без мер; последний импорт — не аннулированный', () =>
    inTx(async (tx) => {
      const s = await scenario(tx);
      const rule = await tx.registerAutomation.findFirstOrThrow({ where: { systemKey: 'vuln.overdue_escalate' } });
      const escalate = (recordId: string) => tx.automationEvent.create({
        data: { registerId: s.x.reg.id, recordId, automationId: rule.id, eventType: 'escalate', recipients: [], triggerKey: '2026-12-15', fireAt: new Date('2026-12-22') },
      });
      await escalate(s.overdue);
      await escalate(s.extended); // срок уже продлён — эскалация прежнего срока не считается
      const m = await vulnMetrics(tx, TODAY);
      expect(m.escalations.total).toBe(1);
      expect(m.escalations.items[0]).toMatchObject({ recordId: s.overdue, title: 'TEST-OVERDUE', due: '2026-12-15', daysOverdue: 8, escalatedOn: '2026-12-22', crit: 'critical' });
      expect(m.lastImport).toMatchObject({ scanDate: '2026-12-20', handedOver: false });

      const row = await tx.registerRecord.findUniqueOrThrow({ where: { id: s.overdue } });
      await tx.registerRecord.update({ where: { id: s.overdue }, data: { values: { ...(row.values as object), [s.x.vf.measures.id]: 'Сегментация' } as Prisma.InputJsonValue } });
      expect((await vulnMetrics(tx, TODAY)).escalations.total).toBe(0);
    }));

  it('счётчики узла: открытые по Критичности и ближайший предстоящий срок', () =>
    inTx(async (tx) => {
      const { nodeId } = await scenario(tx);
      const n = must((await overview(tx, TODAY)).nodes.find((v) => v.nodeId === nodeId));
      expect(n).toMatchObject({ open: 4, overdue: 1, byCrit: { critical: 3, high: 1, medium: 0, low: 0 }, nearestDue: '2026-12-25' });
    }));

  it('пустой раздел: нули и пустой список, без ошибок', () =>
    inTx(async (tx) => {
      await setup(tx);
      await makeUser(tx, ['ib_staff']);
      const m = await vulnMetrics(tx, TODAY);
      expect([m.fixed.count, m.escalations.total, m.series.every((p) => p.open === 0 && p.overdue === 0)]).toEqual([0, 0, true]);
    }));
});
