// Статусы и версии графика (docs/specs/duty.md, п. 5–6): черновик → на утверждении → утверждён → заменён;
// «Изменить график» — версия N+1 в черновике, она утверждается тем же путём или применяется без новой подписи (ADR-0063);
// разница версий; ознакомление дежурных с действующей версией.
import type { Prisma } from '../../generated/prisma/client.js';
import { withTx, type Db } from '../../lib/db.js';
import { badRequest, conflict, notFound, versionConflict } from '../../lib/errors.js';
import { todayIso } from '../../lib/today.js';
import { auditSettings } from '../settings/common.js';
import { checkSchedule } from './checks.js';
import { cellKey } from './model.js';
import { reconcileSubstitutions } from './substitutions.js';
import {
  dateOf, iso, loadSchedule, periodLabel, scheduleDetail, scheduleLocked, shortName, snapshotOf, TEAM, type DutyActor,
} from './service.js';

const entity = 'duty_schedule';

async function lockAny(tx: Prisma.TransactionClient, id: string, version: number) {
  const rows = await tx.$queryRaw<{ status: string; version: number; archived_at: Date | null }[]>`
    SELECT status, version, archived_at FROM duty_schedules WHERE id = ${id}::uuid AND team = ${TEAM} FOR UPDATE`;
  const s = rows[0];
  if (!s || (s.archived_at && s.status === 'draft')) throw notFound('График');
  if (s.version !== version) throw versionConflict();
  return loadSchedule(tx, id);
}

type Row = Awaited<ReturnType<typeof loadSchedule>>;

/** Проверки перед отправкой и перед применением: без дежурных и с пробелами дальше нельзя. */
async function checkReady(tx: Prisma.TransactionClient, s: Row, verb: string) {
  if (!s.members.length) throw badRequest('NO_MEMBERS', 'В графике нет дежурных');
  const checks = checkSchedule((await snapshotOf(tx, s)).input);
  if (checks.blocking > 0) {
    const first = checks.issues.filter((i) => i.blocking).slice(0, 3).map((i) => i.message).join('; ');
    throw conflict('COVERAGE_GAPS', `Нельзя ${verb}: ${checks.blocking} ${plural(checks.blocking, 'проблема', 'проблемы', 'проблем')} покрытия — ${first}`);
  }
  return checks;
}

/** Прежняя действующая версия серии — «Заменён». */
async function supersede(tx: Prisma.TransactionClient, actor: DutyActor, s: Row) {
  const old = await tx.dutySchedule.findFirst({ where: { seriesId: s.seriesId, status: 'approved' }, select: { id: true, versionNo: true } });
  if (!old) return;
  await tx.dutySchedule.update({ where: { id: old.id }, data: { status: 'superseded', version: { increment: 1 }, updatedBy: actor.id } });
  await auditSettings(tx, actor, {
    action: 'duty.schedule.superseded', entity, entityId: old.id,
    summary: `График ${periodLabel(iso(s.periodStart), iso(s.periodEnd))}, версия ${old.versionNo}: заменён версией ${s.versionNo}`,
    after: { status: 'superseded', by: s.id },
  });
}

/** «Отправить на утверждение»: пробелы, двойные смены и смены в даты отсутствия блокируют; отдых — с комментарием. */
export async function submit(db: Db, actor: DutyActor, id: string, input: { version: number; comment: string }) {
  await withTx(db, async (tx) => {
    const s = await lockAny(tx, id, input.version);
    if (s.status !== 'draft') throw scheduleLocked();
    const checks = await checkReady(tx, s, 'отправить');
    const comment = input.comment.trim();
    if (checks.warnings > 0 && !comment) {
      throw badRequest('REST_COMMENT_REQUIRED', `Отдых меньше нормы в ${checks.warnings} ${plural(checks.warnings, 'месте', 'местах', 'местах')} — напишите комментарий, почему так`);
    }
    await tx.dutySchedule.update({
      where: { id },
      data: { status: 'pending', submittedAt: new Date(), submittedBy: actor.id, comment, version: { increment: 1 }, updatedBy: actor.id },
    });
    await auditSettings(tx, actor, {
      action: 'duty.schedule.submitted', entity, entityId: id,
      summary: `График ${periodLabel(iso(s.periodStart), iso(s.periodEnd))}, версия ${s.versionNo}: отправлен на утверждение${comment ? ` — ${comment}` : ''}`,
      after: { status: 'pending', warnings: checks.warnings, comment },
    });
  });
  return scheduleDetail(db, actor, id);
}

