// Графики дежурств SOC (1.15.0, ADR-0054, docs/specs/duty.md): серии и версии, сетка, отсутствия, дежурные, проверки.
// Правка — только в черновике (409 SCHEDULE_LOCKED, то же — триггер в БД). Одновременная правка — по version графика.
// Дежурные — только через workUsersWhere(): служебных и отключённых в выборе нет.
import { randomUUID } from 'node:crypto';
import type { Prisma } from '../../generated/prisma/client.js';
import { DUTY_ABSENCE_CATALOG } from '../../lib/catalogs.js';
import { withTx, type Db } from '../../lib/db.js';
import { readDutyForm, readDutyRules } from '../../lib/duty-settings.js';
import { formatHm, parseHm, timeColumnToMinutes } from '../../lib/duty-time.js';
import { AppError, badRequest, conflict, forbidden, notFound, versionConflict } from '../../lib/errors.js';
import { addDaysIso, todayIso } from '../../lib/today.js';
import { isWorkingDay, parseIsoDate } from '../../lib/working-days.js';
import { workUsersWhere } from '../../lib/work-users.js';
import { loadWorkCalendar } from '../calendar/service.js';
import { auditSettings, auditSettingsMany, type Actor, type SettingsAuditEntry } from '../settings/common.js';
import { checkSchedule, normHours, replacementCandidates, shiftAt, type CheckInput, type CheckResult } from './checks.js';
import { defaultPhase, generate, inferPhase, refillPlan, templateRests, type GenMember } from './generator.js';
import { listSubstitutions } from './substitutions.js';
import { cellKey, isAbsent, periodDates, type Absence, type Cell, type Shift, type Step } from './model.js';

export const TEAM = 'soc';
export type DutyActor = Actor & { perms: ReadonlySet<string> };
export type ScheduleStatus = 'draft' | 'pending' | 'approved' | 'superseded';

export const iso = (d: Date) => d.toISOString().slice(0, 10);
export const dateOf = (s: string) => new Date(`${s}T00:00:00Z`);
const MONTHS_RU = ['Январь', 'Февраль', 'Март', 'Апрель', 'Май', 'Июнь', 'Июль', 'Август', 'Сентябрь', 'Октябрь', 'Ноябрь', 'Декабрь'];
const MONTHS_RU_GEN = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];
/** «Декабрь 2026». */
export const monthLabel = (periodStart: string) => `${MONTHS_RU[Number(periodStart.slice(5, 7)) - 1]} ${periodStart.slice(0, 4)}`;
/** «21–31 декабря 2026» или «Январь 2027» (полный месяц). */
export function periodLabel(start: string, end: string): string {
  const last = lastDayOfMonth(start);
  if (start.endsWith('-01') && end === last) return monthLabel(start);
  return `${Number(start.slice(8))}–${Number(end.slice(8))} ${MONTHS_RU_GEN[Number(start.slice(5, 7)) - 1]} ${start.slice(0, 4)}`;
}
export function lastDayOfMonth(isoDate: string): string {
  const y = Number(isoDate.slice(0, 4));
  const m = Number(isoDate.slice(5, 7));
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
}

export const STATUS_LABEL: Record<ScheduleStatus, string> = {
  draft: 'Черновик', pending: 'На утверждении', approved: 'Утверждён', superseded: 'Заменён',
};

/** Краткое ФИО для сообщений: «Тестов А.». */
export function shortName(fullName: string): string {
  const [last, ...rest] = fullName.trim().split(/\s+/);
  if (!last) return '—';
  return [last, ...rest.map((p) => `${p[0]}.`)].join(' ').replace(/\. (?=\S\.)/g, '.');
}
/** ФИО для формы по умолчанию: «Тестов А». */
export const formNameOf = (fullName: string) => {
  const [last, first] = fullName.trim().split(/\s+/);
  return first ? `${last} ${first[0]}` : (last ?? '');
};

// ---------------------------------------------------------------- справочник смен

export function shiftOf(row: { id: string; code: string; letter: string; name: string; startsAt: Date; endsAt: Date; required: boolean }): Shift {
  return { id: row.id, code: row.code, letter: row.letter, name: row.name, startsAt: timeColumnToMinutes(row.startsAt), endsAt: timeColumnToMinutes(row.endsAt), required: row.required };
}

export async function loadShifts(db: Db, opts: { includeArchived?: boolean } = {}) {
  const rows = await db.dutyShiftType.findMany({
    where: opts.includeArchived ? {} : { archivedAt: null },
    orderBy: [{ sortOrder: 'asc' }, { code: 'asc' }],
  });
  return rows;
}

// ---------------------------------------------------------------- загрузка графика

const scheduleInclude = {
  members: { orderBy: { sortOrder: 'asc' }, include: { user: { select: { id: true, fullName: true, isActive: true, position: true } } } },
  assignments: { orderBy: [{ date: 'asc' }] },
  absences: { orderBy: [{ dateFrom: 'asc' }], include: { kind: { select: { id: true, value: true } } } },
  acknowledgements: true,
  template: { select: { id: true, name: true, steps: true } },
  scanFile: { select: { id: true, originalName: true, mime: true, size: true } },
  sourceFile: { select: { id: true, originalName: true, mime: true, size: true } },
  submitter: { select: { id: true, fullName: true } },
  approvedMarker: { select: { id: true, fullName: true } },
  creator: { select: { id: true, fullName: true } },
} satisfies Prisma.DutyScheduleInclude;

export type ScheduleRow = Prisma.DutyScheduleGetPayload<{ include: typeof scheduleInclude }>;

