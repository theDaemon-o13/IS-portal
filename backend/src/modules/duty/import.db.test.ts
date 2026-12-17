// Импорт утверждённой формы (1.15.0, docs/specs/duty.md, п. 8): вымышленный файл test/fixtures/duty-form-2026-12.xlsx.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { diskFileStore } from '../../lib/file-store.js';
import { DEFAULT_DUTY_FORM } from '../../lib/duty-settings.js';
import { todayIso } from '../../lib/today.js';
import { actorFor, expectCode, inTx, lastAudit, makeUser, type Tx } from '../../test/db.js';
import { buildDutyForm, DEFAULT_FIXTURE } from '../../test/duty-form-fixture.js';
import { fileRefs, uploadFile } from '../files/service.js';
import * as exp from './export.service.js';
import { parseDutyForm } from './form-parse.js';
import * as imp from './import.service.js';
import * as svc from './service.js';

const root = mkdtempSync(join(tmpdir(), 'ibportal-duty-'));
const store = diskFileStore(root);
afterAll(() => rmSync(root, { recursive: true, force: true }));

const FIXTURE = readFileSync(new URL('../../../test/fixtures/duty-form-2026-12.xlsx', import.meta.url));
const NAMES = ['Тестов Алишер', 'Примеров Бахтиёр', 'Образцов Валиджон', 'Пробный Гафур'];
const STEPS = ['night', 'day', null, null];

async function setup(tx: Tx) {
  const head = await makeUser(tx, ['ib_staff', 'ib_head'], { fullName: 'Начальников Н. Н.' });
  const people = [];
  for (const fullName of NAMES) people.push(await makeUser(tx, ['soc'], { fullName }));
  const actor = await actorFor(tx, head.id);
  const file = await uploadFile(tx, store, actor, 'График декабрь.xlsx', FIXTURE);
  return { head, people, actor, file };
}

describe('Дежурство SOC: импорт утверждённой формы', () => {
  it('предпросмотр → применение: утверждённая версия 1, файл вложением; январь продолжает цикл', () =>
    inTx(async (tx) => {
      const c = await setup(tx);
      const p = await imp.importPreview(tx, store, c.actor, c.file.id);
      expect(p.period).toEqual({ periodStart: '2026-12-21', periodEnd: '2026-12-31' });
      expect(p.overlap).toBeNull();
      expect(p.rows.map((r) => r.match)).toEqual(c.people.map((x) => x.id));
      expect([p.approverTitle, p.approverName, p.preparedByName]).toEqual(['Раиси Раёсати ҶСП "Намуна"', 'Образцов В.', 'Пробный Г.']);

      const body = {
        fileId: c.file.id, year: null, month: null, approvedOn: todayIso(),
        approverTitle: p.approverTitle, approverName: p.approverName, preparedByName: p.preparedByName,
        members: p.rows.map((r) => ({ line: r.line, userId: r.match })),
      };
      await expectCode(imp.importApply(tx, store, c.actor, { ...body, members: body.members.slice(1) }), 'UNMATCHED_MEMBERS');

      const s = await imp.importApply(tx, store, c.actor, body);
      expect([s.status, s.imported, s.versionNo]).toEqual(['approved', true, 1]);
      expect(s.cells).toHaveLength(DEFAULT_FIXTURE.people.reduce((n, x) => n + x.nights.length + x.days.length, 0));
      expect(s.checks.blocking).toBe(0);
      expect(s.members.map((m) => m.formName)).toEqual(['Тестов А', 'Примеров Б', 'Образцов В', 'Пробный Г']);
      expect(await lastAudit(tx)).toMatchObject({ action: 'duty.schedule.imported', entityId: s.id });
      expect((await fileRefs(tx, c.file.id)).map((r) => r.kind)).toContain('duty_schedule');
      const row = await tx.dutySchedule.findUniqueOrThrow({ where: { id: s.id } });
      expect(row.sourceFileId).toBe(c.file.id);

      // Выгрузка по форме: имя файла, те же смены; запись в журнал.
      const out = await exp.exportForm(tx, c.actor, s.id);
      expect(out.fileName).toBe('График_SOC_2026-12_v1.xlsx');
      const back = await parseDutyForm(out.buffer, DEFAULT_DUTY_FORM);
      expect(back.rows.map((r) => [r.formName, r.nights, r.days])).toEqual(DEFAULT_FIXTURE.people.map((x) => [x.name, x.nights, x.days]));
      expect(await lastAudit(tx)).toMatchObject({ action: 'duty.schedule.exported', entityId: s.id });
      expect((await exp.exportAnalysis(tx, c.actor, s.id)).fileName).toBe('Смены_SOC_2026-12_v1.xlsx');

      // Январь: мастер продолжает цикл декабря, на стыке ни пробелов, ни короткого отдыха.
      const pv = await svc.wizardPreview(tx, { periodStart: '2027-01-01', periodEnd: '2027-01-31', steps: STEPS, absences: [], members: c.people.map((x) => ({ userId: x.id, phase: null })) });
      expect(pv.members.every((m) => m.origin === 'continued')).toBe(true);
      expect(pv.checks).toMatchObject({ blocking: 0, warnings: 0 });

      // Повторный импорт того же месяца — пересечение периода.
      const again = await uploadFile(tx, store, c.actor, 'копия.xlsx', FIXTURE);
      await expectCode(imp.importApply(tx, store, c.actor, { ...body, fileId: again.id }), 'PERIOD_OVERLAP');
      expect((await imp.importPreview(tx, store, c.actor, again.id)).overlap).toMatch(/пересекается/);
    }));

  it('нет месяца в заголовке — спрашивается; чужой файл и не .xlsx — отказ', () =>
    inTx(async (tx) => {
      const c = await setup(tx);
      const noMonth = await uploadFile(tx, store, c.actor, 'без месяца.xlsx', await buildDutyForm({ ...DEFAULT_FIXTURE, monthWord: null }));
      const p = await imp.importPreview(tx, store, c.actor, noMonth.id);
      expect(p.period).toBeNull();
      const body = {
        fileId: noMonth.id, year: null, month: null, approvedOn: todayIso(), approverTitle: '', approverName: '', preparedByName: '',
        members: p.rows.map((r) => ({ line: r.line, userId: r.match })),
      };
      await expectCode(imp.importApply(tx, store, c.actor, body), 'MONTH_REQUIRED');
      // В ноябре нет 31-го, а в шапке 21…31.
      await expectCode(imp.importApply(tx, store, c.actor, { ...body, year: 2026, month: 10 }), 'BAD_PERIOD');
      const s = await imp.importApply(tx, store, c.actor, { ...body, year: 2026, month: 9 });
      expect([s.periodStart, s.periodEnd]).toEqual(['2026-10-21', '2026-10-31']);

      const other = await actorFor(tx, (await makeUser(tx, ['ib_staff', 'ib_head'])).id);
      await expectCode(imp.importPreview(tx, store, other, c.file.id), 'FILE_NOT_YOURS');
      const txt = await uploadFile(tx, store, c.actor, 'note.txt', Buffer.from('просто текст'));
      await expectCode(imp.importPreview(tx, store, c.actor, txt.id), 'BAD_FILE');
    }));
});