export async function returnToDraft(db: Db, actor: DutyActor, id: string, input: { version: number; comment: string }) {
  const comment = input.comment.trim();
  if (!comment) throw badRequest('COMMENT_REQUIRED', 'Напишите, почему график возвращается в черновик');
  await withTx(db, async (tx) => {
    const s = await lockAny(tx, id, input.version);
    if (s.status !== 'pending') throw conflict('SCHEDULE_STATE', 'Вернуть в черновик можно только график на утверждении');
    await tx.dutySchedule.update({ where: { id }, data: { status: 'draft', comment, version: { increment: 1 }, updatedBy: actor.id } });
    await auditSettings(tx, actor, {
      action: 'duty.schedule.returned', entity, entityId: id,
      summary: `График ${periodLabel(iso(s.periodStart), iso(s.periodEnd))}, версия ${s.versionNo}: возвращён в черновик — ${comment}`,
      after: { status: 'draft', comment },
    });
  });
  return scheduleDetail(db, actor, id);
}

const SCAN_TYPES = new Set(['application/pdf', 'image/png', 'image/jpeg']);

async function checkScan(tx: Prisma.TransactionClient, actor: DutyActor, fileId: string) {
  const f = await tx.file.findUnique({ where: { id: fileId } });
  if (!f || f.deletedAt) throw notFound('Файл');
  if (f.uploadedBy !== actor.id) throw badRequest('FILE_NOT_YOURS', 'Приложите файл, который вы загрузили');
  if (!SCAN_TYPES.has(f.mime)) throw badRequest('SCAN_TYPE', 'Скан подписанного графика — PDF, PNG или JPG');
  return f;
}

/** «Отметить утверждённым»: дата не раньше отправки и не позже сегодня; прежняя утверждённая версия — «Заменён». */
export async function approve(db: Db, actor: DutyActor, id: string, input: { version: number; approvedOn: string; scanFileId: string | null }) {
  const warnings: string[] = [];
  await withTx(db, async (tx) => {
    const s = await lockAny(tx, id, input.version);
    if (s.status !== 'pending') throw conflict('SCHEDULE_STATE', 'Отметить утверждённым можно только график на утверждении');
    const submitted = s.submittedAt ? todayIso(s.submittedAt) : null;
    if (submitted && input.approvedOn < submitted) throw badRequest('BAD_APPROVED_ON', 'Дата утверждения раньше отправки на утверждение');
    if (input.approvedOn > todayIso()) throw badRequest('BAD_APPROVED_ON', 'Дата утверждения позже сегодняшней');
    const scan = input.scanFileId ? await checkScan(tx, actor, input.scanFileId) : null;
    if (!scan) warnings.push('Скан подписанного графика не приложен — его можно приложить позже');
    await supersede(tx, actor, s);
    await tx.dutySchedule.update({
      where: { id },
      data: { status: 'approved', approvedOn: dateOf(input.approvedOn), approvedMarkedBy: actor.id, scanFileId: scan?.id ?? null, version: { increment: 1 }, updatedBy: actor.id },
    });
    const dropped = await reconcileSubstitutions(tx, actor, id);
    if (dropped.length) warnings.push(`Отменены замены, которых нет в новой версии: ${dropped.join('; ')}`);
    await auditSettings(tx, actor, {
      action: 'duty.schedule.approved', entity, entityId: id,
      summary: `График ${periodLabel(iso(s.periodStart), iso(s.periodEnd))}, версия ${s.versionNo}: утверждён ${input.approvedOn.split('-').reverse().join('.')}${scan ? `, скан «${scan.originalName}»` : ', без скана'}`,
      after: { status: 'approved', approvedOn: input.approvedOn, scanFileId: scan?.id ?? null },
    });
  });
  return { warnings, schedule: await scheduleDetail(db, actor, id) };
}

/**
 * «Применить без новой подписи» (ADR-0063): черновик изменения сразу становится действующей версией, с причиной.
 * Подписанная форма и скан остаются у прежней версии. Ознакомление переносится у тех, у кого ничего не изменилось.
 */
