// Настенный монитор не видит инциденты и риски (1.18.0, ТЗ, п. 6.7): ни показателей, ни слайда, ни названий записей в
// заголовках задач и доказательств — в том числе когда сотрудник ИБ только что наполнил кэш. Данные вымышленные.
import { describe, expect, it } from 'vitest';
import { buildApp } from '../../app.js';
import { parseIpList } from '../../lib/ip-list.js';
import { addDaysIso, todayIso } from '../../lib/today.js';
import { argon2Hasher } from '../../lib/passwords.js';
import { FakeClock, TEST_PORTAL_URL, TEST_SECRET } from '../../test/helpers.js';
import { actorFor, inTx, makeUser, must, type Tx } from '../../test/db.js';
import { prismaAuditWriter } from '../audit/audit.js';
import { prismaAuthRepository } from '../auth/repository.prisma.js';
import { INCIDENT_REGISTER_KEY } from '../dashboard/incidents.js';
import { loadRegister } from '../registers/definition.js';
import * as records from '../registers/records.service.js';
import { RISK_REGISTER_KEY, riskField } from '../risks/definition.js';
import * as slides from './slides.service.js';

const PASSWORD = 'Test-Passw0rd-2099';
const NGINX = '172.31.250.6';
const WALL = '10.20.30.40';
const SECRET_RISK = 'Вымышленный риск для стены';
const SECRET_INCIDENT = 'Вымышленный инцидент для стены';
const date = (n: number) => new Date(`${addDaysIso(todayIso(), n)}T00:00:00Z`);

async function setup(tx: Tx) {
  const admin = await makeUser(tx, ['super_admin', 'ib_staff']);
  const actor = await actorFor(tx, admin.id);
  const reg = async (key: string) => loadRegister(tx, (await tx.register.findUniqueOrThrow({ where: { systemKey: key } })).id);
  const [risks, incidents] = [await reg(RISK_REGISTER_KEY), await reg(INCIDENT_REGISTER_KEY)];
  const add = (r: typeof risks, title: string) => records.createRecord(tx, actor, r.id, { values: { [must(r.fields.find((f) => f.isTitle)).id]: title } });
  const risk = await add(risks, SECRET_RISK);
  const incident = await add(incidents, SECRET_INCIDENT);
  // Дата пересмотра решения ОУР ставится решением; здесь — напрямую, только ради слайда.
  const row = await tx.registerRecord.findUniqueOrThrow({ where: { id: risk.id } });
  await tx.registerRecord.update({ where: { id: risk.id }, data: { values: { ...(row.values as object), [must(riskField(risks, 'reviewDue')).id]: addDaysIso(todayIso(), 5) } } });

  const item = async (catalogCode: string, systemKey: string) => (await tx.catalogItem.findUniqueOrThrow({ where: { catalogCode_systemKey: { catalogCode, systemKey } } })).id;
  const base = { statusId: await item('task_statuses', 'assigned'), priorityId: await item('task_priorities', 'normal'), categoryId: await item('task_categories', 'register'), assigneeId: admin.id, dueDate: date(-400) };
  for (const [r, rec, title] of [[risks, risk, SECRET_RISK], [incidents, incident, SECRET_INCIDENT]] as const) {
    const rule = await tx.registerAutomation.create({ data: { registerId: r.id, condition: { kind: 'overdue' }, action: { eventType: 'notify', recipients: [] } } });
    await tx.task.create({ data: { ...base, title: `Просрочено: ${title}`, source: 'automation', automationId: rule.id, recordId: rec.id } });
    const ev = await tx.evidence.create({ data: { kind: 'file', title: 'Акт стенда', recordId: rec.id, ownerId: admin.id, uploadedBy: admin.id, status: 'accepted', reviewedBy: admin.id, reviewedAt: new Date(), validUntil: date(3) } });
    await tx.task.create({ data: { ...base, title: `Обновить доказательство: ${title}`, source: 'evidence', evidenceId: ev.id, evidenceReason: 'expiring' } });
  }
  await tx.task.create({ data: { ...base, title: 'Обычная задача стены', source: 'manual' } });
  return { actor };
}

describe('настенный монитор без инцидентов и рисков', () => {
  it('после запроса сотрудника (общий кэш) и до него: в ответе монитору нет ни названий, ни показателей, ни слайда', () =>
    inTx(async (tx) => {
      await setup(tx);
      const hash = await argon2Hasher.hash(PASSWORD);
      const wall = await makeUser(tx, ['kiosk'], { passwordHash: hash });
      const staff = await makeUser(tx, ['ib_staff'], { passwordHash: hash });
      const clock = new FakeClock();
      const app = await buildApp({
        db: tx, repo: prismaAuthRepository(tx), audit: prismaAuditWriter(tx), hasher: argon2Hasher,
        sessionSecret: TEST_SECRET, portalUrl: TEST_PORTAL_URL, logger: { level: 'silent' }, now: clock.now,
        trustProxy: NGINX, kioskAllowedIps: parseIpList(WALL),
      });
      const via = (extra: Record<string, string> = {}) => ({ remoteAddress: NGINX, headers: { 'x-forwarded-for': WALL, ...extra } });
      const screen = async (login: string) => {
        const res = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { login, password: PASSWORD }, ...via() });
        expect(res.statusCode).toBe(200);
        const cookie = `ib_session=${res.cookies.find((c) => c.name === 'ib_session')?.value}`;
        const r = await app.inject({ url: '/api/v1/monitor', ...via({ cookie }) });
        expect(r.statusCode).toBe(200);
        return r;
      };
      const kinds = (r: { json: () => { slides: { kind: string }[] } }) => r.json().slides.map((s) => s.kind);

      const s1 = await screen(staff.login);
      expect(s1.body).toContain(SECRET_RISK);
      expect(s1.body).toContain(SECRET_INCIDENT);
      expect(kinds(s1)).toContain('risks');

      const w = await screen(wall.login);
      for (const hidden of [SECRET_RISK, SECRET_INCIDENT, 'incidents_30d', 'risks_no_decision']) expect(w.body, hidden).not.toContain(hidden);
      expect(kinds(w)).toEqual(['kpis', 'vulns', 'tasks', 'documents', 'evidence']);
      expect(w.body).toContain('Обычная задача стены');
      expect(w.body).toContain('tasks_overdue');

      // И обратно: сотрудник после монитора по-прежнему видит всё.
      expect((await screen(staff.login)).body).toContain(SECRET_RISK);
    }));

  it('слайд только из закрытых показателей на стене не показывается; настройки слайдов не меняются', () =>
    inTx(async (tx) => {
      const { actor } = await setup(tx);
      const s = await slides.createSlide(tx, actor, { kind: 'kpis', title: 'Только закрытые', seconds: 10, filter: { kpis: ['incidents_30d', 'risks_no_decision'] }, enabled: true, skipEmpty: false });
      expect((await slides.monitorScreen(tx, 'wall')).slides.map((x) => x.id)).not.toContain(s.id);
      expect((await slides.monitorScreen(tx)).slides.map((x) => x.id)).toContain(s.id);
      expect((await slides.listSlides(tx)).find((x) => x.id === s.id)).toMatchObject({ enabled: true, version: s.version });
    }));
});
