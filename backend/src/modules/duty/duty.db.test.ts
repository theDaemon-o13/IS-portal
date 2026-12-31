// Дежурство SOC (1.15.0, ADR-0054, docs/specs/duty.md) на настоящей БД: мастер, правка, отсутствия, проверки,
// статусы и версии, ознакомление, «сейчас на смене», права по HTTP. Люди вымышленные.
import { describe, expect, it } from 'vitest';
import { buildApp } from '../../app.js';
import { DUTY_ABSENCE_CATALOG } from '../../lib/catalogs.js';
import { argon2Hasher } from '../../lib/passwords.js';
import { todayIso } from '../../lib/today.js';
import { actorFor, expectCode, inTx, makeFileRow, makeUser, must, type Tx } from '../../test/db.js';
import { TEST_PORTAL_URL, TEST_SECRET } from '../../test/helpers.js';
import { prismaAuditWriter } from '../audit/audit.js';
import { prismaAuthRepository } from '../auth/repository.prisma.js';
import { dutyNow, dutyNowWidget, monitorDuty, mySchedule } from './now.js';
import * as svc from './service.js';
import * as settings from './settings.js';
import * as wf from './workflow.js';

const NAMES = ['Тестов Алишер', 'Примеров Бахтиёр', 'Образцов Валиджон', 'Пробный Гафур'];
const STEPS = ['night', 'day', null, null];

async function setup(tx: Tx) {
  const head = await makeUser(tx, ['ib_staff', 'ib_head'], { fullName: 'Начальников Н. Н.' });
  const people = [];
  for (const fullName of NAMES) people.push(await makeUser(tx, ['soc'], { fullName }));
  const kinds = await tx.catalogItem.findMany({ where: { catalogCode: DUTY_ABSENCE_CATALOG }, orderBy: { sortOrder: 'asc' } });
  const shifts = await tx.dutyShiftType.findMany({ orderBy: { sortOrder: 'asc' } });
  const night = must(shifts.find((s) => s.code === 'night'));
  const day = must(shifts.find((s) => s.code === 'day'));
  const template = await tx.dutyRotationTemplate.findUniqueOrThrow({ where: { systemKey: 'night_day_2off' } });
  return { head, people, kinds, night, day, template, actor: await actorFor(tx, head.id) };
}

type Ctx = Awaited<ReturnType<typeof setup>>;

function createInput(c: Ctx, periodStart: string, periodEnd: string, extra: Partial<svc.CreateInput> = {}): svc.CreateInput {
  return {
    periodStart, periodEnd, steps: STEPS, templateId: c.template.id,
    members: c.people.map((p) => ({ userId: p.id, phase: null, formName: svc.formNameOf(p.fullName), formPosition: 'Мутахассиси навбатдор' })),
    absences: [], approverTitle: 'Раиси Раёсати ҶСП "Намуна"', approverName: 'Образцов В.', preparedByName: 'Тестов А.',
    ...extra,
  };
}

/** Ошибка запроса внутри точки сохранения: транзакция теста продолжается. */
async function rawError(tx: Tx, sql: string): Promise<string> {
  await tx.$executeRawUnsafe('SAVEPOINT duty_guard');
  try {
    await tx.$executeRawUnsafe(sql);
    return '';
  } catch (e) {
    return String(e);
  } finally {
    await tx.$executeRawUnsafe('ROLLBACK TO SAVEPOINT duty_guard');
  }
}

async function approved(tx: Tx, c: Ctx, start: string, end: string) {
  const d = await svc.createSchedule(tx, c.actor, createInput(c, start, end));
  const p = await wf.submit(tx, c.actor, d.id, { version: d.version, comment: '' });
  return (await wf.approve(tx, c.actor, d.id, { version: p.version, approvedOn: todayIso(), scanFileId: null })).schedule;
}