export async function loadSchedule(db: Db, id: string): Promise<ScheduleRow> {
  const s = await db.dutySchedule.findFirst({ where: { id, team: TEAM }, include: scheduleInclude });
  if (!s || (s.archivedAt && s.status === 'draft')) throw notFound('График');
  return s;
}

const cellOf = (a: { date: Date; userId: string; shiftTypeId: string; source: string }): Cell => ({
  date: iso(a.date), userId: a.userId, shiftId: a.shiftTypeId, source: a.source === 'manual' ? 'manual' : 'auto',
});
const absenceOf = (a: { userId: string; dateFrom: Date; dateTo: Date }): Absence => ({ userId: a.userId, dateFrom: iso(a.dateFrom), dateTo: iso(a.dateTo) });

/** Действующая (утверждённая) версия серии. */
export async function effectiveOf(db: Db, seriesId: string) {
  return db.dutySchedule.findFirst({ where: { seriesId, status: 'approved' }, select: { id: true, versionNo: true, periodStart: true, periodEnd: true } });
}

/** Действующая версия ближайшего предыдущего графика (по концу периода) — для отдыха в начале и продолжения цикла. */
export async function previousEffective(db: Db, periodStart: string, exceptSeriesId?: string) {
  return db.dutySchedule.findFirst({
    where: { team: TEAM, status: 'approved', periodEnd: { lt: dateOf(periodStart) }, ...(exceptSeriesId ? { NOT: { seriesId: exceptSeriesId } } : {}) },
    orderBy: { periodEnd: 'desc' },
    include: { assignments: true, members: true, template: { select: { id: true, steps: true } } },
  });
}

/** Назначения прошлого графика за последние трое суток перед началом (отдых в начале периода). */
function tailCells(prev: Awaited<ReturnType<typeof previousEffective>>, periodStart: string): Cell[] {
  if (!prev) return [];
  const from = addDaysIso(periodStart, -3);
  return prev.assignments.map(cellOf).filter((c) => c.date >= from && c.date < periodStart);
}

export interface Snapshot {
  dates: string[];
  shifts: Shift[];
  cells: Cell[];
  absences: Absence[];
  members: { userId: string; name: string }[];
  prevCells: Cell[];
  input: CheckInput;
}

export async function snapshotOf(db: Db, s: ScheduleRow): Promise<Snapshot> {
  const [shiftRows, rules, prev] = await Promise.all([
    loadShifts(db, { includeArchived: true }), readDutyRules(db), previousEffective(db, iso(s.periodStart), s.seriesId),
  ]);
  const used = new Set(s.assignments.map((a) => a.shiftTypeId));
  const shifts = shiftRows.filter((r) => !r.archivedAt || used.has(r.id)).map(shiftOf);
  const dates = periodDates(iso(s.periodStart), iso(s.periodEnd));
  const cells = s.assignments.map(cellOf);
  const absences = s.absences.map(absenceOf);
  const members = s.members.map((m) => ({ userId: m.userId, name: shortName(m.user.fullName) }));
  const prevCells = tailCells(prev, iso(s.periodStart));
  const input: CheckInput = {
    dates, shifts, members, cells, absences, prevCells, minRestHours: rules.value.minRestHours,
    night: { from: parseHm(rules.value.nightFrom), to: parseHm(rules.value.nightTo) },
  };
  return { dates, shifts, cells, absences, members, prevCells, input };
}

// ---------------------------------------------------------------- DTO