export async function amend(db: Db, actor: DutyActor, id: string, input: { version: number; reason: string }) {
  const reason = input.reason.trim();
  if (!reason) throw badRequest('REASON_REQUIRED', 'Напишите, почему график меняется');
  const warnings: string[] = [];
  await withTx(db, async (tx) => {
    const s = await lockAny(tx, id, input.version);
    if (s.status !== 'draft') throw conflict('SCHEDULE_STATE', 'Применить можно только черновик');
    if (!s.previousId) throw conflict('NOT_REVISION', 'Первую версию графика нужно утвердить — отправьте её на утверждение');
    await checkReady(tx, s, 'применить');
    const d = await diff(tx, id);
    if (!d.cells.length && !d.members.added.length && !d.members.removed.length) {
      throw conflict('NO_CHANGES', 'Смены, отсутствия и состав дежурных не изменились — применять нечего');
    }
    await supersede(tx, actor, s);
    await tx.dutySchedule.update({
      where: { id },
      data: {
        status: 'approved', amendReason: reason, approvedOn: dateOf(todayIso()), approvedMarkedBy: actor.id,
        // Черновик мог быть возвращён с утверждения: эта отправка к применённой версии не относится.
        submittedAt: null, submittedBy: null, comment: '', version: { increment: 1 }, updatedBy: actor.id,
      },
    });
    const dropped = await reconcileSubstitutions(tx, actor, id);
    if (dropped.length) warnings.push(`Отменены замены, которых нет в новой версии: ${dropped.join('; ')}`);

    const changed = new Set([...d.cells.map((c) => c.userId), ...d.members.added.map((m) => m.userId)]);
    const acks = await tx.dutyAcknowledgement.findMany({ where: { scheduleId: s.previousId } });
    const keep = acks.filter((a) => !changed.has(a.userId) && s.members.some((m) => m.userId === a.userId));
    if (keep.length) await tx.dutyAcknowledgement.createMany({ data: keep.map((a) => ({ scheduleId: id, userId: a.userId, at: a.at })) });

    await auditSettings(tx, actor, {
      action: 'duty.schedule.amended', entity, entityId: id,
      summary: `График ${periodLabel(iso(s.periodStart), iso(s.periodEnd))}, версия ${s.versionNo}: изменён без новой подписи — ${reason}`,
      after: { status: 'approved', reason, cells: d.cells, members: d.members, acknowledgementsKept: keep.length },
    });
  });
  return { warnings, schedule: await scheduleDetail(db, actor, id) };
}

/** Скан к утверждённой версии — позже и один раз (триггер разрешает только из NULL). */
export async function attachScan(db: Db, actor: DutyActor, id: string, input: { version: number; fileId: string }) {
  await withTx(db, async (tx) => {
    const s = await lockAny(tx, id, input.version);
    if (s.status !== 'approved' && s.status !== 'superseded') throw conflict('SCHEDULE_STATE', 'Скан прикладывается к утверждённому графику');
    if (s.scanFileId) throw conflict('SCAN_EXISTS', 'Скан уже приложен — заменить его нельзя');
    const scan = await checkScan(tx, actor, input.fileId);
    await tx.dutySchedule.update({ where: { id }, data: { scanFileId: scan.id, version: { increment: 1 }, updatedBy: actor.id } });
    await auditSettings(tx, actor, {
      action: 'duty.schedule.scan_attached', entity, entityId: id,
      summary: `График ${periodLabel(iso(s.periodStart), iso(s.periodEnd))}, версия ${s.versionNo}: приложен скан «${scan.originalName}»`,
      after: { scanFileId: scan.id },
    });
  });
  return scheduleDetail(db, actor, id);
}

/** «Изменить график»: копия действующей версии в черновик N+1 — дежурные, назначения, отсутствия, подписи. */
export async function revise(db: Db, actor: DutyActor, id: string, input: { version: number }) {
  const newId = await withTx(db, async (tx) => {
    const s = await lockAny(tx, id, input.version);
    if (s.status !== 'approved') throw conflict('SCHEDULE_STATE', 'Изменение создаётся из действующей (утверждённой) версии');
    const open = await tx.dutySchedule.findFirst({ where: { seriesId: s.seriesId, status: { in: ['draft', 'pending'] }, archivedAt: null }, select: { versionNo: true } });
    if (open) throw conflict('REVISION_EXISTS', `Изменение уже готовится — версия ${open.versionNo}`);
    const max = await tx.dutySchedule.aggregate({ where: { seriesId: s.seriesId }, _max: { versionNo: true } });
    const versionNo = (max._max.versionNo ?? s.versionNo) + 1;
    const n = await tx.dutySchedule.create({
      data: {
        seriesId: s.seriesId, team: s.team, periodStart: s.periodStart, periodEnd: s.periodEnd, versionNo, previousId: s.id,
        templateId: s.templateId, approverTitle: s.approverTitle, approverName: s.approverName, preparedByName: s.preparedByName,
        createdBy: actor.id, updatedBy: actor.id,
      },
    });
    await tx.dutyScheduleMember.createMany({
      data: s.members.map((m) => ({ scheduleId: n.id, userId: m.userId, sortOrder: m.sortOrder, formName: m.formName, formPosition: m.formPosition, cyclePhase: m.cyclePhase })),
    });
    if (s.assignments.length) {
      await tx.dutyAssignment.createMany({ data: s.assignments.map((a) => ({ scheduleId: n.id, date: a.date, userId: a.userId, shiftTypeId: a.shiftTypeId, source: a.source })) });
    }
    if (s.absences.length) {
      await tx.dutyAbsence.createMany({ data: s.absences.map((a) => ({ scheduleId: n.id, userId: a.userId, dateFrom: a.dateFrom, dateTo: a.dateTo, kindId: a.kindId, comment: a.comment })) });
    }
    await auditSettings(tx, actor, {
      action: 'duty.schedule.revision_created', entity, entityId: n.id,
      summary: `График ${periodLabel(iso(s.periodStart), iso(s.periodEnd))}: создано изменение — версия ${versionNo} (черновик) из версии ${s.versionNo}`,
      after: { versionNo, previousId: s.id },
    });
    return n.id;
  });
  return scheduleDetail(db, actor, newId);
}

