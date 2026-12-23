// Отчёты (1.18.0, ADR-0059) по настоящим маршрутам: кто что видит, изоляция аудита и отчётов регулятору, файлы по
// прямой ссылке, журнал, жизненный цикл, 409. Все данные вымышленные.
import { Readable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { buildApp } from '../../app.js';
import type { FileStore } from '../../lib/file-store.js';
import { parseIpList } from '../../lib/ip-list.js';
import { argon2Hasher } from '../../lib/passwords.js';
import { inTxLong, makeUser, must, type Tx } from '../../test/db.js';
import { tinyPdf } from '../../test/files-fixture.js';
import { FakeClock, TEST_PORTAL_URL, TEST_SECRET } from '../../test/helpers.js';
import { prismaAuditWriter } from '../audit/audit.js';
import { prismaAuthRepository } from '../auth/repository.prisma.js';
import { REPORT_TYPES, type ReportType } from './access.js';

const PASSWORD = 'Test-Passw0rd-2099';
const ADDR = '10.20.30.40';
const SECRET_TITLE = 'Вымышленное название отчёта';
const SECRET_FILE = 'vymyshlennoe-imya.pdf';

function memoryStore(): FileStore {
  const m = new Map<string, Buffer>();
  let n = 0;
  return {
    root: '', size: (k) => Promise.resolve(must(m.get(k)).length), open: (k) => Readable.from(must(m.get(k))) as ReturnType<FileStore['open']>,
    put: (d) => { const k = `2099/01/00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`; m.set(k, d); return Promise.resolve(k); },
  };
}

type Method = 'GET' | 'POST' | 'PATCH' | 'DELETE';
interface Res { status: number; body: string; json: any } // eslint-disable-line @typescript-eslint/no-explicit-any
type Call = (method: Method, url: string, payload?: object | Buffer, headers?: Record<string, string>) => Promise<Res>;

async function world(tx: Tx) {
  const hash = await argon2Hasher.hash(PASSWORD);
  const app = await buildApp({
    db: tx, repo: prismaAuthRepository(tx), audit: prismaAuditWriter(tx), hasher: argon2Hasher, sessionSecret: TEST_SECRET, portalUrl: TEST_PORTAL_URL,
    logger: { level: 'silent' }, now: new FakeClock().now, kioskAllowedIps: parseIpList(ADDR), files: memoryStore(), docUrlPrefix: 'https://office.test/',
  });
  const login = async (roles: string[]): Promise<{ id: string; call: Call }> => {
    const u = await makeUser(tx, roles, { passwordHash: hash });
    const res = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { login: u.login, password: PASSWORD }, remoteAddress: ADDR });
    expect(res.statusCode, `${roles.join()} ${res.body}`).toBe(200);
    const cookie = `ib_session=${res.cookies.find((c) => c.name === 'ib_session')?.value}`;
    return {
      id: u.id,
      call: async (method, url, payload, headers = {}) => {
        const type = Buffer.isBuffer(payload) ? { 'content-type': 'application/octet-stream' } : {};
        const r = await app.inject({ method, url: `/api/v1${url}`, remoteAddress: ADDR, headers: { cookie, ...type, ...headers }, ...(payload ? { payload } : {}) });
        let json: unknown = null;
        try { json = JSON.parse(r.body); } catch { /* файл */ }
        return { status: r.statusCode, body: r.body, json };
      },
    };
  };
  const shift = await tx.dutyShiftType.findFirstOrThrow({ where: { archivedAt: null } });
  const input = (type: ReportType, over: object = {}) => ({
    type, title: `${SECRET_TITLE} ${type}`, periodStart: type === 'soc_shift' ? '2099-02-03' : '2099-01-01', periodEnd: type === 'soc_shift' ? '2099-02-03' : '2099-03-31',
    ...(type === 'soc_shift' ? { shiftTypeId: shift.id } : {}), ...over,
  });
  const upload = (call: Call, id: string, name = SECRET_FILE, data = tinyPdf()) => call('POST', `/reports/${id}/files`, data, { 'x-file-name': encodeURIComponent(name) });
  return { login, input, upload, shift };
}
const ok = (r: Res, status = 200) => { expect(r.status, r.body).toBe(status); return r.json; };
const fails = (r: Res, status: number, code?: string) => { expect(r.status, r.body).toBe(status); if (code) expect(r.json.error.code).toBe(code); };