export async function scheduleDetail(db: Db, actor: DutyActor, id: string) {
  const s = await loadSchedule(db, id);
  const snap = await snapshotOf(db, s);
  const checks = checkSchedule(snap.input);
  const start = iso(s.periodStart);
  const end = iso(s.periodEnd);
  const [cal, calRows, prev, newer, effective, signed] = await Promise.all([
    loadWorkCalendar(db, dateOf(start), dateOf(addDaysIso(end, 1))),
    db.workCalendarDay.findMany({ where: { deletedAt: null, day: { gte: dateOf(start), lte: dateOf(end) } }, select: { day: true, kind: true, title: true } }),
    previousEffective(db, start, s.seriesId),
    db.dutySchedule.findFirst({ where: { seriesId: s.seriesId, versionNo: { gt: s.versionNo }, archivedAt: null }, orderBy: { versionNo: 'desc' }, select: { id: true, versionNo: true, status: true } }),
    effectiveOf(db, s.seriesId),
    // Последняя версия, утверждённая обычным путём: её подписанная форма остаётся основанием.
    s.amendReason === null ? null : db.dutySchedule.findFirst({
      where: { seriesId: s.seriesId, versionNo: { lt: s.versionNo }, amendReason: null, status: 'superseded' },
      orderBy: { versionNo: 'desc' }, select: { id: true, versionNo: true },
    }),
  ]);
  const titles = new Map(calRows.map((r) => [iso(r.day), r]));
  const norm = normHours(snap.dates, cal);
  const manage = actor.perms.has('duty.manage');
  const ack = new Map(s.acknowledgements.map((a) => [a.userId, a.at]));
  const isMember = s.members.some((m) => m.userId === actor.id);
  // Замены показывает только действующая версия: у черновика и заменённой их нет в сетке.
  const substitutions = s.status === 'approved' ? await listSubstitutions(db, s.seriesId, new Map(snap.shifts.map((x) => [x.id, x]))) : [];
  const active = new Map(substitutions.filter((x) => !x.cancelledAt).map((x) => [`${x.date}|${x.shiftId}|${x.fromUserId}`, x.toUserId]));
  const factCells = snap.cells.map((c) => ({ ...c, userId: active.get(`${c.date}|${c.shiftId}|${c.userId}`) ?? c.userId }));
  return {
    id: s.id, seriesId: s.seriesId, team: s.team,
    periodStart: start, periodEnd: end, label: periodLabel(start, end), monthLabel: monthLabel(start),
    status: s.status as ScheduleStatus, statusLabel: STATUS_LABEL[s.status as ScheduleStatus], versionNo: s.versionNo,
    previousId: s.previousId, imported: s.imported,
    template: s.template ? { id: s.template.id, name: s.template.name, steps: s.template.steps as Step[] } : null,
    approverTitle: s.approverTitle, approverName: s.approverName, preparedByName: s.preparedByName, comment: s.comment,
    submittedAt: s.submittedAt?.toISOString() ?? null, submittedBy: s.submitter,
    approvedOn: s.approvedOn ? iso(s.approvedOn) : null, approvedMarkedBy: s.approvedMarker,
    scanFile: s.scanFile ? { id: s.scanFile.id, name: s.scanFile.originalName, mime: s.scanFile.mime, size: Number(s.scanFile.size) } : null,
    sourceFile: s.sourceFile ? { id: s.sourceFile.id, name: s.sourceFile.originalName, mime: s.sourceFile.mime, size: Number(s.sourceFile.size) } : null,
    createdBy: s.creator, createdAt: s.createdAt.toISOString(), updatedAt: s.updatedAt.toISOString(), version: s.version,
    members: s.members.map((m) => ({
      userId: m.userId, fullName: m.user.fullName, shortName: shortName(m.user.fullName), active: m.user.isActive, sortOrder: m.sortOrder,
      formName: m.formName, formPosition: m.formPosition, cyclePhase: m.cyclePhase, acknowledgedAt: ack.get(m.userId)?.toISOString() ?? null,
    })),
    cells: snap.cells,
    absences: s.absences.map((a) => ({ id: a.id, userId: a.userId, dateFrom: iso(a.dateFrom), dateTo: iso(a.dateTo), kind: a.kind, comment: a.comment })),
    shifts: snap.shifts.map((x) => ({ ...x, startsAt: fmt(x.startsAt), endsAt: fmt(x.endsAt) })),
    days: snap.dates.map((d) => {
      const day = parseIsoDate(d);
      const row = titles.get(d);
      return { date: d, weekday: day.getUTCDay() === 0 ? 7 : day.getUTCDay(), working: isWorkingDay(day, cal), holiday: row?.kind === 'holiday', title: row?.title ?? null };
    }),
    checks: { ...checks, normHours: norm, lastNightNote: true },
    previous: prev ? { id: prev.id, label: periodLabel(iso(prev.periodStart), iso(prev.periodEnd)), versionNo: prev.versionNo } : null,
    newer,
    effective: effective ? { id: effective.id, versionNo: effective.versionNo } : null,
    substitutions,
    /** Смены и часы по факту — только когда есть действующие замены. */
    factTotals: active.size ? checkSchedule({ ...snap.input, cells: factCells, prevCells: [] }).totals : null,
    canSubstitute: manage && s.status === 'approved',
    canEdit: manage && s.status === 'draft',
    canAmend: manage && s.status === 'draft' && s.previousId !== null,
    amended: s.amendReason === null ? null : { reason: s.amendReason, signedVersion: signed },
    canManage: manage,
    myAck: s.status === 'approved' && isMember ? { at: ack.get(actor.id)?.toISOString() ?? null } : null,
  };
}

const fmt = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

/** Вкладки: серии по периоду, у каждой — открытая версия (если есть) и действующая. */
export async function listSeries(db: Db) {
  const rows = await db.dutySchedule.findMany({
    where: { team: TEAM, OR: [{ archivedAt: null }, { status: { in: ['approved', 'superseded'] } }] },
    select: { id: true, seriesId: true, periodStart: true, periodEnd: true, status: true, versionNo: true, imported: true },
    orderBy: [{ periodStart: 'asc' }, { versionNo: 'desc' }],
  });
  const series = new Map<string, typeof rows>();
  for (const r of rows) series.set(r.seriesId, [...(series.get(r.seriesId) ?? []), r]);
  return {
    items: [...series.values()].flatMap((versions) => {
      const latest = versions[0];
      if (!latest) return [];
      const effective = versions.find((v) => v.status === 'approved') ?? null;
      const open = versions.find((v) => v.status === 'draft' || v.status === 'pending') ?? null;
      const start = iso(latest.periodStart);
      const end = iso(latest.periodEnd);
      return [{
        seriesId: latest.seriesId, periodStart: start, periodEnd: end, label: periodLabel(start, end), monthLabel: monthLabel(start),
        effective: effective ? { id: effective.id, versionNo: effective.versionNo } : null,
        open: open ? { id: open.id, versionNo: open.versionNo, status: open.status as ScheduleStatus } : null,
        /** Что открыть по умолчанию: открытая версия, иначе действующая. */
        defaultId: (open ?? effective ?? latest).id,
        status: (open ?? effective ?? latest).status as ScheduleStatus,
        versions: versions.map((v) => ({ id: v.id, versionNo: v.versionNo, status: v.status as ScheduleStatus })),
      }];
    }),
    today: todayIso(),
  };
}

// ---------------------------------------------------------------- общие проверки правки

export function scheduleLocked() {
  return conflict('SCHEDULE_LOCKED', 'График не черновик — нажмите «Изменить график» в действующей версии');
}

