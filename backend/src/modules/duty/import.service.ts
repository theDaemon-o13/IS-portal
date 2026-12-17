// Импорт утверждённой формы графика (.xlsx, docs/specs/duty.md, п. 8): файл загружен через POST /files, здесь —
// предпросмотр (разбор, сопоставление ФИО с подсказкой по фамилии) и применение: серия с версией 1 сразу в статусе
// «Утверждён», imported = true, файл — source_file_id. Применение разбирает файл заново: предпросмотр — только подсказка.
import { randomUUID } from 'node:crypto';
import type { Readable } from 'node:stream';
import { withTx, type Db } from '../../lib/db.js';
import { readDutyForm } from '../../lib/duty-settings.js';
import { badRequest, notFound } from '../../lib/errors.js';
import type { FileStore } from '../../lib/file-store.js';
import { MIME_BY_EXT } from '../../lib/file-type.js';
import { todayIso } from '../../lib/today.js';
import { workUsersWhere } from '../../lib/work-users.js';
import { auditSettings } from '../settings/common.js';
import { FormParseError, normTj, parseDutyForm, type ParsedForm } from './form-parse.js';
import {
  assertNoOverlap, assertWorkUsers, formNameOf, loadShifts, lockTeam, periodLabel, scheduleDetail, TEAM, type DutyActor,
} from './service.js';

const XLSX = MIME_BY_EXT.xlsx;

const readAll = async (stream: Readable): Promise<Buffer> => {
  const parts: Buffer[] = [];
  for await (const chunk of stream) parts.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array));
  return Buffer.concat(parts);
};

const pad = (n: number) => String(n).padStart(2, '0');
const daysInMonth = (year: number, month: number) => new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
const dateOf = (iso: string) => new Date(`${iso}T00:00:00Z`);

async function loadForm(db: Db, store: FileStore, actor: DutyActor, fileId: string) {
  const f = await db.file.findUnique({ where: { id: fileId } });
  if (!f || f.deletedAt) throw notFound('Файл');
  if (f.uploadedBy !== actor.id) throw badRequest('FILE_NOT_YOURS', 'Приложите файл, который вы загрузили');
  if (f.mime !== XLSX) throw badRequest('BAD_FILE', 'Утверждённая форма — файл .xlsx');
  const form = await readDutyForm(db);
  try {
    return { file: f, parsed: await parseDutyForm(await readAll(store.open(f.storageKey)), form.value) };
  } catch (e) {
    if (e instanceof FormParseError) throw badRequest('BAD_FORM', e.message);
    throw e;
  }
}

/** Период по месяцу, году и номерам дней шапки; дни вне месяца — ошибка. */
function periodOf(parsed: ParsedForm, year: number, month: number) {
  const first = parsed.dayNumbers[0] ?? 1;
  const last = parsed.dayNumbers[parsed.dayNumbers.length - 1] ?? first;
  if (last > daysInMonth(year, month)) throw badRequest('BAD_PERIOD', `В шапке ${last}-е число, а в месяце ${daysInMonth(year, month)} дней`);
  return { periodStart: `${year}-${pad(month + 1)}-${pad(first)}`, periodEnd: `${year}-${pad(month + 1)}-${pad(last)}` };
}

const surname = (s: string) => normTj(s).split(/[\s.]+/)[0] ?? '';

/** Предпросмотр: что прочитано, подсказки сопоставления (точно — «Фамилия И» как в форме; иначе по фамилии). */
export async function importPreview(db: Db, store: FileStore, actor: DutyActor, fileId: string) {
  const { file, parsed } = await loadForm(db, store, actor, fileId);
  const users = await db.user.findMany({ where: workUsersWhere(), select: { id: true, fullName: true }, orderBy: { fullName: 'asc' } });
  const rows = parsed.rows.map((r) => {
    const exact = users.filter((u) => normTj(formNameOf(u.fullName)) === normTj(r.formName));
    const bySurname = users.filter((u) => surname(u.fullName) === surname(r.formName));
    return {
      line: r.line, formName: r.formName, formPosition: r.formPosition, nights: r.nights, days: r.days,
      match: exact.length === 1 ? exact[0]?.id ?? null : bySurname.length === 1 ? bySurname[0]?.id ?? null : null,
      suggestions: (exact.length ? exact : bySurname).map((u) => ({ userId: u.id, fullName: u.fullName })),
    };
  });
  let period: { periodStart: string; periodEnd: string } | null = null;
  let overlap: string | null = null;
  const warnings = [...parsed.warnings];
  if (parsed.month !== null && parsed.year !== null) {
    try {
      period = periodOf(parsed, parsed.year, parsed.month);
      await assertNoOverlap(db, period.periodStart, period.periodEnd);
    } catch (e) {
      if (e instanceof Error && 'code' in e && (e as { code: string }).code === 'PERIOD_OVERLAP') overlap = e.message;
      else if (e instanceof Error) warnings.push(e.message);
    }
  } else warnings.push('Месяц и год в заголовке не найдены — укажите их');
  const both = parsed.rows.flatMap((r) => r.nights.filter((d) => r.days.includes(d)).map((d) => `${r.formName}: ${d}-е — и ночь, и день`));
  return {
    fileId: file.id, fileName: file.originalName, sheet: parsed.sheet,
    month: parsed.month, year: parsed.year, dayNumbers: parsed.dayNumbers, period, overlap,
    rows, users: users.map((u) => ({ id: u.id, fullName: u.fullName })),
    approverTitle: parsed.approverTitle, approverName: parsed.approverName, preparedByName: parsed.preparedByName,
    warnings: [...warnings, ...both],
  };
}

