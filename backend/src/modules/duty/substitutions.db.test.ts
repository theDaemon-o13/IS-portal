// Замены в утверждённом графике (1.20.0, ADR-0062, docs/specs/duty.md, п. 14) на настоящей БД. Люди вымышленные.
import ExcelJS from 'exceljs';
import { describe, expect, it } from 'vitest';
import { todayIso } from '../../lib/today.js';
import { actorFor, expectCode, inTx, makeUser, must, type Tx } from '../../test/db.js';
import { dutyOf } from '../reports/service.js';
import { exportAnalysis, exportForm } from './export.service.js';
import { dutyNow, dutyNowWidget, monitorDuty, mySchedule } from './now.js';
import * as svc from './service.js';
import * as subst from './substitutions.js';
import * as wf from './workflow.js';

const NAMES = ['Тестов Алишер', 'Примеров Бахтиёр', 'Образцов Валиджон', 'Пробный Гафур'];

/** Утверждённый график: люди идут циклом «ночь, день, —, —», k-й сдвинут на день. */
async function setup(tx: Tx, start = '2026-12-21', end = '2026-12-31') {
  const head = await makeUser(tx, ['ib_staff', 'ib_head'], { fullName: 'Начальников Н. Н.' });
  const people = [];
  for (const fullName of NAMES) people.push(await makeUser(tx, ['soc'], { fullName }));
  const shifts = await tx.dutyShiftType.findMany();
  const night = must(shifts.find((s) => s.code === 'night'));
  const day = must(shifts.find((s) => s.code === 'day'));
  const actor = await actorFor(tx, head.id);
  const c = { head, people, night, day, actor };
  return { ...c, s: await approved(tx, c, start, end) };
}

interface Base {
  people: { id: string; fullName: string }[];
  actor: svc.DutyActor;
}
async function approved(tx: Tx, c: Base, start: string, end: string): Promise<Awaited<ReturnType<typeof wf.approve>>['schedule']> {
  const d = await svc.createSchedule(tx, c.actor, {
    periodStart: start, periodEnd: end, steps: ['night', 'day', null, null], templateId: null,
    members: c.people.map((p) => ({ userId: p.id, phase: null, formName: svc.formNameOf(p.fullName), formPosition: 'Мутахассиси навбатдор' })),
    absences: [], approverTitle: 'Раиси Раёсати ҶСП "Намуна"', approverName: 'Образцов В.', preparedByName: 'Тестов А.',
  });
  const p = await wf.submit(tx, c.actor, d.id, { version: d.version, comment: '' });
  return (await wf.approve(tx, c.actor, d.id, { version: p.version, approvedOn: todayIso(), scanFileId: null })).schedule;
}
type Ctx = Awaited<ReturnType<typeof setup>>;

const who = (c: Ctx, date: string, shiftId: string) => must(c.s.cells.find((x) => x.date === date && x.shiftId === shiftId)).userId;
const put = (tx: Tx, c: Ctx, date: string, shiftId: string, toUserId: string, extra: Partial<subst.SubstituteInput> = {}) =>
  subst.createSubstitution(tx, c.actor, c.s.id, { date, shiftId, fromUserId: who(c, date, shiftId), toUserId, comment: '', confirmShortRest: false, ...extra });
/** Кто по графику в этот день свободен; n-й. */
const free = (c: Ctx, date: string, n = 0) => must(c.people.filter((p) => !c.s.cells.some((x) => x.date === date && x.userId === p.id))[n]).id;
const cells = async (f: { buffer: Buffer }) => {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(f.buffer as unknown as ArrayBuffer);
  return wb.worksheets.map((ws) => ws.getSheetValues());
};
async function rawFails(tx: Tx, sql: string): Promise<string> {
  await tx.$executeRawUnsafe('SAVEPOINT sub_guard');
  try {
    await tx.$executeRawUnsafe(sql);
    return '';
  } catch (e) {
    return String(e);
  } finally {
    await tx.$executeRawUnsafe('ROLLBACK TO SAVEPOINT sub_guard');
  }
}