/** Черновик с нужной версией под блокировкой строки; иначе 409 (SCHEDULE_LOCKED или VERSION_CONFLICT). */
export async function lockDraft(tx: Prisma.TransactionClient, id: string, version: number) {
  const rows = await tx.$queryRaw<{ id: string; status: string; version: number; archived_at: Date | null }[]>`
    SELECT id, status, version, archived_at FROM duty_schedules WHERE id = ${id}::uuid AND team = ${TEAM} FOR UPDATE`;
  const s = rows[0];
  if (!s || (s.archived_at && s.status === 'draft')) throw notFound('График');
  if (s.status !== 'draft') throw scheduleLocked();
  if (s.version !== version) throw versionConflict();
  return tx.dutySchedule.findUniqueOrThrow({ where: { id }, include: scheduleInclude });
}

export async function bump(tx: Prisma.TransactionClient, actor: Actor, id: string) {
  await tx.dutySchedule.update({ where: { id }, data: { version: { increment: 1 }, updatedBy: actor.id } });
}

const entity = 'duty_schedule';
const ddmm = (d: string) => `${d.slice(8, 10)}.${d.slice(5, 7)}`;

// ---------------------------------------------------------------- ячейки

export async function setCell(db: Db, actor: DutyActor, id: string, input: { date: string; userId: string; shiftId: string | null; version: number }) {
  await withTx(db, async (tx) => {
    const s = await lockDraft(tx, id, input.version);
    const member = s.members.find((m) => m.userId === input.userId);
    if (!member) throw badRequest('NOT_MEMBER', 'Этого сотрудника нет среди дежурных графика');
    if (input.date < iso(s.periodStart) || input.date > iso(s.periodEnd)) throw badRequest('OUT_OF_PERIOD', 'Дата вне периода графика');
    const rows = await loadShifts(tx, { includeArchived: true });
    const shifts = rows.map(shiftOf);
    const shift = input.shiftId ? shifts.find((x) => x.id === input.shiftId) : null;
    if (input.shiftId && !shift) throw badRequest('UNKNOWN_SHIFT', 'Такой смены нет');
    if (shift && rows.find((r) => r.id === shift.id)?.archivedAt) throw badRequest('SHIFT_ARCHIVED', 'Смена в архиве');
    if (shift && isAbsent(s.absences.map(absenceOf), input.userId, input.date)) {
      throw conflict('ABSENCE_DATE', `${member.formName}: на ${ddmm(input.date)} отмечено отсутствие — смену поставить нельзя`);
    }
    const existing = s.assignments.find((a) => iso(a.date) === input.date && a.userId === input.userId);
    const before = existing ? shifts.find((x) => x.id === existing.shiftTypeId) : null;
    if ((existing?.shiftTypeId ?? null) === (input.shiftId ?? null)) return;
    if (existing && !shift) await tx.dutyAssignment.delete({ where: { id: existing.id } });
    else if (existing && shift) await tx.dutyAssignment.update({ where: { id: existing.id }, data: { shiftTypeId: shift.id, source: 'manual', version: { increment: 1 } } });
    else if (shift) await tx.dutyAssignment.create({ data: { scheduleId: id, date: dateOf(input.date), userId: input.userId, shiftTypeId: shift.id, source: 'manual' } });
    await bump(tx, actor, id);
    const name = shortName((await tx.user.findUniqueOrThrow({ where: { id: input.userId }, select: { fullName: true } })).fullName);
    await auditSettings(tx, actor, {
      action: shift ? 'duty.assignment.set' : 'duty.assignment.cleared', entity, entityId: id,
      summary: `График ${periodLabel(iso(s.periodStart), iso(s.periodEnd))}, ${name}, ${ddmm(input.date)}: ${before ? before.name : 'нет смены'} → ${shift ? shift.name : 'нет смены'}`,
      before: { date: input.date, userId: input.userId, shift: before?.code ?? null },
      after: { date: input.date, userId: input.userId, shift: shift?.code ?? null },
    });
  });
  return scheduleDetail(db, actor, id);
}

// ---------------------------------------------------------------- отсутствия

export async function addAbsence(db: Db, actor: DutyActor, id: string, input: { userId: string; dateFrom: string; dateTo: string; kindId: string; comment: string; version: number }) {
  if (input.dateFrom > input.dateTo) throw badRequest('BAD_DATES', 'Дата «с» позже даты «по»');
  let removed = 0;
  await withTx(db, async (tx) => {
    const s = await lockDraft(tx, id, input.version);
    const member = s.members.find((m) => m.userId === input.userId);
    if (!member) throw badRequest('NOT_MEMBER', 'Этого сотрудника нет среди дежурных графика');
    if (input.dateFrom < iso(s.periodStart) || input.dateTo > iso(s.periodEnd)) throw badRequest('OUT_OF_PERIOD', 'Даты вне периода графика');
    const kind = await tx.catalogItem.findFirst({ where: { id: input.kindId, catalogCode: DUTY_ABSENCE_CATALOG, deletedAt: null, archivedAt: null } });
    if (!kind) throw badRequest('UNKNOWN_KIND', 'Такого вида отсутствия нет');
    const overlap = s.absences.find((a) => a.userId === input.userId && iso(a.dateFrom) <= input.dateTo && input.dateFrom <= iso(a.dateTo));
    if (overlap) throw conflict('ABSENCE_OVERLAP', `${member.formName}: отсутствие ${ddmm(iso(overlap.dateFrom))}–${ddmm(iso(overlap.dateTo))} уже пересекается с этими датами`);
    // Отсутствие занимает дату целиком: смены на эти даты снимаются в той же транзакции.
    const res = await tx.dutyAssignment.deleteMany({ where: { scheduleId: id, userId: input.userId, date: { gte: dateOf(input.dateFrom), lte: dateOf(input.dateTo) } } });
    removed = res.count;
    const row = await tx.dutyAbsence.create({
      data: { scheduleId: id, userId: input.userId, dateFrom: dateOf(input.dateFrom), dateTo: dateOf(input.dateTo), kindId: kind.id, comment: input.comment.trim() },
    });
    await bump(tx, actor, id);
    await auditSettings(tx, actor, {
      action: 'duty.absence.added', entity, entityId: id,
      summary: `График ${periodLabel(iso(s.periodStart), iso(s.periodEnd))}: ${member.formName} — ${kind.value} ${ddmm(input.dateFrom)}–${ddmm(input.dateTo)}${removed ? `, снято смен: ${removed}` : ''}`,
      after: { absenceId: row.id, userId: input.userId, dateFrom: input.dateFrom, dateTo: input.dateTo, kind: kind.value, removedShifts: removed },
    });
  });
  return { removedShifts: removed, schedule: await scheduleDetail(db, actor, id) };
}