describe('Дежурство SOC: мастер и сетка', () => {
  it('черновик по ротации закрывает все сутки; правка ячейки — ручная; отсутствие снимает смены и блокирует назначение', () =>
    inTx(async (tx) => {
      const c = await setup(tx);
      const d = await svc.createSchedule(tx, c.actor, createInput(c, '2027-01-01', '2027-01-31'));
      expect(d).toMatchObject({ status: 'draft', versionNo: 1, label: 'Январь 2027', canEdit: true });
      expect(d.cells).toHaveLength(62);
      expect(d.cells.every((x) => x.source === 'auto')).toBe(true);
      expect(d.checks).toMatchObject({ blocking: 0, warnings: 0, gapDays: 0 });
      expect(d.members.map((m) => m.formName)).toEqual(['Тестов А', 'Примеров Б', 'Образцов В', 'Пробный Г']);
      expect(d.id).toBe(d.seriesId);

      // Снять ночь 14-го — пробел; поставить её другому — ручная ячейка.
      const n14 = must(d.cells.find((x) => x.date === '2027-01-14' && x.shiftId === c.night.id));
      const gap = await svc.setCell(tx, c.actor, d.id, { date: '2027-01-14', userId: n14.userId, shiftId: null, version: d.version });
      expect(gap.checks.issues.map((i) => [i.kind, i.message])).toEqual([['gap', 'Нет смены «Ночь» на 14.01']]);
      const cand = await svc.candidates(tx, d.id, '2027-01-14', c.night.id);
      expect(cand.items.length).toBeGreaterThan(0);
      for (const i of cand.items) expect(i.shortRest).toBe(false);
      const pick = must(cand.items[0]);
      const fixed = await svc.setCell(tx, c.actor, d.id, { date: '2027-01-14', userId: pick.userId, shiftId: c.night.id, version: gap.version });
      expect(fixed.checks.blocking).toBe(0);
      expect(fixed.cells.find((x) => x.date === '2027-01-14' && x.userId === pick.userId)?.source).toBe('manual');
      expect((await tx.auditLog.findMany({ where: { entityId: d.id, action: { startsWith: 'duty.assignment.' } } })).length).toBe(2);

      // Чужая версия — 409.
      await expectCode(svc.setCell(tx, c.actor, d.id, { date: '2027-01-15', userId: pick.userId, shiftId: null, version: gap.version }), 'VERSION_CONFLICT');

      // Отсутствие снимает смены на эти даты; назначить на дату отсутствия нельзя; подбор замены его не предлагает.
      const who = must(c.people[1]);
      const res = await svc.addAbsence(tx, c.actor, d.id, { userId: who.id, dateFrom: '2027-01-20', dateTo: '2027-01-23', kindId: must(c.kinds[0]).id, comment: '', version: fixed.version });
      expect(res.removedShifts).toBeGreaterThan(0);
      expect(res.schedule.cells.some((x) => x.userId === who.id && x.date >= '2027-01-20' && x.date <= '2027-01-23')).toBe(false);
      await expectCode(svc.setCell(tx, c.actor, d.id, { date: '2027-01-21', userId: who.id, shiftId: c.day.id, version: res.schedule.version }), 'ABSENCE_DATE');
      const gapDay = must(res.schedule.checks.issues.find((i) => i.kind === 'gap'));
      const cand2 = await svc.candidates(tx, d.id, gapDay.date, must(gapDay.shiftId));
      expect(cand2.items.map((i) => i.userId)).not.toContain(who.id);

      // Прямой вставкой в БД на дату отсутствия — проверка ловит конфликт и блокирует.
      await tx.dutyAssignment.create({ data: { scheduleId: d.id, date: new Date('2027-01-22T00:00:00Z'), userId: who.id, shiftTypeId: c.day.id, source: 'manual' } });
      const after = await svc.scheduleDetail(tx, c.actor, d.id);
      expect(after.checks.issues.some((i) => i.kind === 'absence_conflict')).toBe(true);
    }));

  it('«Перезаполнить по ротации» не трогает ручные; отдых день D → ночь D+1 — предупреждение «0 ч»', () =>
    inTx(async (tx) => {
      const c = await setup(tx);
      const d = await svc.createSchedule(tx, c.actor, createInput(c, '2027-01-01', '2027-01-10'));
      const u0 = must(c.people[0]);
      const day = must(d.cells.find((x) => x.userId === u0.id && x.shiftId === c.day.id));
      const nextDate = new Date(Date.parse(`${day.date}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
      const holder = d.cells.find((x) => x.date === nextDate && x.shiftId === c.night.id);
      let s = d;
      if (holder) s = await svc.setCell(tx, c.actor, d.id, { date: nextDate, userId: holder.userId, shiftId: null, version: s.version });
      s = await svc.setCell(tx, c.actor, d.id, { date: nextDate, userId: u0.id, shiftId: c.night.id, version: s.version });
      const rest = must(s.checks.issues.find((i) => i.kind === 'rest'));
      expect(rest.message).toMatch(/^Тестов А\.: 0 ч отдыха между «День» \d\d\.01 и «Ночь» на \d\d\.01$/);

      // Отдых меньше нормы — предупреждение: отправка только с комментарием.
      expect(s.checks.blocking).toBe(0);
      await expectCode(wf.submit(tx, c.actor, d.id, { version: s.version, comment: '  ' }), 'REST_COMMENT_REQUIRED');
      const preview = await svc.refill(tx, c.actor, d.id, { apply: false, version: s.version });
      expect(preview.manualKept).toBe(1);
      const applied = await svc.refill(tx, c.actor, d.id, { apply: true, version: s.version });
      const sched = must(applied.schedule);
      expect(sched.cells.find((x) => x.date === nextDate && x.userId === u0.id)).toMatchObject({ shiftId: c.night.id, source: 'manual' });
    }));

  it('отдых на стыке: день 31-го прошлого графика и ночь на 1-е нового — 0 ч; продолжение цикла', () =>
    inTx(async (tx) => {
      const c = await setup(tx);
      const dec = await approved(tx, c, '2026-12-21', '2026-12-31');
      const defaults = await svc.wizardDefaults(tx, '2027-01-01');
      expect(defaults.previous?.id).toBe(dec.id);
      expect(defaults.members.map((m) => m.userId)).toEqual(c.people.map((p) => p.id));
      expect(defaults.signatures.approverName).toBe('Образцов В.');
      const pv = await svc.wizardPreview(tx, {
        periodStart: '2027-01-01', periodEnd: '2027-01-31', steps: STEPS, absences: [],
        members: c.people.map((p) => ({ userId: p.id, phase: null })),
      });
      expect(pv.members.every((m) => m.origin === 'continued')).toBe(true);
      expect(pv.checks).toMatchObject({ blocking: 0, warnings: 0 });
      // Отдых в цикле — по интервалам смен, по кругу: ночь → день 24 ч, день → ночь 48 ч.
      expect(pv.rests).toEqual([{ from: 0, to: 1, hours: 24, short: false }, { from: 1, to: 0, hours: 48, short: false }]);
      expect(pv.minRestHours).toBe(24);
      expect(defaults.shifts.map((x) => `${x.letter} ${x.startsAt}–${x.endsAt}`)).toEqual(['Н 22:00–10:00', 'Д 10:00–22:00']);

      const jan = await svc.createSchedule(tx, c.actor, createInput(c, '2027-01-01', '2027-01-31'));
      expect(jan.checks.warnings).toBe(0);
      // Дневной дежурный 31.12 берёт ночь на 01.01 — 0 ч отдыха.
      const d31 = must(dec.cells.find((x) => x.date === '2026-12-31' && x.shiftId === c.day.id));
      const n1 = must(jan.cells.find((x) => x.date === '2027-01-01' && x.shiftId === c.night.id));
      let s = await svc.setCell(tx, c.actor, jan.id, { date: '2027-01-01', userId: n1.userId, shiftId: null, version: jan.version });
      const own = s.cells.find((x) => x.date === '2027-01-01' && x.userId === d31.userId);
      if (own) s = await svc.setCell(tx, c.actor, jan.id, { date: '2027-01-01', userId: d31.userId, shiftId: null, version: s.version });
      s = await svc.setCell(tx, c.actor, jan.id, { date: '2027-01-01', userId: d31.userId, shiftId: c.night.id, version: s.version });
      expect(s.checks.issues.find((i) => i.kind === 'rest')?.message).toMatch(/0 ч отдыха между «День» 31\.12 \(прошлый график\) и «Ночь» на 01\.01/);

      // Периоды не пересекаются.
      await expectCode(svc.createSchedule(tx, c.actor, createInput(c, '2026-12-25', '2026-12-31')), 'PERIOD_OVERLAP');
    }));
});

describe('Дежурство SOC: статусы и версии', () => {
  it('пробел блокирует отправку; отдых — с комментарием; утверждённый не правится (409 и триггер); версия N+1, «Заменён», разница, ознакомление', () =>
    inTx(async (tx) => {
      const c = await setup(tx);
      const d = await svc.createSchedule(tx, c.actor, createInput(c, '2026-12-21', '2026-12-31'));
      const n = must(d.cells.find((x) => x.date === '2026-12-25' && x.shiftId === c.night.id));
      const gap = await svc.setCell(tx, c.actor, d.id, { date: '2026-12-25', userId: n.userId, shiftId: null, version: d.version });
      await expectCode(wf.submit(tx, c.actor, d.id, { version: gap.version, comment: 'всё равно' }), 'COVERAGE_GAPS');
      const back = await svc.setCell(tx, c.actor, d.id, { date: '2026-12-25', userId: n.userId, shiftId: c.night.id, version: gap.version });

      const pending = await wf.submit(tx, c.actor, d.id, { version: back.version, comment: '' });
      expect(pending.status).toBe('pending');
      await expectCode(svc.setCell(tx, c.actor, d.id, { date: '2026-12-25', userId: n.userId, shiftId: null, version: pending.version }), 'SCHEDULE_LOCKED');
      await expectCode(wf.returnToDraft(tx, c.actor, d.id, { version: pending.version, comment: ' ' }), 'COMMENT_REQUIRED');

      const scan = await makeFileRow(tx, c.head.id, { name: 'scan.pdf', mime: 'application/pdf' });
      await expectCode(wf.approve(tx, c.actor, d.id, { version: pending.version, approvedOn: '2099-01-01', scanFileId: null }), 'BAD_APPROVED_ON');
      const ok = await wf.approve(tx, c.actor, d.id, { version: pending.version, approvedOn: todayIso(), scanFileId: scan.id });
      expect(ok.warnings).toEqual([]);
      const v1 = ok.schedule;
      expect(v1).toMatchObject({ status: 'approved', canEdit: false, scanFile: { id: scan.id } });
      await expectCode(svc.setCell(tx, c.actor, v1.id, { date: '2026-12-25', userId: n.userId, shiftId: null, version: v1.version }), 'SCHEDULE_LOCKED');
      // Триггер: утверждённое не меняется даже прямым запросом.
      expect(await rawError(tx, `DELETE FROM duty_assignments WHERE schedule_id = '${v1.id}'`)).toMatch(/locked/);
      expect(await rawError(tx, `UPDATE duty_schedules SET approver_name = 'x' WHERE id = '${v1.id}'`)).toMatch(/only supersede/);
      expect(await rawError(tx, `DELETE FROM duty_schedules WHERE id = '${v1.id}'`)).toMatch(/cannot be deleted/);

      // Ознакомление.
      const member = must(c.people[0]);
      const ma = await actorFor(tx, member.id);
      expect((await mySchedule(tx, member.id)).pendingAck.map((x) => x.id)).toEqual([v1.id]);
      const acked = await wf.acknowledge(tx, ma, v1.id);
      expect(acked.myAck?.at).toBeTruthy();
      expect((await mySchedule(tx, member.id)).pendingAck).toEqual([]);
      await expectCode(wf.acknowledge(tx, c.actor, v1.id), 'NOT_MEMBER');

      // Изменение: версия 2 — копия; правка; утверждение — версия 1 «Заменён»; ознакомление сброшено.
      const v2 = await wf.revise(tx, c.actor, v1.id, { version: v1.version });
      expect(v2).toMatchObject({ status: 'draft', versionNo: 2, previousId: v1.id, seriesId: v1.seriesId });
      expect(v2.cells).toHaveLength(v1.cells.length);
      await expectCode(wf.revise(tx, c.actor, v1.id, { version: (await svc.scheduleDetail(tx, c.actor, v1.id)).version }), 'REVISION_EXISTS');
      const a = must(v2.cells.find((x) => x.date === '2026-12-28' && x.shiftId === c.day.id));
      const b = must(v2.cells.find((x) => x.date === '2026-12-28' && x.shiftId === c.night.id));
      let s = await svc.setCell(tx, c.actor, v2.id, { date: '2026-12-28', userId: a.userId, shiftId: c.night.id, version: v2.version });
      s = await svc.setCell(tx, c.actor, v2.id, { date: '2026-12-28', userId: b.userId, shiftId: c.day.id, version: s.version });
      const diff = await wf.diff(tx, v2.id);
      expect(diff.cells.map((x) => [x.date, x.userId, x.before, x.after]).sort()).toEqual([
        ['2026-12-28', a.userId, 'День', 'Ночь'], ['2026-12-28', b.userId, 'Ночь', 'День'],
      ].sort());
      const p2 = await wf.submit(tx, c.actor, v2.id, { version: s.version, comment: 'обмен сменами' });
      const ap2 = await wf.approve(tx, c.actor, v2.id, { version: p2.version, approvedOn: todayIso(), scanFileId: null });
      expect(ap2.warnings).toHaveLength(1);
      expect((await svc.scheduleDetail(tx, c.actor, v1.id)).status).toBe('superseded');
      expect((await mySchedule(tx, member.id)).pendingAck.map((x) => x.id)).toEqual([v2.id]);
      expect((await svc.listSeries(tx)).items.find((x) => x.seriesId === v1.seriesId)?.effective?.id).toBe(v2.id);

      // Скан позже — один раз.
      const scan2 = await makeFileRow(tx, c.head.id, { name: 'scan2.png', mime: 'image/png' });
      const withScan = await wf.attachScan(tx, c.actor, v2.id, { version: ap2.schedule.version, fileId: scan2.id });
      expect(withScan.scanFile?.id).toBe(scan2.id);
      await expectCode(wf.attachScan(tx, c.actor, v2.id, { version: withScan.version, fileId: scan.id }), 'SCAN_EXISTS');
      expect(Number((await tx.$queryRawUnsafe<{ n: bigint }[]>(`SELECT file_active_refs('${scan2.id}') AS n`))[0]?.n)).toBe(1);
    }));

  it('«сейчас на смене»: 21:59 и 22:00, 09:59 и 10:00 по +05 — разные люди', () =>
    inTx(async (tx) => {
      const c = await setup(tx);
      const s = await approved(tx, c, '2026-12-21', '2026-12-31');
      const who = (date: string, shiftId: string) => must(s.cells.find((x) => x.date === date && x.shiftId === shiftId)).userId;
      const at = async (utc: string) => (await dutyNow(tx, new Date(utc))).current.map((x) => x.userId);
      // 21.12 21:59 (+05) = 16:59Z — день 21-го; 22:00 — ночь на 22-е.
      expect(await at('2026-12-21T16:59:00Z')).toEqual([who('2026-12-21', c.day.id)]);
      expect(await at('2026-12-21T17:00:00Z')).toEqual([who('2026-12-22', c.night.id)]);
      expect(await at('2026-12-22T04:59:00Z')).toEqual([who('2026-12-22', c.night.id)]);
      expect(await at('2026-12-22T05:00:00Z')).toEqual([who('2026-12-22', c.day.id)]);
      expect(who('2026-12-21', c.day.id)).not.toBe(who('2026-12-22', c.night.id));
      const now = await dutyNow(tx, new Date('2026-12-21T16:59:00Z'));
      expect(now).toMatchObject({ hasSchedule: true });
      expect(now.current[0]?.endLocal).toEqual({ date: '2026-12-21', time: '22:00' });
      expect(now.next[0]).toMatchObject({ userId: who('2026-12-22', c.night.id), startLocal: { date: '2026-12-21', time: '22:00' } });
      expect((await dutyNow(tx, new Date('2027-02-10T10:00:00Z'))).hasSchedule).toBe(false);

      // Виджет дашборда и полоса монитора — то же самое.
      const w = await dutyNowWidget(tx, new Date('2026-12-21T16:59:00Z'));
      expect(w.items.map((i) => i.sub)).toEqual(['День до 22:00']);
      expect(w.stats[0]?.label).toMatch(/^Далее: .+ — ночь с 22:00$/);
      expect((await dutyNowWidget(tx, new Date('2027-02-10T10:00:00Z'))).stats[0]?.label).toBe('Нет утверждённого графика на сегодня');
      expect((await monitorDuty(tx, new Date('2026-12-21T16:59:00Z')))?.current).toHaveLength(1);
      const cur = await settings.getSettings(tx);
      await settings.setRules(tx, c.actor, { rules: { ...cur.rules, monitor: false }, version: cur.rulesVersion });
      expect(await monitorDuty(tx)).toBeNull();
    }));
});

describe('Дежурство SOC по HTTP: права', () => {
  const PASSWORD = 'Duty-Test-Pass-2026';
  it('без duty.manage — 403 на правку и статусы; без ib.work — 403; служебный — 403 и нет среди дежурных', () =>
    inTx(async (tx) => {
      const hash = await argon2Hasher.hash(PASSWORD);
      const c = await setup(tx);
      await tx.user.update({ where: { id: c.head.id }, data: { passwordHash: hash } });
      const staff = await makeUser(tx, ['ib_staff'], { passwordHash: hash });
      const reader = await makeUser(tx, ['doc_reader'], { passwordHash: hash });
      const service = await makeUser(tx, ['portal_admin'], { passwordHash: hash, fullName: 'Служебный С.' });
      const d = await svc.createSchedule(tx, c.actor, createInput(c, '2027-03-01', '2027-03-31'));
      const app = await buildApp({ db: tx, repo: prismaAuthRepository(tx), audit: prismaAuditWriter(tx), hasher: argon2Hasher, sessionSecret: TEST_SECRET, portalUrl: TEST_PORTAL_URL });
      const login = async (l: string) => {
        const res = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { login: l, password: PASSWORD } });
        expect(res.statusCode).toBe(200);
        return { cookie: `ib_session=${res.cookies.find((x) => x.name === 'ib_session')?.value}` };
      };
      const H = await login(c.head.login);
      const S = await login(staff.login);
      const R = await login(reader.login);
      const P = await login(service.login);

      expect((await app.inject({ url: `/api/v1/duty/schedules/${d.id}`, headers: S })).statusCode).toBe(200);
      const c5 = must(d.cells.find((x) => x.date === '2027-03-05'));
      const cell = { date: '2027-03-05', userId: c5.userId, shiftId: null, version: d.version };
      expect((await app.inject({ method: 'PUT', url: `/api/v1/duty/schedules/${d.id}/cells`, headers: S, payload: cell })).statusCode).toBe(403);
      expect((await app.inject({ method: 'POST', url: `/api/v1/duty/schedules/${d.id}/submit`, headers: S, payload: { version: d.version } })).statusCode).toBe(403);
      expect((await app.inject({ method: 'POST', url: `/api/v1/duty/schedules/${d.id}/amend`, headers: S, payload: { version: d.version, reason: 'x' } })).statusCode).toBe(403);
      expect((await app.inject({ url: '/api/v1/duty/wizard', headers: S })).statusCode).toBe(403);
      // Замены ставит и отменяет только ведущий график; у черновика замен нет.
      const slot = { date: '2027-03-05', shiftId: c5.shiftId, fromUserId: c5.userId };
      const body = { ...slot, toUserId: must(c.people.find((p) => p.id !== c5.userId)).id, comment: '', confirmShortRest: true };
      const post = (url: string, headers: { cookie: string }, payload: object) => app.inject({ method: 'POST', url, headers, payload });
      expect((await post(`/api/v1/duty/schedules/${d.id}/substitutions`, S, body)).statusCode).toBe(403);
      expect((await post(`/api/v1/duty/substitutions/${d.id}/cancel`, S, { reason: '' })).statusCode).toBe(403);
      expect((await app.inject({ url: `/api/v1/duty/schedules/${d.id}/substitutes?${new URLSearchParams(slot).toString()}`, headers: S })).statusCode).toBe(403);
      const early = await post(`/api/v1/duty/schedules/${d.id}/substitutions`, H, body);
      expect([early.statusCode, early.json().error.code]).toEqual([409, 'SCHEDULE_STATE']);
      // Черновик выгружает только ведущий график; xlsx отдаётся вложением с именем по шаблону.
      expect((await app.inject({ url: `/api/v1/duty/schedules/${d.id}/export/form.xlsx`, headers: S })).statusCode).toBe(403);
      const xl = await app.inject({ url: `/api/v1/duty/schedules/${d.id}/export/form.xlsx`, headers: H });
      expect(xl.statusCode).toBe(200);
      expect(xl.headers['content-type']).toContain('spreadsheetml');
      expect(decodeURIComponent(String(xl.headers['content-disposition']))).toContain('График_SOC_2027-03_v1.xlsx');
      expect((await app.inject({ url: '/api/v1/duty/schedules', headers: R })).statusCode).toBe(403);
      const svcRes = await app.inject({ url: '/api/v1/duty/schedules', headers: P });
      expect(svcRes.statusCode).toBe(403);
      expect(svcRes.json().error.code).toBe('SERVICE_ACCOUNT');
      // Справочник смен служебный правит (settings.manage, группа config.service).
      expect((await app.inject({ url: '/api/v1/duty/shift-types', headers: P })).statusCode).toBe(200);

      const wiz = await app.inject({ url: '/api/v1/duty/wizard', headers: H });
      expect(wiz.statusCode).toBe(200);
      expect(wiz.json().users.some((u: { id: string }) => u.id === service.id)).toBe(false);
      const put = await app.inject({ method: 'PUT', url: `/api/v1/duty/schedules/${d.id}/cells`, headers: H, payload: cell });
      expect(put.statusCode).toBe(200);
      // Одновременная правка: та же версия второй раз — 409.
      const again = await app.inject({ method: 'PUT', url: `/api/v1/duty/schedules/${d.id}/cells`, headers: H, payload: { ...cell, shiftId: c.day.id } });
      expect(again.statusCode).toBe(409);
      // Пробел покрытия — 409 COVERAGE_GAPS прямым запросом к API.
      const sub = await app.inject({ method: 'POST', url: `/api/v1/duty/schedules/${d.id}/submit`, headers: H, payload: { version: put.json().version, comment: 'x' } });
      expect([sub.statusCode, sub.json().error.code]).toEqual([409, 'COVERAGE_GAPS']);
      await expectCode(svc.assertWorkUsers(tx, [service.id]), 'NOT_WORK_USER');
    }));
});

describe('Дежурство SOC: правка утверждённого без новой подписи (1.20.0, ADR-0063)', () => {
  it('новая версия действует сразу, с причиной; подписанная прежняя цела; ознакомление заново — только у кого изменилось', () =>
    inTx(async (tx) => {
      const c = await setup(tx);
      const first = await svc.createSchedule(tx, c.actor, createInput(c, '2026-12-21', '2026-12-31'));
      expect(first.canAmend).toBe(false);
      await expectCode(wf.amend(tx, c.actor, first.id, { version: first.version, reason: 'сразу' }), 'NOT_REVISION');
      const p1 = await wf.submit(tx, c.actor, first.id, { version: first.version, comment: '' });
      const scan = await makeFileRow(tx, c.head.id, { name: 'scan.pdf', mime: 'application/pdf' });
      const v1 = (await wf.approve(tx, c.actor, first.id, { version: p1.version, approvedOn: todayIso(), scanFileId: scan.id })).schedule;
      for (const p of c.people) await wf.acknowledge(tx, await actorFor(tx, p.id), v1.id);
      const ackAt = new Map((await svc.scheduleDetail(tx, c.actor, v1.id)).members.map((m) => [m.userId, m.acknowledgedAt]));

      const v2 = await wf.revise(tx, c.actor, v1.id, { version: v1.version });
      expect(v2).toMatchObject({ canAmend: true, amended: null });
      await expectCode(wf.amend(tx, c.actor, v2.id, { version: v2.version, reason: ' ' }), 'REASON_REQUIRED');
      await expectCode(wf.amend(tx, c.actor, v2.id, { version: v2.version, reason: 'ничего' }), 'NO_CHANGES');
      const a = must(v2.cells.find((x) => x.date === '2026-12-28' && x.shiftId === c.day.id));
      const b = must(v2.cells.find((x) => x.date === '2026-12-28' && x.shiftId === c.night.id));
      const gap = await svc.setCell(tx, c.actor, v2.id, { date: '2026-12-28', userId: a.userId, shiftId: null, version: v2.version });
      await expectCode(wf.amend(tx, c.actor, v2.id, { version: gap.version, reason: 'больничный' }), 'COVERAGE_GAPS');
      let s = await svc.setCell(tx, c.actor, v2.id, { date: '2026-12-28', userId: b.userId, shiftId: c.day.id, version: gap.version });
      s = await svc.setCell(tx, c.actor, v2.id, { date: '2026-12-28', userId: a.userId, shiftId: c.night.id, version: s.version });
      await expectCode(wf.amend(tx, c.actor, v2.id, { version: gap.version, reason: 'больничный' }), 'VERSION_CONFLICT');

      // Возвращённый с утверждения черновик применяется так же; прежняя отправка к версии не относится.
      const sent = await wf.submit(tx, c.actor, v2.id, { version: s.version, comment: 'обмен' });
      await expectCode(wf.amend(tx, c.actor, v2.id, { version: sent.version, reason: 'обмен' }), 'SCHEDULE_STATE');
      const back = await wf.returnToDraft(tx, c.actor, v2.id, { version: sent.version, comment: 'без подписи' });
      const r = await wf.amend(tx, c.actor, v2.id, { version: back.version, reason: ' Обмен сменами 28.12 ' });
      expect(r.warnings).toEqual([]);
      expect(r.schedule).toMatchObject({
        status: 'approved', statusLabel: 'Утверждён', versionNo: 2, approvedOn: todayIso(), submittedAt: null, scanFile: null, canAmend: false,
        amended: { reason: 'Обмен сменами 28.12', signedVersion: { id: v1.id, versionNo: 1 } },
      });
      const old = await svc.scheduleDetail(tx, c.actor, v1.id);
      expect(old).toMatchObject({ status: 'superseded', amended: null, scanFile: { id: scan.id } });
      expect(old.cells).toEqual(v1.cells);

      // Отметка перенесена с прежней датой у тех, чьи смены прежние; у двоих — заново.
      for (const m of r.schedule.members) expect(m.acknowledgedAt).toBe(m.userId === a.userId || m.userId === b.userId ? null : ackAt.get(m.userId));
      expect((await mySchedule(tx, a.userId)).pendingAck.map((x) => x.id)).toEqual([v2.id]);
      const calm = must(c.people.find((p) => p.id !== a.userId && p.id !== b.userId));
      expect((await mySchedule(tx, calm.id)).pendingAck).toEqual([]);
      expect((await dutyNow(tx, new Date('2026-12-28T08:00:00Z'))).current.map((x) => x.userId)).toEqual([b.userId]);
      expect(await tx.auditLog.count({ where: { entityId: v2.id, action: 'duty.schedule.amended' } })).toBe(1);

      // Причина не меняется; у черновика и без текста её быть не может.
      expect(await rawError(tx, `UPDATE duty_schedules SET amend_reason = 'x' WHERE id = '${v2.id}'`)).toMatch(/only supersede/);
      expect(await rawError(tx, `UPDATE duty_schedules SET amend_reason = 'x' WHERE id = '${v1.id}'`)).toMatch(/only supersede/);

      // Вторая правка подряд ссылается на ту же подписанную версию; скан к применённой прикладывается позже.
      const v3 = await wf.revise(tx, c.actor, v2.id, { version: r.schedule.version });
      expect(await rawError(tx, `UPDATE duty_schedules SET amend_reason = 'x' WHERE id = '${v3.id}'`)).toMatch(/amend_check/);
      let t = await svc.setCell(tx, c.actor, v3.id, { date: '2026-12-28', userId: a.userId, shiftId: c.day.id, version: v3.version });
      t = await svc.setCell(tx, c.actor, v3.id, { date: '2026-12-28', userId: b.userId, shiftId: c.night.id, version: t.version });
      const r3 = await wf.amend(tx, c.actor, v3.id, { version: t.version, reason: 'вернули как было' });
      expect(r3.schedule.amended?.signedVersion?.versionNo).toBe(1);
      const scan2 = await makeFileRow(tx, c.head.id, { name: 'scan2.pdf', mime: 'application/pdf' });
      expect((await wf.attachScan(tx, c.actor, v3.id, { version: r3.schedule.version, fileId: scan2.id })).scanFile?.id).toBe(scan2.id);
    }));
});
