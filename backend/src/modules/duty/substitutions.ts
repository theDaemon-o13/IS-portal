// Замены в утверждённом графике (1.20.0, ADR-0062, docs/specs/duty.md, п. 14): строка поверх графика «смена на дату —
// вместо А дежурит Б». График, его версия, скан и выгрузки не меняются. Кто дежурит фактически — только factDuty():
// карточка «Сейчас на смене», «Мои дежурства», дашборд, монитор и отчёт смены SOC берут людей отсюда.
import type { Prisma } from '../../generated/prisma/client.js';
import { withTx, type Db } from '../../lib/db.js';
import { readDutyRules } from '../../lib/duty-settings.js';
import { localToInstant, restHours, shiftInterval, type Interval } from '../../lib/duty-time.js';
import { AppError, badRequest, conflict, notFound } from '../../lib/errors.js';
import { addDaysIso } from '../../lib/today.js';
import { notify } from '../notifications/service.js';
import { auditSettings } from '../settings/common.js';
import { shiftAt } from './checks.js';
import { isAbsent, type Shift } from './model.js';
import { assertWorkUsers, dateOf, iso, loadShifts, shiftOf, shortName, TEAM, type DutyActor } from './service.js';

/** Соседние смены ищутся в этих пределах: больше порога отдыха (до 96 ч) с запасом. */
const NEAR_DAYS = 6;

export interface FactRow {
  date: string;
  shiftTypeId: string;
  scheduleId: string;
  /** Кто дежурит фактически. */
  userId: string;
  fullName: string;
  /** Кого заменяет; null — дежурит по графику. */
  replaces: { userId: string; fullName: string } | null;
  substitutionId: string | null;
}

const slot = (seriesId: string, date: string, shiftId: string, userId: string) => `${seriesId}|${date}|${shiftId}|${userId}`;

/**
 * Фактические дежурные: назначения действующих версий с наложенными заменами. Замена, чьей смены в действующей версии
 * нет (возможно после работы прежней версии портала), не учитывается.
 */
export async function factDuty(db: Db, range: { from: string; to?: string; shiftTypeId?: string }): Promise<FactRow[]> {
  const date = { gte: dateOf(range.from), ...(range.to ? { lte: dateOf(range.to) } : {}) };
  const shift = range.shiftTypeId ? { shiftTypeId: range.shiftTypeId } : {};
  const [rows, subs] = await Promise.all([
    db.dutyAssignment.findMany({
      where: { date, ...shift, schedule: { team: TEAM, status: 'approved' } },
      include: { user: { select: { fullName: true } }, schedule: { select: { seriesId: true } } },
      orderBy: [{ date: 'asc' }],
    }),
    db.dutySubstitution.findMany({ where: { date, ...shift, cancelledAt: null }, include: { toUser: { select: { fullName: true } } } }),
  ]);
  const bySlot = new Map(subs.map((s) => [slot(s.seriesId, iso(s.date), s.shiftTypeId, s.fromUserId), s]));
  return rows.map((r) => {
    const d = iso(r.date);
    const s = bySlot.get(slot(r.schedule.seriesId, d, r.shiftTypeId, r.userId));
    const base = { date: d, shiftTypeId: r.shiftTypeId, scheduleId: r.scheduleId };
    return s
      ? { ...base, userId: s.toUserId, fullName: s.toUser.fullName, replaces: { userId: r.userId, fullName: r.user.fullName }, substitutionId: s.id }
      : { ...base, userId: r.userId, fullName: r.user.fullName, replaces: null, substitutionId: null };
  });
}

// ---------------------------------------------------------------- загрузка и проверки