export async function removeAbsence(db: Db, actor: DutyActor, id: string, absenceId: string, version: number) {
  await withTx(db, async (tx) => {
    const s = await lockDraft(tx, id, version);
    const a = s.absences.find((x) => x.id === absenceId);
    if (!a) throw notFound('Отсутствие');
    await tx.dutyAbsence.delete({ where: { id: absenceId } });
    await bump(tx, actor, id);
    const member = s.members.find((m) => m.userId === a.userId);
    await auditSettings(tx, actor, {
      action: 'duty.absence.removed', entity, entityId: id,
      summary: `График ${periodLabel(iso(s.periodStart), iso(s.periodEnd))}: снято отсутствие ${member?.formName ?? ''} ${ddmm(iso(a.dateFrom))}–${ddmm(iso(a.dateTo))}`,
      before: { absenceId, userId: a.userId, dateFrom: iso(a.dateFrom), dateTo: iso(a.dateTo), kind: a.kind.value },
    });
  });
  return scheduleDetail(db, actor, id);
}

// ---------------------------------------------------------------- дежурные и подписи

export interface MemberInput {
  userId: string;
  formName: string;
  formPosition: string;
  cyclePhase: number | null;
}

/** Все дежурные — участники работы (workUsersWhere): служебных и отключённых не ставим. */
export async function assertWorkUsers(db: Db, ids: readonly string[]) {
  if (new Set(ids).size !== ids.length) throw badRequest('DUPLICATE_MEMBER', 'Сотрудник указан дважды');
  const ok = await db.user.findMany({ where: { AND: [{ id: { in: [...ids] } }, workUsersWhere()] }, select: { id: true, fullName: true } });
  if (ok.length !== ids.length) throw badRequest('NOT_WORK_USER', 'Дежурным можно поставить только активного сотрудника ИБ');
  return new Map(ok.map((u) => [u.id, u.fullName]));
}

export async function setMembers(db: Db, actor: DutyActor, id: string, input: { members: MemberInput[]; version: number }) {
  if (!input.members.length) throw badRequest('NO_MEMBERS', 'Нужен хотя бы один дежурный');
  await withTx(db, async (tx) => {
    const s = await lockDraft(tx, id, input.version);
    const keep = new Set(s.members.map((m) => m.userId));
    const fresh = input.members.filter((m) => !keep.has(m.userId)).map((m) => m.userId);
    if (fresh.length) await assertWorkUsers(tx, fresh);
    else if (new Set(input.members.map((m) => m.userId)).size !== input.members.length) throw badRequest('DUPLICATE_MEMBER', 'Сотрудник указан дважды');
    const next = new Set(input.members.map((m) => m.userId));
    const gone = s.members.filter((m) => !next.has(m.userId)).map((m) => m.userId);
    if (gone.length) {
      await tx.dutyAssignment.deleteMany({ where: { scheduleId: id, userId: { in: gone } } });
      await tx.dutyAbsence.deleteMany({ where: { scheduleId: id, userId: { in: gone } } });
    }
    await tx.dutyScheduleMember.deleteMany({ where: { scheduleId: id } });
    await tx.dutyScheduleMember.createMany({
      data: input.members.map((m, i) => ({
        scheduleId: id, userId: m.userId, sortOrder: i, formName: m.formName.trim(), formPosition: m.formPosition.trim(), cyclePhase: m.cyclePhase,
      })),
    });
    await bump(tx, actor, id);
    await auditSettings(tx, actor, {
      action: 'duty.members.changed', entity, entityId: id,
      summary: `График ${periodLabel(iso(s.periodStart), iso(s.periodEnd))}: дежурные — ${input.members.map((m) => m.formName.trim()).join(', ')}`,
      before: { members: s.members.map((m) => ({ userId: m.userId, formName: m.formName, formPosition: m.formPosition })) },
      after: { members: input.members.map((m) => ({ userId: m.userId, formName: m.formName.trim(), formPosition: m.formPosition.trim() })), removed: gone },
    });
  });
  return scheduleDetail(db, actor, id);
}