describe('отчёты: кто что видит', () => {
  it('матрица: роль × тип × список, карточка, файл, правка', () => inTxLong(async (tx) => {
    const w = await world(tx);
    const head = await w.login(['ib_staff', 'ib_head']);
    const drafts = {} as Record<ReportType, { id: string; fileId: string }>;
    const finals = {} as Record<ReportType, { id: string; fileId: string }>;
    for (const type of REPORT_TYPES) {
      for (const [bag, over] of [[drafts, type === 'soc_shift' ? { periodStart: '2099-02-04', periodEnd: '2099-02-04' } : {}], [finals, {}]] as const) {
        const r = ok(await head.call('POST', '/reports', w.input(type, over)), 201);
        const f = ok(await w.upload(head.call, r.id), 201);
        bag[type] = { id: r.id, fileId: f.files[0].file.id };
        if (bag === finals) ok(await head.call('POST', `/reports/${r.id}/finalize`, { version: f.version }));
      }
    }
    const open: ReportType[] = ['soc_shift', 'quarterly', 'risk'];
    const all = [...REPORT_TYPES];
    const matrix: { roles: string[]; finals: readonly ReportType[]; drafts: readonly ReportType[]; edit: readonly ReportType[] }[] = [
      { roles: ['ib_staff', 'ib_head'], finals: all, drafts: all, edit: all },
      { roles: ['ib_staff'], finals: open, drafts: [], edit: [] },
      { roles: ['soc'], finals: ['soc_shift'], drafts: ['soc_shift'], edit: ['soc_shift'] },
      { roles: ['ib_staff', 'soc'], finals: open, drafts: ['soc_shift'], edit: ['soc_shift'] },
    ];
    for (const m of matrix) {
      const u = await w.login(m.roles);
      const list = ok(await u.call('GET', '/reports?limit=200'));
      const want = [...m.finals.map((t) => finals[t].id), ...m.drafts.map((t) => drafts[t].id)].sort();
      expect(list.items.map((x: { id: string }) => x.id).sort(), m.roles.join()).toEqual(want);
      expect(list.total).toBe(want.length);
      expect(list.counts.reduce((s: number, c: { count: number }) => s + c.count, 0)).toBe(want.length);
      if (!m.finals.includes('audit')) expect(JSON.stringify(list)).not.toMatch(/audit|regulator|аудита|регулятору/);
      expect(ok(await u.call('GET', '/reports/options')).types.map((t: { type: string }) => t.type)).toEqual(m.edit);
      for (const t of all) {
        for (const [bag, seen] of [[finals, m.finals], [drafts, m.drafts]] as const) {
          const st = seen.includes(t) ? 200 : 404;
          expect((await u.call('GET', `/reports/${bag[t].id}`)).status, `${m.roles.join()} ${t}`).toBe(st);
          expect((await u.call('GET', `/files/${bag[t].fileId}`)).status).toBe(st);
          expect((await u.call('GET', `/files/${bag[t].fileId}/content`)).status).toBe(st);
        }
        // Изменяющие маршруты: чужой и невидимый отчёт — 403 или 404, ничего не меняется.
        if (!m.edit.includes(t)) {
          const { id } = drafts[t];
          for (const [method, url, body] of [
            ['PATCH', '', { version: 1, title: 'x' }], ['POST', '/finalize', { version: 1 }], ['POST', '/versions', { version: 1, comment: 'x' }], ['DELETE', '?version=1', undefined],
            ['POST', '/archive', { version: 1, archived: true }], ['POST', '/viewers', { userIds: [u.id] }], ['DELETE', `/viewers/${u.id}`, undefined],
          ] as const) expect([403, 404], `${m.roles.join()} ${t} ${url}`).toContain((await u.call(method, `/reports/${id}${url}`, body)).status);
          expect([403, 404]).toContain((await w.upload(u.call, id)).status);
          expect((await u.call('POST', '/reports', w.input(t))).status).toBe(403);
        }
      }
    }
    expect(await tx.report.count({ where: { title: 'x' } })).toBe(0);

    // Без прав раздела — 403 на всех маршрутах, файл — 404 или 403.
    for (const roles of [['super_admin'], ['doc_reader'], ['assessment'], ['kiosk'], ['portal_admin']]) {
      const u = await w.login(roles);
      const { id } = finals.quarterly;
      for (const [method, url, body] of [
        ['GET', '/reports', undefined], ['GET', '/reports/options', undefined], ['GET', `/reports/duty?date=2099-01-01&shiftTypeId=${w.shift.id}`, undefined], ['GET', '/reports/viewer-candidates', undefined],
        ['GET', `/reports/${id}`, undefined], ['POST', '/reports', w.input('quarterly')], ['PATCH', `/reports/${id}`, { version: 1 }], ['DELETE', `/reports/${id}?version=1`, undefined],
        ['POST', `/reports/${id}/finalize`, { version: 1 }], ['POST', `/reports/${id}/versions`, { version: 1, comment: 'x' }], ['POST', `/reports/${id}/archive`, { version: 1, archived: true }],
        ['POST', `/reports/${id}/viewers`, { userIds: [u.id] }], ['DELETE', `/reports/${id}/viewers/${u.id}`, undefined], ['DELETE', `/reports/${id}/files/${id}`, undefined],
      ] as const) expect((await u.call(method, url, body)).status, `${roles.join()} ${method} ${url}`).toBe(403);
      expect((await w.upload(u.call, id)).status).toBe(403);
      expect([403, 404]).toContain((await u.call('GET', `/files/${finals.quarterly.fileId}/content`)).status);
    }
  }));

  it('аудит: назначенный видит готовую версию и файл, не видит черновик; после отзыва — 404 сразу', () => inTxLong(async (tx) => {
    const w = await world(tx);
    const [head, staff, soc] = [await w.login(['ib_staff', 'ib_head']), await w.login(['ib_staff']), await w.login(['soc'])];
    const r = ok(await head.call('POST', '/reports', w.input('audit', { onlyofficeUrl: 'https://office.test/a' })), 201);
    const fileId = ok(await w.upload(head.call, r.id), 201).files[0].file.id;
    expect(ok(await head.call('GET', '/reports/viewer-candidates')).items.map((x: { id: string }) => x.id)).toEqual(expect.arrayContaining([staff.id, soc.id]));
    const admin = await w.login(['super_admin']);
    fails(await head.call('POST', `/reports/${r.id}/viewers`, { userIds: [admin.id] }), 400, 'BAD_VIEWER');
    expect(ok(await head.call('POST', `/reports/${r.id}/viewers`, { userIds: [staff.id, soc.id] })).viewers).toHaveLength(2);
    for (const u of [staff, soc]) fails(await u.call('GET', `/reports/${r.id}`), 404);
    fails(await staff.call('GET', `/files/${fileId}`), 404);

    ok(await head.call('POST', `/reports/${r.id}/finalize`, { version: 1 }));
    for (const u of [staff, soc]) {
      const card = ok(await u.call('GET', `/reports/${r.id}`));
      expect(card).toMatchObject({ viewers: null, canEdit: false, can: { edit: false, newVersion: false, archive: false, grant: false } });
      expect(ok(await u.call('GET', '/reports?type=audit')).total).toBe(1);
      expect((await u.call('GET', `/files/${fileId}/content`)).status).toBe(200);
      expect((await u.call('PATCH', `/reports/${r.id}`, { version: 2, title: 'x' })).status).toBe(403);
    }
    // Черновик исправления назначенный не видит — ни карточки, ни строки, ни версии в списке.
    const v2 = ok(await head.call('POST', `/reports/${r.id}/versions`, { version: 2, comment: 'Уточнён вывод' }), 201);
    expect(v2).toMatchObject({ versionNo: 2, number: r.number, status: 'draft', files: [{ file: { id: fileId } }] });
    fails(await staff.call('GET', `/reports/${v2.id}`), 404);
    expect(ok(await staff.call('GET', `/reports/${r.id}`)).versions).toHaveLength(1);
    expect(ok(await staff.call('GET', '/reports?status=draft')).total).toBe(0);

    ok(await head.call('DELETE', `/reports/${r.id}/viewers/${staff.id}`));
    fails(await staff.call('GET', `/reports/${r.id}`), 404);
    fails(await staff.call('GET', `/files/${fileId}/content`), 404);
    expect(JSON.stringify(ok(await staff.call('GET', '/reports')))).not.toMatch(/audit/);
    expect((await soc.call('GET', `/reports/${r.id}`)).status).toBe(200);
    fails(await head.call('DELETE', `/reports/${r.id}/viewers/${staff.id}`), 409, 'VIEWER_REVOKED');
    expect(await tx.reportViewer.count({ where: { userId: staff.id } })).toBe(1);
    const q = ok(await head.call('POST', '/reports', w.input('quarterly')), 201);
    fails(await head.call('POST', `/reports/${q.id}/viewers`, { userIds: [staff.id] }), 409, 'REPORT_OPEN_TYPE');
  }));

  it('журнал: только тип и номер; записи об отчёте и файле видит тот, кому открыт отчёт', () => inTxLong(async (tx) => {
    const w = await world(tx);
    const head = await w.login(['ib_staff', 'ib_head']);
    const auditor = await w.login(['super_admin']); // audit.view и ib.work, но прав на отчёты нет
    const r = ok(await head.call('POST', '/reports', w.input('audit')), 201);
    const card = ok(await w.upload(head.call, r.id), 201);
    const fileId = card.files[0].file.id;
    ok(await head.call('PATCH', `/reports/${r.id}`, { version: 1, title: `${SECRET_TITLE} новое`, letter: { subject: SECRET_TITLE } }));
    expect((await head.call('GET', `/files/${fileId}/content`)).status).toBe(200);
    const meta = ok(await head.call('GET', `/files/${fileId}`));
    expect(meta.refs).toEqual([{ kind: 'report', id: r.id, label: `Отчёт аудита № ${r.number}` }]);
    ok(await head.call('DELETE', `/reports/${r.id}/files/${card.files[0].id}`));

    const rows = await tx.auditLog.findMany({ where: { userId: head.id, entity: { in: ['report', 'file'] } } });
    expect(rows.map((x) => x.action)).toEqual(expect.arrayContaining(['report.created', 'report.updated', 'report.file_added', 'report.file_removed', 'file.uploaded', 'file.downloaded', 'file.deleted']));
    const text = JSON.stringify(rows.map((x) => x.diff));
    expect(text).not.toContain(SECRET_TITLE);
    expect(text).not.toContain(SECRET_FILE);

    const mine = ok(await head.call('GET', `/audit?limit=200&userId=${head.id}`)).items.map((x: { action: string }) => x.action);
    expect(mine).toEqual(expect.arrayContaining(['report.created', 'file.uploaded']));
    const other = ok(await auditor.call('GET', `/audit?limit=200&userId=${head.id}`)).items.map((x: { action: string }) => x.action);
    expect(other).toContain('auth.login');
    expect(other.filter((a: string) => /^(report|file)\./.test(a))).toEqual([]);
    expect(JSON.stringify(ok(await auditor.call('GET', '/audit/facets')))).not.toContain('report.');
    expect(ok(await head.call('GET', `/reports/${r.id}`)).history[0].summary).toContain(`Отчёт аудита № ${r.number}`);
  }));
});