/** Замены и утверждение новой версии идут по очереди: проверка пересечений смотрит и на соседний график. */
export async function lockSubstitutions(tx: Prisma.TransactionClient) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'duty_substitutions:' + TEAM}))`;
}

async function shiftMap(db: Db) {
  return new Map((await loadShifts(db, { includeArchived: true })).map((r) => [r.id, shiftOf(r)]));
}

const near = (db: Db, date: string) => factDuty(db, { from: addDaysIso(date, -NEAR_DAYS), to: addDaysIso(date, NEAR_DAYS) });

/** Другие фактические смены человека рядом: первая пересекающаяся по времени и наименьший отдых. */
export function neighbours(facts: readonly FactRow[], shifts: ReadonlyMap<string, Shift>, userId: string, target: Interval, skip: (r: FactRow) => boolean = () => false) {
  let overlap: { row: FactRow; shift: Shift } | null = null;
  let rest: number | null = null;
  for (const r of facts) {
    const s = shifts.get(r.shiftTypeId);
    if (!s || r.userId !== userId || skip(r)) continue;
    const iv = shiftInterval(r.date, s);
    if (iv.start < target.end && target.start < iv.end) {
      overlap ??= { row: r, shift: s };
      continue;
    }
    const h = iv.end <= target.start ? restHours(iv, target) : restHours(target, iv);
    if (rest === null || h < rest) rest = h;
  }
  return { overlap, rest };
}

async function loadApproved(db: Db, id: string) {
  const s = await db.dutySchedule.findFirst({
    where: { id, team: TEAM },
    include: { members: { orderBy: { sortOrder: 'asc' }, include: { user: { select: { fullName: true, isActive: true } } } }, assignments: true, absences: true },
  });
  if (!s) throw notFound('График');
  if (s.status !== 'approved') throw conflict('SCHEDULE_STATE', 'Замена ставится в действующем утверждённом графике');
  return s;
}

const absencesOf = (rows: readonly { userId: string; dateFrom: Date; dateTo: Date }[]) =>
  rows.map((a) => ({ userId: a.userId, dateFrom: iso(a.dateFrom), dateTo: iso(a.dateTo) }));

export interface SlotInput {
  date: string;
  shiftId: string;
  fromUserId: string;
}

function findSlot(s: Awaited<ReturnType<typeof loadApproved>>, input: SlotInput) {
  const a = s.assignments.find((x) => iso(x.date) === input.date && x.shiftTypeId === input.shiftId && x.userId === input.fromUserId);
  if (!a) throw badRequest('NOT_ON_SHIFT', 'В графике этот сотрудник не стоит в этой смене');
  return a;
}

/** Кто может заменить: дежурные графика. Сначала с отдыхом не меньше порога, затем с коротким, затем те, кому нельзя. */
export async function substituteCandidates(db: Db, scheduleId: string, input: SlotInput) {
  const s = await loadApproved(db, scheduleId);
  findSlot(s, input);
  const [shifts, facts, rules] = await Promise.all([shiftMap(db), near(db, input.date), readDutyRules(db)]);
  const shift = shifts.get(input.shiftId);
  if (!shift) throw badRequest('UNKNOWN_SHIFT', 'Такой смены нет');
  const target = shiftInterval(input.date, shift);
  const absences = absencesOf(s.absences);
  const min = rules.value.minRestHours;
  const items = s.members.filter((m) => m.userId !== input.fromUserId && m.user.isActive).map((m) => {
    // Нынешний заменяющий уже стоит в этой смене сам — его занятость этой сменой не считается.
    const n = neighbours(facts, shifts, m.userId, target, (r) => r.date === input.date && r.shiftTypeId === input.shiftId && r.replaces?.userId === input.fromUserId);
    const blocked = isAbsent(absences, m.userId, input.date) ? 'отсутствует в эту дату'
      : n.overlap ? `в это время уже дежурит: ${shiftAt(n.overlap.shift, n.overlap.row.date)}` : null;
    return { userId: m.userId, shortName: shortName(m.user.fullName), restHours: n.rest, shortRest: !blocked && n.rest !== null && n.rest < min, blocked };
  });
  const rank = (c: (typeof items)[number]) => (c.blocked ? 2 : c.shortRest ? 1 : 0);
  items.sort((a, b) => rank(a) - rank(b) || (b.restHours ?? 1e9) - (a.restHours ?? 1e9));
  return { label: shiftAt(shift, input.date), minRestHours: min, items };
}

// ---------------------------------------------------------------- поставить и отменить

const entity = 'duty_schedule';
const fmtHours = (h: number) => `${Number.isInteger(h) ? h : h.toFixed(1).replace('.', ',')} ч`;

type SubRow = Prisma.DutySubstitutionGetPayload<{ include: { fromUser: { select: { fullName: true } }; toUser: { select: { fullName: true } } } }>;
const withNames = { fromUser: { select: { fullName: true } }, toUser: { select: { fullName: true } } } as const;

/** Пометить отменённой, записать в журнал и уведомить обоих. scheduleId — версия, в истории которой видна запись. */
async function markCancelled(tx: Prisma.TransactionClient, actor: DutyActor, r: SubRow, label: string, reason: string, scheduleId: string, tell: readonly string[]) {
  await tx.dutySubstitution.update({ where: { id: r.id }, data: { cancelledAt: new Date(), cancelledBy: actor.id, cancelReason: reason } });
  const from = shortName(r.fromUser.fullName);
  const to = shortName(r.toUser.fullName);
  await auditSettings(tx, actor, {
    action: 'duty.substitution.cancelled', entity, entityId: scheduleId,
    summary: `Замена отменена: смена ${label}, дежурит ${to}, в графике ${from}${reason ? ` — ${reason}` : ''}`,
    before: { substitutionId: r.id, date: iso(r.date), fromUserId: r.fromUserId, toUserId: r.toUserId }, after: { cancelReason: reason },
  });
  await notify(tx, { kind: 'duty_substitution', to: tell, actorId: actor.id, title: `Замена отменена: смена ${label}`, body: `дежурит ${to}, в графике ${from}${reason ? `. ${reason}` : ''}` });
}

export interface SubstituteInput extends SlotInput {
  toUserId: string;
  comment: string;
  /** Отдых меньше порога показан и принят. */
  confirmShortRest: boolean;
}

export async function createSubstitution(db: Db, actor: DutyActor, scheduleId: string, input: SubstituteInput): Promise<string> {
  return withTx(db, async (tx) => {
    await lockSubstitutions(tx);
    const s = await loadApproved(tx, scheduleId);
    findSlot(s, input);
    if (input.toUserId === input.fromUserId) throw badRequest('SAME_USER', 'Выберите другого сотрудника');
    const member = s.members.find((m) => m.userId === input.toUserId);
    if (!member) throw badRequest('NOT_MEMBER', 'Этого сотрудника нет среди дежурных графика');
    await assertWorkUsers(tx, [input.toUserId]);
    const [shifts, facts, rules] = await Promise.all([shiftMap(tx), near(tx, input.date), readDutyRules(tx)]);
    const shift = shifts.get(input.shiftId);
    if (!shift) throw badRequest('UNKNOWN_SHIFT', 'Такой смены нет');
    const label = shiftAt(shift, input.date);
    const toName = shortName(member.user.fullName);
    if (isAbsent(absencesOf(s.absences), input.toUserId, input.date)) throw conflict('ABSENCE_DATE', `${toName} отсутствует в эту дату — заменить не может`);

    const current = await tx.dutySubstitution.findFirst({
      where: { seriesId: s.seriesId, date: dateOf(input.date), shiftTypeId: input.shiftId, fromUserId: input.fromUserId, cancelledAt: null }, include: withNames,
    });
    if (current?.toUserId === input.toUserId) throw conflict('ALREADY_SUBSTITUTED', `${toName} уже заменяет в этой смене`);

    const n = neighbours(facts, shifts, input.toUserId, shiftInterval(input.date, shift));
    if (n.overlap) throw conflict('SHIFT_OVERLAP', `${toName} в это время уже дежурит: смена ${shiftAt(n.overlap.shift, n.overlap.row.date)}`);
    const short = n.rest !== null && n.rest < rules.value.minRestHours ? n.rest : null;
    if (short !== null && !input.confirmShortRest) {
      throw new AppError(409, 'SHORT_REST', `${toName}: отдых будет ${fmtHours(short)} — меньше ${fmtHours(rules.value.minRestHours)}. Подтвердите, что это согласовано`, { restHours: short });
    }

    const names = await tx.user.findUniqueOrThrow({ where: { id: input.fromUserId }, select: { fullName: true } });
    const fromName = shortName(names.fullName);
    if (current) await markCancelled(tx, actor, current, label, `Заменяющий изменён на ${toName}`, scheduleId, [current.toUserId]);
    const comment = input.comment.trim();
    const row = await tx.dutySubstitution.create({
      data: {
        seriesId: s.seriesId, scheduleId, date: dateOf(input.date), shiftTypeId: input.shiftId, fromUserId: input.fromUserId, toUserId: input.toUserId,
        comment, restHours: short, createdBy: actor.id,
      },
    });
    await auditSettings(tx, actor, {
      action: 'duty.substitution.created', entity, entityId: scheduleId,
      summary: `Замена: смена ${label}, дежурит ${toName}, в графике ${fromName}${short !== null ? `, отдых ${fmtHours(short)}` : ''}${comment ? ` — ${comment}` : ''}`,
      after: { substitutionId: row.id, date: input.date, shift: shift.code, fromUserId: input.fromUserId, toUserId: input.toUserId, restHours: short },
    });
    await notify(tx, {
      kind: 'duty_substitution', to: [input.fromUserId, input.toUserId], actorId: actor.id,
      title: `Замена в дежурстве: смена ${label}`, body: `дежурит ${toName}, в графике ${fromName}${comment ? `. ${comment}` : ''}`,
    });
    return row.id;
  });
}

/** Отменить замену: в смене снова тот, кто в графике. Если он за это время взял другую смену на то же время — 409. */
export async function cancelSubstitution(db: Db, actor: DutyActor, id: string, reason: string): Promise<string> {
  return withTx(db, async (tx) => {
    await lockSubstitutions(tx);
    const r = await tx.dutySubstitution.findUnique({ where: { id }, include: withNames });
    if (!r) throw notFound('Замена');
    if (r.cancelledAt) throw conflict('ALREADY_CANCELLED', 'Замена уже отменена');
    const current = await tx.dutySchedule.findFirst({ where: { seriesId: r.seriesId, status: 'approved' }, select: { id: true } });
    const shifts = await shiftMap(tx);
    const shift = shifts.get(r.shiftTypeId);
    if (!shift) throw notFound('Смена');
    const date = iso(r.date);
    const facts = await near(tx, date);
    if (facts.some((f) => f.substitutionId === r.id)) {
      const n = neighbours(facts, shifts, r.fromUserId, shiftInterval(date, shift));
      if (n.overlap) {
        throw conflict('SHIFT_OVERLAP', `${shortName(r.fromUser.fullName)} в это время дежурит за другого: смена ${shiftAt(n.overlap.shift, n.overlap.row.date)}. Сначала отмените ту замену`);
      }
    }
    const scheduleId = current?.id ?? r.scheduleId;
    await markCancelled(tx, actor, r, shiftAt(shift, date), reason.trim(), scheduleId, [r.fromUserId, r.toUserId]);
    return scheduleId;
  });
}

/**
 * Утверждена новая версия (вызывается в той же транзакции, после смены статусов). Замена остаётся, если человек
 * по-прежнему в этой смене; иначе отменяется. Если заменяющему теперь нельзя — утверждение не проходит. Возвращает
 * строки для предупреждения.
 */
export async function reconcileSubstitutions(tx: Prisma.TransactionClient, actor: DutyActor, scheduleId: string): Promise<string[]> {
  await lockSubstitutions(tx);
  const s = await loadApproved(tx, scheduleId);
  const subs = await tx.dutySubstitution.findMany({ where: { seriesId: s.seriesId, cancelledAt: null }, include: withNames, orderBy: { date: 'asc' } });
  if (!subs.length) return [];
  const shifts = await shiftMap(tx);
  const onShift = new Set(s.assignments.map((a) => slot(s.seriesId, iso(a.date), a.shiftTypeId, a.userId)));
  const members = new Set(s.members.map((m) => m.userId));
  const text = (r: SubRow) => {
    const sh = shifts.get(r.shiftTypeId);
    return `${sh ? shiftAt(sh, iso(r.date)) : iso(r.date)}: дежурит ${shortName(r.toUser.fullName)}, в графике ${shortName(r.fromUser.fullName)}`;
  };
  const kept: SubRow[] = [];
  const dropped: string[] = [];
  for (const r of subs) {
    if (onShift.has(slot(r.seriesId, iso(r.date), r.shiftTypeId, r.fromUserId))) {
      kept.push(r);
      continue;
    }
    const sh = shifts.get(r.shiftTypeId);
    await markCancelled(tx, actor, r, sh ? shiftAt(sh, iso(r.date)) : iso(r.date), `График изменён версией ${s.versionNo}`, scheduleId, [r.fromUserId, r.toUserId]);
    dropped.push(text(r));
  }
  const facts = await factDuty(tx, { from: addDaysIso(iso(s.periodStart), -NEAR_DAYS), to: addDaysIso(iso(s.periodEnd), NEAR_DAYS) });
  const absences = absencesOf(s.absences);
  const bad = kept.filter((r) => {
    const sh = shifts.get(r.shiftTypeId);
    if (!sh) return false;
    const date = iso(r.date);
    return !members.has(r.toUserId) || isAbsent(absences, r.toUserId, date)
      || neighbours(facts, shifts, r.toUserId, shiftInterval(date, sh), (f) => f.substitutionId === r.id).overlap !== null;
  });
  if (bad.length) {
    throw conflict('SUBSTITUTION_CONFLICT', `Новая версия противоречит заменам: ${bad.map(text).join('; ')}. Отмените эти замены в действующем графике или исправьте новую версию`);
  }
  return dropped;
}

// ---------------------------------------------------------------- для карточки графика

/** Все замены графика: действующие по дате, затем отменённые. */
export async function listSubstitutions(db: Db, seriesId: string, shifts: ReadonlyMap<string, Shift>) {
  const rows = await db.dutySubstitution.findMany({
    where: { seriesId }, orderBy: [{ date: 'asc' }, { createdAt: 'asc' }],
    include: { ...withNames, creator: { select: { fullName: true } }, canceller: { select: { fullName: true } } },
  });
  const items = rows.map((r) => {
    const date = iso(r.date);
    const sh = shifts.get(r.shiftTypeId);
    return {
      id: r.id, date, shiftId: r.shiftTypeId, label: sh ? shiftAt(sh, date) : date,
      fromUserId: r.fromUserId, fromName: shortName(r.fromUser.fullName), toUserId: r.toUserId, toName: shortName(r.toUser.fullName),
      comment: r.comment, restHours: r.restHours === null ? null : Number(r.restHours),
      createdBy: shortName(r.creator.fullName), createdAt: r.createdAt.toISOString(),
      /** Внесена после начала смены. */
      late: sh ? r.createdAt.getTime() > localToInstant(shiftInterval(date, sh).start).getTime() : false,
      cancelledAt: r.cancelledAt?.toISOString() ?? null, cancelledBy: r.canceller ? shortName(r.canceller.fullName) : null, cancelReason: r.cancelReason,
    };
  });
  return [...items.filter((i) => !i.cancelledAt), ...items.filter((i) => i.cancelledAt)];
}