export async function updateHeader(db: Db, actor: DutyActor, id: string, input: { approverTitle: string; approverName: string; preparedByName: string; version: number }) {
  await withTx(db, async (tx) => {
    const s = await lockDraft(tx, id, input.version);
    const data = { approverTitle: input.approverTitle.trim(), approverName: input.approverName.trim(), preparedByName: input.preparedByName.trim() };
    await tx.dutySchedule.update({ where: { id }, data: { ...data, version: { increment: 1 }, updatedBy: actor.id } });
    await auditSettings(tx, actor, {
      action: 'duty.schedule.updated', entity, entityId: id,
      summary: `График ${periodLabel(iso(s.periodStart), iso(s.periodEnd))}: подписи`,
      before: { approverTitle: s.approverTitle, approverName: s.approverName, preparedByName: s.preparedByName }, after: data,
    });
  });
  return scheduleDetail(db, actor, id);
}

// ---------------------------------------------------------------- перезаполнение и подбор замены

export async function refill(db: Db, actor: DutyActor, id: string, input: { apply: boolean; version: number; steps?: Step[] | null }) {
  const run = async (tx: Prisma.TransactionClient) => {
    const s = input.apply ? await lockDraft(tx, id, input.version) : await loadSchedule(tx, id);
    if (!input.apply && s.status !== 'draft') throw scheduleLocked();
    const steps = input.steps ?? (s.template?.steps as Step[] | undefined) ?? null;
    if (!steps?.length) throw badRequest('NO_TEMPLATE', 'У графика нет шаблона ротации — выберите шаблон');
    const shifts = (await loadShifts(tx)).map(shiftOf);
    assertSteps(steps, shifts);
    const members: GenMember[] = s.members.map((m, i) => ({ userId: m.userId, phase: m.cyclePhase ?? defaultPhase(i, steps.length) }));
    const gen = generate(periodDates(iso(s.periodStart), iso(s.periodEnd)), members, steps, shifts, s.absences.map(absenceOf));
    const plan = refillPlan(s.assignments.map(cellOf), gen);
    const counts = { add: plan.add.length, change: plan.change.length, remove: plan.remove.length, manualKept: s.assignments.filter((a) => a.source === 'manual').length };
    if (!input.apply) return counts;
    const byKey = new Map(s.assignments.map((a) => [cellKey(iso(a.date), a.userId), a]));
    const removeIds = [...plan.remove, ...plan.change.map((c) => c.before)].flatMap((c) => byKey.get(cellKey(c.date, c.userId))?.id ?? []);
    if (removeIds.length) await tx.dutyAssignment.deleteMany({ where: { id: { in: removeIds } } });
    const create = [...plan.add, ...plan.change.map((c) => c.after)];
    if (create.length) {
      await tx.dutyAssignment.createMany({ data: create.map((c) => ({ scheduleId: id, date: dateOf(c.date), userId: c.userId, shiftTypeId: c.shiftId, source: 'auto' })) });
    }
    await bump(tx, actor, id);
    await auditSettings(tx, actor, {
      action: 'duty.schedule.refilled', entity, entityId: id,
      summary: `График ${periodLabel(iso(s.periodStart), iso(s.periodEnd))}: перезаполнен по ротации — добавлено ${counts.add}, изменено ${counts.change}, снято ${counts.remove}; ручных сохранено ${counts.manualKept}`,
      after: counts,
    });
    return counts;
  };
  const counts = await withTx(db, run);
  return { ...counts, schedule: input.apply ? await scheduleDetail(db, actor, id) : null };
}

export async function candidates(db: Db, id: string, date: string, shiftId: string) {
  const s = await loadSchedule(db, id);
  const snap = await snapshotOf(db, s);
  const list = replacementCandidates(snap.input, date, shiftId);
  const shift = snap.shifts.find((x) => x.id === shiftId);
  return {
    shift: shift ? { id: shift.id, name: shift.name, label: shiftAt(shift, date) } : null,
    minRestHours: snap.input.minRestHours,
    items: list.map((c) => ({
      userId: c.userId, shortName: snap.members.find((m) => m.userId === c.userId)?.name ?? '—', restHours: c.restHours, shortRest: c.shortRest,
    })),
  };
}

export function assertSteps(steps: readonly Step[], shifts: readonly Shift[]) {
  if (!steps.length || steps.length > 31) throw badRequest('BAD_STEPS', 'В цикле от 1 до 31 шага');
  const codes = new Set(shifts.map((s) => s.code));
  for (const st of steps) if (st !== null && !codes.has(st)) throw badRequest('BAD_STEPS', `Смены «${st}» нет в справочнике`);
  if (!steps.some((st) => st !== null)) throw badRequest('BAD_STEPS', 'В цикле нет ни одной смены');
}

// ---------------------------------------------------------------- мастер

export interface WizardInput {
  periodStart: string;
  periodEnd: string;
  steps: Step[];
  members: { userId: string; phase: number | null }[];
  absences: { userId: string; dateFrom: string; dateTo: string }[];
}

export function assertPeriod(start: string, end: string) {
  if (start > end) throw badRequest('BAD_PERIOD', 'Начало периода позже конца');
  if (start.slice(0, 7) !== end.slice(0, 7)) throw badRequest('BAD_PERIOD', 'График — в пределах одного месяца');
}