export interface ImportInput {
  fileId: string;
  year: number | null;
  month: number | null;
  members: { line: number; userId: string | null }[];
  approvedOn: string;
  approverTitle: string;
  approverName: string;
  preparedByName: string;
}

/** Применить: утверждённая версия 1 новой серии, назначения из формы, файл — вложением. */
export async function importApply(db: Db, store: FileStore, actor: DutyActor, input: ImportInput) {
  const { file, parsed } = await loadForm(db, store, actor, input.fileId);
  const year = parsed.year ?? input.year;
  const month = parsed.month ?? input.month;
  if (year === null || month === null) throw badRequest('MONTH_REQUIRED', 'Укажите месяц и год графика');
  const { periodStart, periodEnd } = periodOf(parsed, year, month);
  const byLine = new Map(input.members.map((m) => [m.line, m.userId]));
  const unmatched = parsed.rows.filter((r) => !byLine.get(r.line));
  if (unmatched.length) {
    throw badRequest('UNMATCHED_MEMBERS', `Сопоставьте с сотрудниками: ${unmatched.map((r) => r.formName).join(', ')}`);
  }
  const both = parsed.rows.find((r) => r.nights.some((d) => r.days.includes(d)));
  if (both) throw badRequest('DOUBLE_CELL', `${both.formName}: в одно число и ночь, и день — поправьте файл`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.approvedOn) || input.approvedOn > todayIso()) throw badRequest('BAD_APPROVED_ON', 'Дата утверждения позже сегодняшней');
  const members = parsed.rows.map((r) => ({ row: r, userId: byLine.get(r.line) ?? '' }));
  const id = await withTx(db, async (tx) => {
    await lockTeam(tx);
    await assertNoOverlap(tx, periodStart, periodEnd);
    await assertWorkUsers(tx, members.map((m) => m.userId));
    const shifts = await loadShifts(tx);
    const night = shifts.find((s) => s.code === 'night') ?? shifts.find((s) => s.startsAt > s.endsAt);
    const day = shifts.find((s) => s.code === 'day') ?? shifts.find((s) => s.startsAt < s.endsAt);
    if (!night || !day) throw badRequest('NO_SHIFTS', 'В справочнике смен нет ночной или дневной смены');
    const seriesId = randomUUID();
    await tx.dutySchedule.create({
      data: {
        id: seriesId, seriesId, team: TEAM, periodStart: dateOf(periodStart), periodEnd: dateOf(periodEnd), imported: true,
        approverTitle: input.approverTitle.trim(), approverName: input.approverName.trim(), preparedByName: input.preparedByName.trim(),
        createdBy: actor.id, updatedBy: actor.id,
      },
    });
    await tx.dutyScheduleMember.createMany({
      data: members.map((m, i) => ({ scheduleId: seriesId, userId: m.userId, sortOrder: i, formName: m.row.formName, formPosition: m.row.formPosition })),
    });
    const cells = members.flatMap((m) => [
      ...m.row.nights.map((d) => ({ d, shiftTypeId: night.id })),
      ...m.row.days.map((d) => ({ d, shiftTypeId: day.id })),
    ].map((c) => ({ scheduleId: seriesId, userId: m.userId, date: dateOf(`${year}-${pad(month + 1)}-${pad(c.d)}`), shiftTypeId: c.shiftTypeId, source: 'auto' })));
    if (cells.length) await tx.dutyAssignment.createMany({ data: cells });
    // Сначала черновик с содержимым (триггер не даёт менять состав утверждённого), затем — сразу «Утверждён».
    await tx.dutySchedule.update({
      where: { id: seriesId },
      data: { status: 'approved', approvedOn: dateOf(input.approvedOn), approvedMarkedBy: actor.id, sourceFileId: file.id, version: { increment: 1 } },
    });
    await auditSettings(tx, actor, {
      action: 'duty.schedule.imported', entity: 'duty_schedule', entityId: seriesId,
      summary: `Импортирован утверждённый график ${periodLabel(periodStart, periodEnd)} из «${file.originalName}»: дежурных ${members.length}, смен ${cells.length}, утверждён ${input.approvedOn.split('-').reverse().join('.')}`,
      after: { periodStart, periodEnd, fileId: file.id, approvedOn: input.approvedOn, members: members.map((m) => ({ userId: m.userId, formName: m.row.formName })) },
    });
    return seriesId;
  });
  return scheduleDetail(db, actor, id);
}