describe('Замены в утверждённом графике', () => {
  it('портал показывает фактического дежурного, график и обе выгрузки прежние; отмена возвращает всё назад', () =>
    inTx(async (tx) => {
      const c = await setup(tx);
      const date = '2026-12-24';
      const from = who(c, date, c.day.id);
      const to = free(c, date);
      const before = [await cells(await exportForm(tx, c.actor, c.s.id)), await cells(await exportAnalysis(tx, c.actor, c.s.id))];
      const noon = new Date('2026-12-24T07:00:00Z');
      const id = await put(tx, c, date, c.day.id, to, { comment: 'по просьбе', confirmShortRest: true });

      const now = await dutyNow(tx, noon);
      expect(now.current).toMatchObject([{ userId: to, replaces: { userId: from } }]);
      expect((await monitorDuty(tx, noon))?.current[0]?.userId).toBe(to);
      expect((await dutyNowWidget(tx, noon)).items[0]?.sub).toMatch(/^День до 22:00 · в графике /);
      const at = (u: string) => mySchedule(tx, u, noon).then((m) => m.upcoming.some((x) => x.endLocal.date === date && x.shift.id === c.day.id));
      expect([await at(from), await at(to)]).toEqual([false, true]);
      expect((await dutyOf(tx, date, c.day.id))?.id).toBe(to);
      // Соседние смены замена не трогает: ночь на 24-е до 10:00 и с 22:00 — ночь на 25-е.
      expect((await dutyNow(tx, new Date('2026-12-24T04:59:00Z'))).current).toMatchObject([{ userId: who(c, date, c.night.id), replaces: null }]);
      expect((await dutyNow(tx, new Date('2026-12-24T17:00:00Z'))).current[0]?.userId).toBe(who(c, '2026-12-25', c.night.id));

      const d = await svc.scheduleDetail(tx, c.actor, c.s.id);
      expect(d.cells).toEqual(c.s.cells);
      expect(d).toMatchObject({ version: c.s.version, versionNo: 1, canSubstitute: true, checks: { totals: c.s.checks.totals } });
      expect(d.substitutions).toMatchObject([{ id, fromUserId: from, toUserId: to, comment: 'по просьбе', cancelledAt: null }]);
      const hours = (t: typeof d.factTotals, u: string) => must(must(t).find((x) => x.userId === u)).hours;
      expect(hours(d.factTotals, to)).toBe(hours(d.checks.totals, to) + 12);
      expect(hours(d.factTotals, from)).toBe(hours(d.checks.totals, from) - 12);
      expect([await cells(await exportForm(tx, c.actor, c.s.id)), await cells(await exportAnalysis(tx, c.actor, c.s.id))]).toEqual(before);

      const notes = await tx.notification.findMany({ where: { kind: 'duty_substitution' } });
      expect(notes.map((n) => n.userId).sort()).toEqual([from, to].sort());

      await subst.cancelSubstitution(tx, c.actor, id, 'передумали');
      expect((await dutyNow(tx, noon)).current).toMatchObject([{ userId: from, replaces: null }]);
      const after = await svc.scheduleDetail(tx, c.actor, c.s.id);
      expect(after.factTotals).toBeNull();
      expect(after.substitutions).toMatchObject([{ id, cancelReason: 'передумали' }]);
      await expectCode(subst.cancelSubstitution(tx, c.actor, id, ''), 'ALREADY_CANCELLED');
      expect((await tx.auditLog.findMany({ where: { entityId: c.s.id, action: { startsWith: 'duty.substitution.' } }, orderBy: { id: 'asc' } })).map((a) => a.action))
        .toEqual(['duty.substitution.created', 'duty.substitution.cancelled']);
    }));

  it('нельзя: чужая смена, не дежурный графика, сам себя, пересечение по времени, черновик; короткий отдых — с подтверждением', () =>
    inTx(async (tx) => {
      const c = await setup(tx);
      const date = '2026-12-24';
      const from = who(c, date, c.day.id);
      const other = await makeUser(tx, ['soc'], { fullName: 'Посторонний П.' });
      const base = { date, shiftId: c.day.id, comment: '', confirmShortRest: true };
      await expectCode(subst.createSubstitution(tx, c.actor, c.s.id, { ...base, fromUserId: free(c, date), toUserId: from }), 'NOT_ON_SHIFT');
      await expectCode(put(tx, c, date, c.day.id, other.id), 'NOT_MEMBER');
      await expectCode(put(tx, c, date, c.day.id, from), 'SAME_USER');

      // Ночь на 24-е до 10:00 и день с 10:00 не пересекаются: 0 ч отдыха — только с подтверждением.
      const nightMan = who(c, date, c.night.id);
      await expectCode(put(tx, c, date, c.day.id, nightMan), 'SHORT_REST');
      await put(tx, c, date, c.day.id, nightMan, { confirmShortRest: true });
      expect((await svc.scheduleDetail(tx, c.actor, c.s.id)).substitutions[0]).toMatchObject({ toUserId: nightMan, restHours: 0 });

      // Кандидаты: отданная смена не мешает, занятый в это же время помечен.
      const cand = await subst.substituteCandidates(tx, c.s.id, { date, shiftId: c.night.id, fromUserId: nightMan });
      expect(cand.items.map((i) => i.userId)).not.toContain(nightMan);
      expect(cand.items.find((i) => i.userId === from)?.blocked).toBeNull();

      const draft = await wf.revise(tx, c.actor, c.s.id, { version: c.s.version });
      await expectCode(subst.createSubstitution(tx, c.actor, draft.id, { ...base, fromUserId: from, toUserId: nightMan }), 'SCHEDULE_STATE');
    }));

  it('обмен — две замены; другой заменяющий отменяет прежнюю замену', () =>
    inTx(async (tx) => {
      const c = await setup(tx);
      const date = '2026-12-24';
      const dayMan = who(c, date, c.day.id);
      const nightMan = who(c, date, c.night.id);
      const third = free(c, date);
      const a = await put(tx, c, date, c.day.id, nightMan, { confirmShortRest: true });
      await put(tx, c, date, c.night.id, dayMan, { confirmShortRest: true });
      const fact = await subst.factDuty(tx, { from: date, to: date });
      expect(fact.map((f) => [f.shiftTypeId, f.userId]).sort()).toEqual([[c.day.id, nightMan], [c.night.id, dayMan]].sort());

      // Другой заменяющий: прежняя замена отменена, действует одна.
      await put(tx, c, date, c.day.id, third, { confirmShortRest: true });
      expect((await tx.dutySubstitution.findUniqueOrThrow({ where: { id: a } })).cancelReason).toMatch(/^Заменяющий изменён на /);
      await expectCode(put(tx, c, date, c.day.id, third, { confirmShortRest: true }), 'ALREADY_SUBSTITUTED');
    }));

  it('пересечение: в это же время уже дежурит за другого — нельзя ни поставить, ни вернуть', () =>
    inTx(async (tx) => {
      const c = await setup(tx);
      const date = '2026-12-24';
      // Вторая дневная смена, пересекающаяся по времени: 12:00–20:00, у свободного сотрудника.
      const mid = await tx.dutyShiftType.create({
        data: { code: 'mid', letter: 'С', name: 'Середина', formName: 'М', formCaption: 'М', required: false, startsAt: new Date('1970-01-01T12:00:00Z'), endsAt: new Date('1970-01-01T20:00:00Z') },
      });
      const x = free(c, date);
      const y = free(c, date, 1);
      const v2 = await wf.revise(tx, c.actor, c.s.id, { version: c.s.version });
      const e = await svc.setCell(tx, c.actor, v2.id, { date, userId: x, shiftId: mid.id, version: v2.version });
      const p = await wf.submit(tx, c.actor, v2.id, { version: e.version, comment: 'усиление' });
      c.s = (await wf.approve(tx, c.actor, v2.id, { version: p.version, approvedOn: todayIso(), scanFileId: null })).schedule;

      await expectCode(put(tx, c, date, c.day.id, x, { confirmShortRest: true }), 'SHIFT_OVERLAP');
      const cand = await subst.substituteCandidates(tx, c.s.id, { date, shiftId: c.day.id, fromUserId: who(c, date, c.day.id) });
      expect(cand.items.at(-1)).toMatchObject({ userId: x, blocked: 'в это время уже дежурит: «Середина» 24.12' });

      const gave = await put(tx, c, date, mid.id, y, { confirmShortRest: true });
      await put(tx, c, date, c.day.id, x, { confirmShortRest: true });
      await expectCode(subst.cancelSubstitution(tx, c.actor, gave, ''), 'SHIFT_OVERLAP');
    }));

  it('стык месяцев: ночь на 1-е число — отдых считается с прошлым графиком', () =>
    inTx(async (tx) => {
      const c = await setup(tx);
      const lastDay = who(c, '2026-12-31', c.day.id);
      c.s = await approved(tx, c, '2027-01-01', '2027-01-31');
      const cand = await subst.substituteCandidates(tx, c.s.id, { date: '2027-01-01', shiftId: c.night.id, fromUserId: who(c, '2027-01-01', c.night.id) });
      expect(cand.items.find((i) => i.userId === lastDay)).toMatchObject({ restHours: 0, shortRest: true, blocked: null });
      await put(tx, c, '2027-01-01', c.night.id, lastDay, { confirmShortRest: true });
      expect((await dutyNow(tx, new Date('2026-12-31T17:00:00Z'))).current[0]?.userId).toBe(lastDay);
    }));

  it('новая версия графика: замена остаётся, отменяется или останавливает утверждение', () =>
    inTx(async (tx) => {
      const c = await setup(tx);
      const [d1, d2] = ['2026-12-24', '2026-12-28'];
      const keep = await put(tx, c, d1, c.day.id, free(c, d1), { confirmShortRest: true });
      const drop = await put(tx, c, d2, c.day.id, free(c, d2), { confirmShortRest: true });
      const kinds = await tx.catalogItem.findMany({ where: { catalogCode: 'duty_absence_kinds' } });

      // Версия 2: 28-го день отдан другому; заменяющий на 24-е — в отпуске.
      const v2 = await wf.revise(tx, c.actor, c.s.id, { version: c.s.version });
      let s = await svc.setCell(tx, c.actor, v2.id, { date: d2, userId: who(c, d2, c.day.id), shiftId: null, version: v2.version });
      s = await svc.setCell(tx, c.actor, v2.id, { date: d2, userId: free(c, d2, 1), shiftId: c.day.id, version: s.version });
      s = (await svc.addAbsence(tx, c.actor, v2.id, { userId: free(c, d1), dateFrom: d1, dateTo: d1, kindId: must(kinds[0]).id, comment: '', version: s.version })).schedule;
      // Применить без новой подписи — те же правила замен.
      await expectCode(wf.amend(tx, c.actor, v2.id, { version: s.version, reason: 'отпуск' }), 'SUBSTITUTION_CONFLICT');
      let p = await wf.submit(tx, c.actor, v2.id, { version: s.version, comment: 'правка' });
      await expectCode(wf.approve(tx, c.actor, v2.id, { version: p.version, approvedOn: todayIso(), scanFileId: null }), 'SUBSTITUTION_CONFLICT');
      // Отказ ничего не изменил: действует версия 1 с обеими заменами.
      expect((await svc.scheduleDetail(tx, c.actor, c.s.id)).substitutions.filter((x) => !x.cancelledAt)).toHaveLength(2);

      const back = await wf.returnToDraft(tx, c.actor, v2.id, { version: p.version, comment: 'убрать отпуск' });
      s = await svc.removeAbsence(tx, c.actor, v2.id, must(back.absences[0]).id, back.version);
      p = await wf.submit(tx, c.actor, v2.id, { version: s.version, comment: 'правка' });
      const ok = await wf.approve(tx, c.actor, v2.id, { version: p.version, approvedOn: todayIso(), scanFileId: null });
      expect(ok.warnings.some((w) => w.startsWith('Отменены замены, которых нет в новой версии: «День» 28.12'))).toBe(true);
      const subs = ok.schedule.substitutions;
      expect(subs.find((x) => x.id === keep)?.cancelledAt).toBeNull();
      expect(subs.find((x) => x.id === drop)?.cancelReason).toBe('График изменён версией 2');
      expect((await dutyNow(tx, new Date('2026-12-24T07:00:00Z'))).current[0]?.userId).toBe(free(c, d1));
      expect((await svc.scheduleDetail(tx, c.actor, c.s.id)).substitutions).toEqual([]);
    }));

  it('база: действующая замена на смену одна, строка не правится и не удаляется', () =>
    inTx(async (tx) => {
      const c = await setup(tx);
      const date = '2026-12-24';
      const id = await put(tx, c, date, c.day.id, free(c, date), { confirmShortRest: true });
      expect(await rawFails(tx, `INSERT INTO duty_substitutions (series_id, schedule_id, date, shift_type_id, from_user_id, to_user_id, created_by)
        SELECT series_id, schedule_id, date, shift_type_id, from_user_id, created_by, created_by FROM duty_substitutions WHERE id = '${id}'`)).toMatch(/duty_substitutions_active_uq|Unique|23505/);
      expect(await rawFails(tx, `UPDATE duty_substitutions SET comment = 'x' WHERE id = '${id}'`)).toMatch(/single cancel/);
      expect(await rawFails(tx, `DELETE FROM duty_substitutions WHERE id = '${id}'`)).toMatch(/permission denied|42501/);
      await subst.cancelSubstitution(tx, c.actor, id, '');
      expect(await rawFails(tx, `UPDATE duty_substitutions SET cancelled_at = NULL, cancelled_by = NULL, cancel_reason = NULL WHERE id = '${id}'`)).toMatch(/single cancel/);
    }));
});