/** Значения по умолчанию мастера: период, предыдущий график, дежурные, подписи, шаблоны. */
export async function wizardDefaults(db: Db, periodStart?: string) {
  const latest = await db.dutySchedule.findFirst({ where: { team: TEAM, OR: [{ archivedAt: null }, { status: { in: ['approved', 'superseded'] } }] }, orderBy: { periodEnd: 'desc' }, select: { periodEnd: true } });
  const start = periodStart ?? (latest ? addDaysIso(iso(latest.periodEnd), 1) : `${todayIso().slice(0, 7)}-01`);
  const prev = await previousEffective(db, start);
  const prevFull = prev ? await db.dutySchedule.findUniqueOrThrow({ where: { id: prev.id }, select: { approverTitle: true, approverName: true, preparedByName: true } }) : null;
  const [form, users, templates, shifts] = await Promise.all([
    readDutyForm(db),
    db.user.findMany({ where: workUsersWhere(), select: { id: true, fullName: true, position: true }, orderBy: { fullName: 'asc' } }),
    db.dutyRotationTemplate.findMany({ where: { archivedAt: null }, orderBy: [{ systemKey: { sort: 'asc', nulls: 'last' } }, { createdAt: 'asc' }] }),
    loadShifts(db),
  ]);
  return {
    shifts: shifts.map((s) => ({ id: s.id, code: s.code, letter: s.letter, name: s.name, startsAt: formatHm(timeColumnToMinutes(s.startsAt)), endsAt: formatHm(timeColumnToMinutes(s.endsAt)), required: s.required })),
    periodStart: start,
    periodEnd: lastDayOfMonth(start),
    previous: prev ? { id: prev.id, label: periodLabel(iso(prev.periodStart), iso(prev.periodEnd)), monthLabel: monthLabel(iso(prev.periodStart)), templateId: prev.template?.id ?? null } : null,
    members: prev
      ? [...prev.members].sort((a, b) => a.sortOrder - b.sortOrder).filter((m) => users.some((u) => u.id === m.userId)).map((m) => ({ userId: m.userId, formName: m.formName, formPosition: m.formPosition }))
      : [],
    signatures: {
      approverTitle: prevFull?.approverTitle || form.value.approverTitle,
      approverName: prevFull?.approverName ?? '',
      preparedByName: prevFull?.preparedByName ?? '',
    },
    defaultPosition: form.value.defaultPosition,
    users: users.map((u) => ({ id: u.id, fullName: u.fullName, formName: formNameOf(u.fullName) })),
    templates: templates.map((t) => ({ id: t.id, name: t.name, steps: t.steps as Step[], system: t.systemKey !== null })),
  };
}

/** Предпросмотр мастера: фазы (продолжение цикла или порядок строк), первые 8 дней, итог проверок. */
export async function wizardPreview(db: Db, input: WizardInput) {
  assertPeriod(input.periodStart, input.periodEnd);
  const [shiftRows, rules, prev] = await Promise.all([loadShifts(db), readDutyRules(db), previousEffective(db, input.periodStart)]);
  const shifts = shiftRows.map(shiftOf);
  assertSteps(input.steps, shifts);
  const L = input.steps.length;
  const codeOf = new Map(shifts.map((s) => [s.id, s.code]));
  const prevDates = prev ? periodDates(iso(prev.periodStart), iso(prev.periodEnd)) : [];
  const names = new Map((await db.user.findMany({ where: { id: { in: input.members.map((m) => m.userId) } }, select: { id: true, fullName: true } })).map((u) => [u.id, u.fullName]));
  const members = input.members.map((m, i) => {
    if (m.phase !== null) return { userId: m.userId, phase: ((m.phase % L) + L) % L, origin: 'manual' as const };
    if (prev && prev.members.some((pm) => pm.userId === m.userId)) {
      const history = prevDates.map((date) => {
        const c = prev.assignments.find((a) => a.userId === m.userId && iso(a.date) === date);
        return { date, code: c ? codeOf.get(c.shiftTypeId) ?? '?' : null };
      });
      const p = inferPhase(input.steps, history);
      if (p !== null) return { userId: m.userId, phase: p, origin: 'continued' as const };
      return { userId: m.userId, phase: defaultPhase(i, L), origin: 'order_mismatch' as const };
    }
    return { userId: m.userId, phase: defaultPhase(i, L), origin: 'order' as const };
  });
  const dates = periodDates(input.periodStart, input.periodEnd);
  const absences = input.absences.map((a) => ({ userId: a.userId, dateFrom: a.dateFrom, dateTo: a.dateTo }));
  const cells = generate(dates, members, input.steps, shifts, absences);
  const checks = checkSchedule({
    dates, shifts, cells, absences, prevCells: tailCells(prev, input.periodStart), minRestHours: rules.value.minRestHours,
    members: members.map((m) => ({ userId: m.userId, name: shortName(names.get(m.userId) ?? '—') })),
    night: { from: parseHm(rules.value.nightFrom), to: parseHm(rules.value.nightTo) },
  });
  return {
    members,
    previous: prev ? { id: prev.id, monthLabel: monthLabel(iso(prev.periodStart)) } : null,
    preview: { dates: dates.slice(0, 8), cells: cells.filter((c) => c.date <= (dates[Math.min(7, dates.length - 1)] ?? '')) },
    checks: { blocking: checks.blocking, warnings: checks.warnings, gapDays: checks.gapDays, issues: checks.issues.slice(0, 50) },
    rests: templateRests(input.steps, shifts).map((r) => ({ ...r, short: r.hours < rules.value.minRestHours })),
    minRestHours: rules.value.minRestHours,
  };
}