describe('отчёты: жизненный цикл', () => {
  it('черновик → готов → исправление → заменён; чужая версия — 409; готовый не меняется', () => inTxLong(async (tx) => {
    const w = await world(tx);
    const { call } = await w.login(['ib_staff', 'ib_head']);
    const r = ok(await call('POST', '/reports', w.input('quarterly')), 201);
    fails(await call('POST', `/reports/${r.id}/finalize`, { version: 1 }), 400, 'REPORT_EMPTY');
    fails(await call('PATCH', `/reports/${r.id}`, { version: 1, onlyofficeUrl: 'https://other.test/x' }), 400, 'BAD_URL');
    const p = ok(await call('PATCH', `/reports/${r.id}`, { version: 1, onlyofficeUrl: 'https://office.test/x', letter: { subject: 'Тема', on: '2099-04-02' } }));
    expect(p).toMatchObject({ version: 2, letter: { subject: 'Тема', on: '2099-04-02' } });
    fails(await call('PATCH', `/reports/${r.id}`, { version: 1, title: 'x' }), 409, 'VERSION_CONFLICT');
    expect(ok(await call('PATCH', `/reports/${r.id}`, { version: 2, title: p.title })).version, 'без изменений версия не растёт').toBe(2);
    fails(await call('POST', `/reports/${r.id}/versions`, { version: 2, comment: 'x' }), 409, 'REPORT_NOT_FINAL');
    const f = ok(await call('POST', `/reports/${r.id}/finalize`, { version: 2 }));
    expect(f).toMatchObject({ status: 'final', can: { edit: false, delete: false, newVersion: true, archive: true } });
    fails(await call('PATCH', `/reports/${r.id}`, { version: 3, title: 'x' }), 409, 'REPORT_FINAL');
    fails(await call('DELETE', `/reports/${r.id}?version=3`), 409, 'REPORT_FINAL');
    fails(await w.upload(call, r.id), 409, 'REPORT_FINAL');

    fails(await call('POST', `/reports/${r.id}/versions`, { version: 3, comment: ' ' }), 400, 'NO_COMMENT');
    const d = ok(await call('POST', `/reports/${r.id}/versions`, { version: 3, comment: 'Первая попытка' }), 201);
    fails(await call('POST', `/reports/${r.id}/versions`, { version: 3, comment: 'Ещё' }), 409, 'REPORT_HAS_DRAFT');
    fails(await call('POST', `/reports/${r.id}/archive`, { version: 3, archived: true }), 409, 'REPORT_HAS_DRAFT');
    // Удалили черновик исправления — прежняя версия действует, исправление можно начать снова.
    expect(ok(await call('DELETE', `/reports/${d.id}?version=1`))).toEqual({ openId: r.id });
    fails(await call('GET', `/reports/${d.id}`), 404);
    const v2 = ok(await call('POST', `/reports/${r.id}/versions`, { version: 3, comment: 'Уточнены числа' }), 201);
    ok(await call('POST', `/reports/${v2.id}/finalize`, { version: 1 }));
    const old = ok(await call('GET', `/reports/${r.id}`));
    expect(old).toMatchObject({ status: 'superseded', can: { newVersion: false, archive: false } });
    expect(old.versions.map((v: { versionNo: number; status: string }) => [v.versionNo, v.status])).toEqual([[2, 'final'], [1, 'superseded']]);
    expect(ok(await call('GET', '/reports')).items.map((x: { id: string }) => x.id)).toEqual([v2.id]);

    ok(await call('POST', `/reports/${v2.id}/archive`, { version: 2, archived: true }));
    expect([ok(await call('GET', '/reports')).total, ok(await call('GET', '/reports?archived=1')).total]).toEqual([0, 1]);
    fails(await call('POST', `/reports/${v2.id}/versions`, { version: 3, comment: 'x' }), 409, 'REPORT_ARCHIVED');
    ok(await call('POST', `/reports/${v2.id}/archive`, { version: 3, archived: false }));
  }));

  it('письмо необязательно: отчёт создаётся без него, правка без письма заполненное сохраняет, новая версия переносит', () => inTxLong(async (tx) => {
    const w = await world(tx);
    const { call } = await w.login(['ib_staff', 'ib_head']);
    const empty = { subject: '', to: '', number: '', on: null, body: '' };
    expect(ok(await call('POST', '/reports', w.input('risk')), 201).letter).toEqual(empty);
    const letter = { subject: 'Тема', to: 'Получатель', number: '1-Т', on: '2099-04-02', body: 'Текст' };
    const r = ok(await call('POST', '/reports', w.input('quarterly', { letter, onlyofficeUrl: 'https://office.test/x' })), 201);
    // Так отправляет форма: поля письма в запросе нет.
    const p = ok(await call('PATCH', `/reports/${r.id}`, { version: 1, title: 'Новое название', summary: 'Кратко', onlyofficeUrl: 'https://office.test/y' }));
    expect(p).toMatchObject({ version: 2, title: 'Новое название', letter });
    ok(await call('POST', `/reports/${r.id}/finalize`, { version: 2 }));
    expect(ok(await call('POST', `/reports/${r.id}/versions`, { version: 3, comment: 'Уточнение' }), 201).letter).toEqual(letter);
  }));

  it('период и смена: ровно квартал, один отчёт на смену, дежурный — из действующего графика', () => inTxLong(async (tx) => {
    const w = await world(tx);
    const { call, id: socId } = await w.login(['soc']);
    const head = await w.login(['ib_staff', 'ib_head']);
    fails(await head.call('POST', '/reports', w.input('quarterly', { periodEnd: '2099-04-30' })), 400, 'BAD_PERIOD');
    fails(await head.call('POST', '/reports', w.input('risk', { periodStart: '2099-02-30' })), 400, 'BAD_DATE');
    fails(await call('POST', '/reports', w.input('soc_shift', { shiftTypeId: undefined })), 400, 'NO_SHIFT');
    const sid = '00000000-0000-4000-8000-0000000000aa';
    await tx.dutySchedule.create({ data: { id: sid, seriesId: sid, team: 'soc', periodStart: new Date('2099-02-01'), periodEnd: new Date('2099-02-28'), status: 'draft', createdBy: head.id } });
    await tx.dutyScheduleMember.create({ data: { scheduleId: sid, userId: socId, sortOrder: 1, formName: 'Тест', formPosition: '' } });
    await tx.dutyAssignment.create({ data: { scheduleId: sid, userId: socId, date: new Date('2099-02-03'), shiftTypeId: w.shift.id, source: 'auto' } });
    const duty = async () => ok(await call('GET', `/reports/duty?date=2099-02-03&shiftTypeId=${w.shift.id}`)).user?.id ?? null;
    expect(await duty(), 'черновик графика не в счёт').toBeNull();
    await tx.dutySchedule.update({ where: { id: sid }, data: { status: 'pending', submittedAt: new Date(), submittedBy: head.id } });
    await tx.dutySchedule.update({ where: { id: sid }, data: { status: 'approved', approvedOn: new Date('2099-02-01'), approvedMarkedBy: head.id } });
    expect(await duty()).toBe(socId);
    const r = ok(await call('POST', '/reports', w.input('soc_shift')), 201);
    expect(r).toMatchObject({ dutyUser: { id: socId }, shiftName: w.shift.name });
    fails(await call('POST', '/reports', w.input('soc_shift')), 409, 'SHIFT_REPORT_EXISTS');
    const other = ok(await call('POST', '/reports', w.input('soc_shift', { periodStart: '2099-02-05', periodEnd: '2099-02-05' })), 201);
    fails(await call('PATCH', `/reports/${other.id}`, { version: 1, periodStart: '2099-02-03', periodEnd: '2099-02-03' }), 409, 'SHIFT_REPORT_EXISTS');
    // Удалённый черновик смену освобождает.
    ok(await call('DELETE', `/reports/${r.id}?version=1`));
    ok(await call('POST', '/reports', w.input('soc_shift')), 201);
    // Архив и чужие типы SOC не ведёт.
    fails(await call('POST', `/reports/${other.id}/archive`, { version: 1, archived: true }), 403);
  }));

  it('файлы: письма не принимаются с подсказкой, тип — по содержимому, убранный файл не открыть', () => inTxLong(async (tx) => {
    const w = await world(tx);
    const { call } = await w.login(['soc']);
    const r = ok(await call('POST', '/reports', w.input('soc_shift')), 201);
    for (const name of ['письмо.eml', 'письмо.MSG']) {
      const x = await w.upload(call, r.id, name, Buffer.from('Subject: x'));
      fails(x, 400, 'BAD_FILE_TYPE');
      expect(x.json.error.message).toBe('Письма (.eml, .msg) не принимаются. Сохраните письмо в PDF и приложите его');
    }
    fails(await w.upload(call, r.id, 'не-pdf.pdf', Buffer.from('просто текст')), 400, 'FILE_TYPE_MISMATCH');
    const c = ok(await w.upload(call, r.id), 201);
    const link = c.files[0];
    expect(ok(await call('DELETE', `/reports/${r.id}/files/${link.id}`)).files).toEqual([]);
    fails(await call('DELETE', `/reports/${r.id}/files/${link.id}`), 409, 'FILE_REMOVED');
    fails(await call('GET', `/files/${link.file.id}/content`), 404);
  }));

  it('список: порции без повторов и пропусков, поиск по номеру и названию, период', () => inTxLong(async (tx) => {
    const w = await world(tx);
    const { call } = await w.login(['ib_staff', 'ib_head']);
    const made: { id: string; number: number }[] = [];
    for (let i = 0; i < 7; i++) made.push(ok(await call('POST', '/reports', w.input('risk', { title: `Сводка ${i}%`, periodEnd: i % 2 ? '2099-03-31' : '2099-05-31' })), 201));
    const seen: string[] = [];
    let cursor = '';
    do {
      const p = ok(await call('GET', `/reports?limit=3${cursor ? `&cursor=${cursor}` : ''}`));
      expect(p.total).toBe(7);
      seen.push(...p.items.map((x: { id: string }) => x.id));
      cursor = p.nextCursor ?? '';
    } while (cursor);
    expect(new Set(seen).size).toBe(7);
    expect(seen).toHaveLength(7);
    expect(ok(await call('GET', `/reports?q=${encodeURIComponent('сводка 3%')}`)).total).toBe(1);
    expect(ok(await call('GET', `/reports?q=${encodeURIComponent(`№${must(made[2]).number}`)}`)).items[0].id).toBe(must(made[2]).id);
    expect(ok(await call('GET', '/reports?from=2099-04-01')).total).toBe(4);
  }));
});