/** Разница с предыдущей версией: по каждой паре «дата × дежурный» — было → стало; добавленные и снятые дежурные. */
export async function diff(db: Db, id: string) {
  const s = await loadSchedule(db, id);
  if (!s.previousId) return { previous: null, members: { added: [], removed: [] }, cells: [] };
  const p = await loadSchedule(db, s.previousId);
  const [a, b] = await Promise.all([snapshotOf(db, p), snapshotOf(db, s)]);
  const shiftName = new Map([...a.shifts, ...b.shifts].map((x) => [x.id, x.name]));
  const state = (snap: typeof a, date: string, userId: string) => {
    const absent = snap.absences.some((x) => x.userId === userId && x.dateFrom <= date && date <= x.dateTo);
    if (absent) return 'Отсутствие';
    const c = snap.cells.find((x) => x.date === date && x.userId === userId);
    return c ? shiftName.get(c.shiftId) ?? '?' : null;
  };
  const users = new Map([...p.members, ...s.members].map((m) => [m.userId, shortName(m.user.fullName)]));
  const keys = new Set<string>();
  for (const snap of [a, b]) {
    for (const c of snap.cells) keys.add(cellKey(c.date, c.userId));
    for (const x of snap.absences) for (const d of b.dates) if (x.dateFrom <= d && d <= x.dateTo) keys.add(cellKey(d, x.userId));
  }
  const cells = [...keys].map((k) => {
    const [date, userId] = k.split('|') as [string, string];
    return { date, userId, name: users.get(userId) ?? '—', before: state(a, date, userId), after: state(b, date, userId) };
  }).filter((c) => c.before !== c.after).sort((x, y) => x.date.localeCompare(y.date) || x.name.localeCompare(y.name, 'ru'));
  const before = new Set(p.members.map((m) => m.userId));
  const after = new Set(s.members.map((m) => m.userId));
  return {
    previous: { id: p.id, versionNo: p.versionNo },
    members: {
      added: s.members.filter((m) => !before.has(m.userId)).map((m) => ({ userId: m.userId, name: shortName(m.user.fullName) })),
      removed: p.members.filter((m) => !after.has(m.userId)).map((m) => ({ userId: m.userId, name: shortName(m.user.fullName) })),
    },
    cells,
  };
}

/** «Ознакомлен»: только дежурный действующей версии; повтор ничего не меняет. */
export async function acknowledge(db: Db, actor: DutyActor, id: string) {
  await withTx(db, async (tx) => {
    const s = await loadSchedule(tx, id);
    if (s.status !== 'approved') throw conflict('SCHEDULE_STATE', 'Ознакомиться можно с действующим (утверждённым) графиком');
    if (!s.members.some((m) => m.userId === actor.id)) throw conflict('NOT_MEMBER', 'Вас нет среди дежурных этого графика');
    if (s.acknowledgements.some((a) => a.userId === actor.id)) return;
    await tx.dutyAcknowledgement.create({ data: { scheduleId: id, userId: actor.id } });
    await auditSettings(tx, actor, {
      action: 'duty.ack', entity, entityId: id,
      summary: `Ознакомлен с графиком ${periodLabel(iso(s.periodStart), iso(s.periodEnd))}, версия ${s.versionNo}`,
    });
  });
  return scheduleDetail(db, actor, id);
}

function plural(n: number, one: string, few: string, many: string) {
  const m10 = n % 10;
  const m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return one;
  if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return few;
  return many;
}