/** Под блокировкой команды: периоды графиков разных серий не пересекаются. */
export async function lockTeam(tx: Prisma.TransactionClient) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'duty_schedules:' + TEAM}))`;
}

export async function assertNoOverlap(tx: Prisma.TransactionClient, start: string, end: string, exceptSeriesId?: string) {
  const clash = await tx.dutySchedule.findFirst({
    where: {
      team: TEAM, periodStart: { lte: dateOf(end) }, periodEnd: { gte: dateOf(start) },
      OR: [{ archivedAt: null }, { status: { in: ['approved', 'superseded'] } }],
      ...(exceptSeriesId ? { NOT: { seriesId: exceptSeriesId } } : {}),
    },
    select: { periodStart: true, periodEnd: true },
  });
  if (clash) throw conflict('PERIOD_OVERLAP', `Период пересекается с графиком ${periodLabel(iso(clash.periodStart), iso(clash.periodEnd))}`);
}

export interface CreateInput extends WizardInput {
  templateId: string | null;
  members: (WizardInput['members'][number] & { formName: string; formPosition: string })[];
  absences: (WizardInput['absences'][number] & { kindId: string; comment: string })[];
  approverTitle: string;
  approverName: string;
  preparedByName: string;
}

export async function createSchedule(db: Db, actor: DutyActor, input: CreateInput) {
  if (!input.members.length) throw badRequest('NO_MEMBERS', 'Нужен хотя бы один дежурный');
  const preview = await wizardPreview(db, input);
  const id = await withTx(db, async (tx) => {
    await lockTeam(tx);
    await assertNoOverlap(tx, input.periodStart, input.periodEnd);
    await assertWorkUsers(tx, input.members.map((m) => m.userId));
    const kinds = new Set((await tx.catalogItem.findMany({ where: { catalogCode: DUTY_ABSENCE_CATALOG, deletedAt: null, archivedAt: null }, select: { id: true } })).map((k) => k.id));
    for (const a of input.absences) {
      if (!kinds.has(a.kindId)) throw badRequest('UNKNOWN_KIND', 'Такого вида отсутствия нет');
      if (a.dateFrom > a.dateTo || a.dateFrom < input.periodStart || a.dateTo > input.periodEnd) throw badRequest('OUT_OF_PERIOD', 'Даты отсутствия вне периода графика');
      if (!input.members.some((m) => m.userId === a.userId)) throw badRequest('NOT_MEMBER', 'Отсутствие у сотрудника, которого нет среди дежурных');
    }
    let templateId: string | null = null;
    if (input.templateId) {
      const t = await tx.dutyRotationTemplate.findUnique({ where: { id: input.templateId } });
      if (t && JSON.stringify(t.steps) === JSON.stringify(input.steps)) templateId = t.id;
    }
    const seriesId = randomUUID();
    const s = await tx.dutySchedule.create({
      data: {
        id: seriesId, seriesId, team: TEAM, periodStart: dateOf(input.periodStart), periodEnd: dateOf(input.periodEnd), templateId,
        approverTitle: input.approverTitle.trim(), approverName: input.approverName.trim(), preparedByName: input.preparedByName.trim(),
        createdBy: actor.id, updatedBy: actor.id,
      },
    });
    await tx.dutyScheduleMember.createMany({
      data: input.members.map((m, i) => ({
        scheduleId: s.id, userId: m.userId, sortOrder: i, formName: m.formName.trim(), formPosition: m.formPosition.trim(),
        cyclePhase: preview.members[i]?.phase ?? null,
      })),
    });
    if (input.absences.length) {
      await tx.dutyAbsence.createMany({
        data: input.absences.map((a) => ({ scheduleId: s.id, userId: a.userId, dateFrom: dateOf(a.dateFrom), dateTo: dateOf(a.dateTo), kindId: a.kindId, comment: a.comment.trim() })),
      });
    }
    const shifts = (await loadShifts(tx)).map(shiftOf);
    const cells = generate(periodDates(input.periodStart, input.periodEnd), preview.members, input.steps, shifts, input.absences);
    if (cells.length) {
      await tx.dutyAssignment.createMany({ data: cells.map((c) => ({ scheduleId: s.id, date: dateOf(c.date), userId: c.userId, shiftTypeId: c.shiftId, source: 'auto' })) });
    }
    await auditSettings(tx, actor, {
      action: 'duty.schedule.created', entity, entityId: s.id,
      summary: `Создан черновик графика ${periodLabel(input.periodStart, input.periodEnd)}: дежурных ${input.members.length}, смен ${cells.length}`,
      after: {
        periodStart: input.periodStart, periodEnd: input.periodEnd, steps: input.steps,
        members: input.members.map((m, i) => ({ userId: m.userId, formName: m.formName, phase: preview.members[i]?.phase ?? null })),
      },
    });
    return s.id;
  });
  return scheduleDetail(db, actor, id);
}

/** Удалить черновик (в архив): только черновик, правка — duty.manage. Освобождает период. */
export async function archiveDraft(db: Db, actor: DutyActor, id: string, version: number) {
  await withTx(db, async (tx) => {
    const s = await lockDraft(tx, id, version);
    await tx.dutySchedule.update({ where: { id }, data: { archivedAt: new Date(), version: { increment: 1 }, updatedBy: actor.id } });
    await auditSettings(tx, actor, {
      action: 'duty.schedule.archived', entity, entityId: id,
      summary: `Удалён черновик графика ${periodLabel(iso(s.periodStart), iso(s.periodEnd))}, версия ${s.versionNo}`,
    });
  });
  return { ok: true };
}

// ---------------------------------------------------------------- журнал пачкой (импорт, версия N+1)

export async function auditMany(tx: Db, actor: Actor, entries: SettingsAuditEntry[]) {
  await auditSettingsMany(tx, actor, entries);
}

export function requireManage(actor: DutyActor) {
  if (!actor.perms.has('duty.manage')) throw forbidden();
}

export { AppError, type CheckResult };
