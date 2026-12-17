// Выгрузки графика (docs/specs/duty.md, п. 9): по утверждённой форме и для анализа. Доступны всем с ib.work
// (на утверждении форму выгружают для подписи); каждая выгрузка — в журнал (duty.schedule.exported).
import { withTx, type Db } from '../../lib/db.js';
import { readDutyForm, readDutyRules } from '../../lib/duty-settings.js';
import { parseHm, timeColumnToMinutes } from '../../lib/duty-time.js';
import { badRequest, forbidden } from '../../lib/errors.js';
import { auditSettings } from '../settings/common.js';
import { analysisFileName, buildAnalysisWorkbook, buildFormWorkbook, formFileName, type FormShift } from './form-export.js';
import { periodDates } from './model.js';
import { loadSchedule, monthLabel, periodLabel, STATUS_LABEL, type DutyActor } from './service.js';

const iso = (d: Date) => d.toISOString().slice(0, 10);

/** Черновик и версию на утверждении выгружает только ведущий график (спецификация, п. 12); действующую — все с ib.work. */
async function loadForExport(db: Db, actor: DutyActor, id: string) {
  const s = await loadSchedule(db, id);
  if ((s.status === 'draft' || s.status === 'pending') && !actor.perms.has('duty.manage')) throw forbidden();
  return s;
}

async function audit(db: Db, actor: DutyActor, id: string, kind: 'form' | 'analysis', summary: string) {
  await withTx(db, (tx) => auditSettings(tx, actor, { action: 'duty.schedule.exported', entity: 'duty_schedule', entityId: id, summary, after: { kind } }));
}

export async function exportForm(db: Db, actor: DutyActor, id: string) {
  const s = await loadForExport(db, actor, id);
  const [form, rows] = await Promise.all([readDutyForm(db), db.dutyShiftType.findMany({ orderBy: [{ sortOrder: 'asc' }, { code: 'asc' }] })]);
  const shifts = rows.map((r) => ({ ...r, start: timeColumnToMinutes(r.startsAt), end: timeColumnToMinutes(r.endsAt) }));
  const used = new Set(s.assignments.map((a) => a.shiftTypeId));
  const pick = (night: boolean) => shifts.find((x) => (x.start > x.end) === night && used.has(x.id))
    ?? shifts.find((x) => (x.start > x.end) === night && !x.archivedAt);
  const night = pick(true);
  const day = pick(false);
  if (!night || !day) throw badRequest('NO_SHIFTS', 'В справочнике смен нет ночной или дневной смены');
  const asForm = (x: typeof night): FormShift => ({ id: x.id, formName: x.formName, formCaption: x.formCaption, startsAt: x.start, endsAt: x.end });
  const start = iso(s.periodStart);
  const wb = buildFormWorkbook({
    form: form.value, year: Number(start.slice(0, 4)), month: Number(start.slice(5, 7)) - 1, dates: periodDates(start, iso(s.periodEnd)),
    approverTitle: s.approverTitle, approverName: s.approverName, preparedByName: s.preparedByName,
    members: s.members.map((m) => ({ userId: m.userId, formName: m.formName, formPosition: m.formPosition })),
    night: asForm(night), day: asForm(day),
    cells: s.assignments.map((a) => ({ date: iso(a.date), userId: a.userId, shiftId: a.shiftTypeId })),
    absences: s.absences.map((a) => ({ userId: a.userId, dateFrom: iso(a.dateFrom), dateTo: iso(a.dateTo) })),
  });
  const buffer = Buffer.from(await wb.xlsx.writeBuffer());
  const fileName = formFileName(start, s.versionNo);
  await audit(db, actor, s.id, 'form', `Выгружен по форме график ${periodLabel(start, iso(s.periodEnd))}, версия ${s.versionNo}`);
  return { fileName, buffer };
}

export async function exportAnalysis(db: Db, actor: DutyActor, id: string) {
  const s = await loadForExport(db, actor, id);
  const [rules, rows] = await Promise.all([readDutyRules(db), db.dutyShiftType.findMany()]);
  const start = iso(s.periodStart);
  const wb = buildAnalysisWorkbook({
    label: monthLabel(start), versionNo: s.versionNo, statusLabel: STATUS_LABEL[s.status as keyof typeof STATUS_LABEL] ?? s.status,
    night: { from: parseHm(rules.value.nightFrom), to: parseHm(rules.value.nightTo) },
    shifts: rows.map((r) => ({ id: r.id, name: r.name, startsAt: timeColumnToMinutes(r.startsAt), endsAt: timeColumnToMinutes(r.endsAt) })),
    names: new Map(s.members.map((m) => [m.userId, m.user.fullName])),
    cells: s.assignments.map((a) => ({ date: iso(a.date), userId: a.userId, shiftId: a.shiftTypeId, source: a.source === 'manual' ? 'manual' as const : 'auto' as const })),
  });
  const buffer = Buffer.from(await wb.xlsx.writeBuffer());
  await audit(db, actor, s.id, 'analysis', `Выгружены смены графика ${periodLabel(start, iso(s.periodEnd))}, версия ${s.versionNo}, для анализа`);
  return { fileName: analysisFileName(start, s.versionNo), buffer };
}
