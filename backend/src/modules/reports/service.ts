// Отчёты отдела (1.18.0, ADR-0059, docs/specs/reports.md): черновик → готов → заменён. Готовый не меняется (триггер),
// исправление — новая версия серии. Портал ничего не отправляет: письмо — текст для копирования.
// В журнал и историю — только тип, номер и какие поля изменились: названия и имён файлов там нет.
import { randomUUID } from 'node:crypto';
import type { Prisma } from '../../generated/prisma/client.js';
import { isUniqueViolation, withTx, type Db } from '../../lib/db.js';
import { AppError, badRequest, conflict, forbidden, notFound, versionConflict } from '../../lib/errors.js';
import type { FileStore } from '../../lib/file-store.js';
import { workUsersWhere } from '../../lib/work-users.js';
import { isDocUrl } from '../documents/status.js';
import { factDuty } from '../duty/substitutions.js';
import { deleteIfUnreferenced, fileDto, withUploader } from '../files/links.js';
import { uploadFile } from '../files/service.js';
import { auditSettings, trimmed, type Actor } from '../settings/common.js';
import {
  canManageType, REPORT_TYPE_LABELS, REPORT_TYPES, reportLabel, RESTRICTED_TYPES, VIEWER_PERMS, visibleReportsWhere, type ReportType,
} from './access.js';

export type ReportActor = Actor & { perms: ReadonlySet<string> };
export const REPORT_FILES_MAX = 50;
export const REPORT_STATUS_LABELS: Record<string, string> = { draft: 'Черновик', final: 'Готов', superseded: 'Заменён' };

const iso = (d: Date) => d.toISOString().slice(0, 10);
const isoOrNull = (d: Date | null) => (d ? iso(d) : null);
const dateOf = (s: string) => {
  const d = new Date(`${s}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || iso(d) !== s) throw badRequest('BAD_DATE', 'Такой даты нет');
  return d;
};
const person = { select: { id: true, fullName: true } } as const;
const include = {
  creator: person, finalizer: person, dutyUser: person, series: { select: { number: true } },
} satisfies Prisma.ReportInclude;
type Row = Prisma.ReportGetPayload<{ include: typeof include }>;

const restricted = (type: string) => (RESTRICTED_TYPES as readonly string[]).includes(type);
const labelOf = (r: { type: string; versionNo: number; series: { number: number } }) => reportLabel(r.type, r.series.number, r.versionNo);

function log(tx: Db, actor: Actor, r: Row, action: string, text: string, after?: Record<string, unknown>) {
  return auditSettings(tx, actor, { action: `report.${action}`, entity: 'report', entityId: r.id, summary: `${labelOf(r)}: ${text}`, ...(after ? { after } : {}) });
}

async function visible(db: Db, actor: ReportActor, id: string): Promise<Row> {
  const r = await db.report.findFirst({ where: { AND: [{ id }, visibleReportsWhere(actor)] }, include });
  if (!r) throw new AppError(404, 'NOT_FOUND', 'Отчёт не найден');
  return r;
}

/** Отчёт под блокировкой серии: действия с версиями одной серии идут по одному. Невидимый — 404, чужой тип — 403. */
async function locked(tx: Db, actor: ReportActor, id: string): Promise<Row> {
  const { seriesId } = await visible(tx, actor, id);
  await tx.$queryRaw`SELECT 1 FROM reports WHERE id = ${seriesId}::uuid FOR UPDATE`;
  const r = await visible(tx, actor, id);
  if (!canManageType(actor, r.type)) throw forbidden();
  return r;
}
async function lockedDraft(tx: Db, actor: ReportActor, id: string, version?: number): Promise<Row> {
  const r = await locked(tx, actor, id);
  if (r.status !== 'draft') throw conflict('REPORT_FINAL', 'Готовый отчёт не меняется. Чтобы исправить его, создайте новую версию');
  if (version !== undefined && r.version !== version) throw versionConflict();
  return r;
}

// ---------------------------------------------------------------- список

export interface ListFilter {
  type?: ReportType; status?: 'draft' | 'final'; from?: string; to?: string; authorId?: string; q?: string; archived?: boolean;
  limit: number; cursor?: string;
}

const rowDto = (r: Row, actor: ReportActor) => ({
  id: r.id, number: r.series.number, versionNo: r.versionNo, type: r.type as ReportType, typeLabel: REPORT_TYPE_LABELS[r.type as ReportType],
  title: r.title, periodStart: iso(r.periodStart), periodEnd: iso(r.periodEnd), shiftName: r.shiftName, dutyUser: r.dutyUser,
  status: r.status as 'draft' | 'final' | 'superseded', statusLabel: REPORT_STATUS_LABELS[r.status] ?? r.status,
  restricted: restricted(r.type), archived: r.archivedAt !== null, author: r.creator,
  createdAt: r.createdAt.toISOString(), updatedAt: r.updatedAt.toISOString(), canEdit: canManageType(actor, r.type),
});

/** Строка на серию: готовая версия, а если её ещё нет — первый черновик. Со status=draft — и черновики исправлений. */
function listWhere(actor: ReportActor, f: Omit<ListFilter, 'type' | 'limit' | 'cursor'>): Prisma.ReportWhereInput[] {
  const and: Prisma.ReportWhereInput[] = [
    visibleReportsWhere(actor),
    f.status ? { status: f.status } : { OR: [{ status: 'final' }, { status: 'draft', versionNo: 1 }] },
    f.archived ? { archivedAt: { not: null } } : { archivedAt: null },
  ];
  if (f.from) and.push({ periodEnd: { gte: dateOf(f.from) } });
  if (f.to) and.push({ periodStart: { lte: dateOf(f.to) } });
  if (f.authorId) and.push({ createdBy: f.authorId });
  const q = f.q?.trim();
  if (q) {
    const n = /^[#№]?\s*(\d{1,9})$/.exec(q)?.[1];
    const has = { contains: q, mode: 'insensitive' as const };
    and.push({ OR: [{ title: has }, { summary: has }, { letterSubject: has }, { letterNumber: has }, ...(n ? [{ series: { number: Number(n) } }] : [])] });
  }
  return and;
}

export async function listReports(db: Db, actor: ReportActor, f: ListFilter) {
  const base = listWhere(actor, f);
  const page = [...base];
  if (f.type) page.push({ type: f.type });
  const cur = /^(\d{4}-\d{2}-\d{2})\.(\d{1,9})$/.exec(f.cursor ?? '');
  const total = await db.report.count({ where: { AND: page } });
  if (cur) {
    const [, end, num] = cur as unknown as [string, string, string];
    page.push({ OR: [{ periodEnd: { lt: dateOf(end) } }, { periodEnd: dateOf(end), number: { lt: Number(num) } }] });
  }
  const rows = await db.report.findMany({ where: { AND: page }, include, orderBy: [{ periodEnd: 'desc' }, { number: 'desc' }], take: f.limit + 1 });
  const items = rows.slice(0, f.limit);
  const last = items[items.length - 1];
  const [groups, authors] = await Promise.all([
    db.report.groupBy({ by: ['type'], where: { AND: base }, _count: { _all: true } }),
    db.user.findMany({ where: { reportsCreated: { some: visibleReportsWhere(actor) } }, select: { id: true, fullName: true }, orderBy: { fullName: 'asc' } }),
  ]);
  const count = (t: ReportType) => groups.find((g) => g.type === t)?._count._all ?? 0;
  // Чип аудита и регулятора есть только у того, кому открыт хотя бы один такой отчёт: пустой чип тоже подсказка.
  const types = REPORT_TYPES.filter((t) => canManageType(actor, t) || count(t) > 0 || (!restricted(t) && (actor.perms.has('reports.view') || t === 'soc_shift')));
  return {
    items: items.map((r) => rowDto(r, actor)), total,
    nextCursor: rows.length > f.limit && last ? `${iso(last.periodEnd)}.${last.number}` : null,
    counts: types.map((type) => ({ type, label: REPORT_TYPE_LABELS[type], count: count(type) })),
    authors,
  };
}

// ---------------------------------------------------------------- карточка

export async function getReport(db: Db, actor: ReportActor, id: string) {
  const r = await visible(db, actor, id);
  const manage = canManageType(actor, r.type);
  const grants = actor.perms.has('reports.manage') && restricted(r.type);
  const [versions, files, viewers] = await Promise.all([
    db.report.findMany({ where: { AND: [{ seriesId: r.seriesId }, visibleReportsWhere(actor)] }, select: { id: true, versionNo: true, status: true, changeComment: true, finalizedAt: true }, orderBy: { versionNo: 'desc' } }),
    db.reportFile.findMany({ where: { reportId: r.id, removedAt: null }, include: { file: { include: withUploader } }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] }),
    grants ? db.reportViewer.findMany({ where: { seriesId: r.seriesId }, include: { user: person, granter: person, revoker: person }, orderBy: [{ grantedAt: 'asc' }] }) : [],
  ]);
  const history = !actor.perms.has('history.view') ? [] : await db.auditLog.findMany({
    where: { entity: 'report', entityId: { in: versions.map((v) => v.id) } }, orderBy: { id: 'desc' }, take: 100, include: { user: person },
  });
  const openDraft = versions.some((v) => v.status === 'draft');
  return {
    ...rowDto(r, actor),
    seriesId: r.seriesId, summary: r.summary, shiftTypeId: r.shiftTypeId, changeComment: r.changeComment, onlyofficeUrl: r.onlyofficeUrl,
    letter: { subject: r.letterSubject, to: r.letterTo, number: r.letterNumber, on: isoOrNull(r.letterOn), body: r.letterBody },
    version: r.version, finalizedAt: r.finalizedAt?.toISOString() ?? null, finalizedBy: r.finalizer,
    files: files.map((l) => ({ id: l.id, kind: l.kind as 'attachment' | 'letter', file: fileDto(l.file) })),
    versions: versions.map((v) => ({ id: v.id, versionNo: v.versionNo, status: v.status, statusLabel: REPORT_STATUS_LABELS[v.status] ?? v.status, changeComment: v.changeComment, finalizedAt: v.finalizedAt?.toISOString() ?? null })),
    viewers: grants ? viewers.map((v) => ({ id: v.id, user: v.user, grantedBy: v.granter, grantedAt: v.grantedAt.toISOString(), revokedBy: v.revoker, revokedAt: v.revokedAt?.toISOString() ?? null })) : null,
    history: history.map((h) => ({ id: String(h.id), at: h.at.toISOString(), user: h.user, summary: String((h.diff as { summary?: unknown } | null)?.summary ?? '') })),
    can: {
      edit: manage && r.status === 'draft',
      finalize: manage && r.status === 'draft',
      delete: manage && r.status === 'draft',
      newVersion: manage && r.status === 'final' && r.archivedAt === null && !openDraft,
      archive: actor.perms.has('reports.manage') && r.status === 'final' && !openDraft,
      grant: grants,
    },
  };
}

// ---------------------------------------------------------------- поля

export interface ReportFields {
  title?: string; summary?: string; periodStart?: string; periodEnd?: string; shiftTypeId?: string; dutyUserId?: string | null; onlyofficeUrl?: string;
  letter?: { subject?: string; to?: string; number?: string; on?: string | null; body?: string };
}
export interface ReportPolicy { urlPrefix: string }

function cleanUrl(v: string, policy: ReportPolicy) {
  const t = v.trim();
  if (t && !isDocUrl(t, policy.urlPrefix)) {
    throw badRequest('BAD_URL', policy.urlPrefix ? `Ссылка на файл в OnlyOffice должна начинаться с ${policy.urlPrefix}` : 'Ссылка на файл в OnlyOffice — адрес, который начинается с http:// или https://');
  }
  return t;
}
const text = (v: string, max: number, what: string) => {
  const t = v.trim();
  if (t.length > max) throw badRequest('TOO_LONG', `${what} — не длиннее ${max} символов`);
  return t;
};
function cleanTitle(v: string) {
  const t = trimmed(v);
  if (!t) throw badRequest('NO_TITLE', 'Укажите название отчёта');
  return text(t, 300, 'Название');
}

function checkPeriod(type: string, start: string, end: string) {
  dateOf(start);
  dateOf(end);
  if (end < start) throw badRequest('BAD_PERIOD', 'Конец периода раньше начала');
  if (type === 'soc_shift' && start !== end) throw badRequest('BAD_PERIOD', 'Отчёт смены — за одну дату');
  if (type === 'quarterly') {
    const [y, m] = [Number(start.slice(0, 4)), Number(start.slice(5, 7))];
    const last = iso(new Date(Date.UTC(y, m + 2, 0)));
    if ((m - 1) % 3 !== 0 || !start.endsWith('-01') || end !== last) throw badRequest('BAD_PERIOD', 'Период квартального отчёта — ровно один квартал');
  }
}

async function checkDuty(db: Db, id: string | null, current?: string | null) {
  if (id === null || id === current) return id;
  if (!(await db.user.count({ where: { id, ...workUsersWhere() } }))) throw badRequest('BAD_DUTY_USER', 'Дежурным может быть только действующий сотрудник ИБ');
  return id;
}

const shiftTaken = () => conflict('SHIFT_REPORT_EXISTS', 'Отчёт этой смены уже есть. Откройте его или выберите другую смену');
async function checkShift(db: Db, date: string, shiftTypeId: string, exceptSeries?: string) {
  const s = await db.dutyShiftType.findUnique({ where: { id: shiftTypeId } });
  if (!s) throw badRequest('BAD_SHIFT', 'Такой смены нет');
  const busy = await db.report.count({
    where: { type: 'soc_shift', versionNo: 1, deletedAt: null, periodStart: dateOf(date), shiftTypeId, ...(exceptSeries ? { NOT: { seriesId: exceptSeries } } : {}) },
  });
  if (busy) throw shiftTaken();
  return s;
}

/** Фактический дежурный: действующий график с учётом замен. Дата смены — по правилу графика: ночь относится к дате окончания. */
export async function dutyOf(db: Db, date: string, shiftTypeId: string) {
  const rows = (await factDuty(db, { from: date, to: date, shiftTypeId })).sort((a, b) => a.fullName.localeCompare(b.fullName, 'ru'));
  const r = rows[0];
  return r ? { id: r.userId, fullName: r.fullName } : null;
}

export async function reportOptions(db: Db, actor: ReportActor) {
  const types = REPORT_TYPES.filter((t) => canManageType(actor, t));
  const [shifts, people] = types.length
    ? await Promise.all([
      db.dutyShiftType.findMany({ where: { archivedAt: null }, select: { id: true, name: true }, orderBy: [{ sortOrder: 'asc' }, { code: 'asc' }] }),
      db.user.findMany({ where: workUsersWhere(), select: { id: true, fullName: true }, orderBy: { fullName: 'asc' } }),
    ])
    : [[], []];
  return { types: types.map((type) => ({ type, label: REPORT_TYPE_LABELS[type], restricted: restricted(type) })), shifts, people };
}

function letterData(l: ReportFields['letter']): Prisma.ReportUncheckedUpdateInput {
  const d: Prisma.ReportUncheckedUpdateInput = {};
  if (l?.subject !== undefined) d.letterSubject = text(l.subject, 500, 'Тема письма');
  if (l?.to !== undefined) d.letterTo = text(l.to, 1000, 'Кому');
  if (l?.number !== undefined) d.letterNumber = text(l.number, 100, 'Номер письма');
  if (l?.on !== undefined) d.letterOn = l.on ? dateOf(l.on) : null;
  if (l?.body !== undefined) d.letterBody = text(l.body, 20_000, 'Текст письма');
  return d;
}

export async function createReport(db: Db, actor: ReportActor, input: ReportFields & { type: ReportType; title: string; periodStart: string; periodEnd: string }, policy: ReportPolicy) {
  if (!canManageType(actor, input.type)) throw forbidden();
  checkPeriod(input.type, input.periodStart, input.periodEnd);
  try {
    return await withTx(db, async (tx) => {
      let shift: { id: string; name: string } | null = null;
      let dutyUserId: string | null = null;
      if (input.type === 'soc_shift') {
        if (!input.shiftTypeId) throw badRequest('NO_SHIFT', 'Выберите смену');
        const s = await checkShift(tx, input.periodStart, input.shiftTypeId);
        if (s.archivedAt) throw badRequest('BAD_SHIFT', `Смена «${s.name}» в архиве — выберите другую`);
        shift = s;
        dutyUserId = input.dutyUserId === undefined ? (await dutyOf(tx, input.periodStart, s.id))?.id ?? null : await checkDuty(tx, input.dutyUserId);
      }
      const id = randomUUID();
      const r = await tx.report.create({
        data: {
          id, seriesId: id, type: input.type, title: cleanTitle(input.title), summary: text(input.summary ?? '', 5000, 'Краткое содержание'),
          periodStart: dateOf(input.periodStart), periodEnd: dateOf(input.periodEnd), shiftTypeId: shift?.id ?? null, shiftName: shift?.name ?? null, dutyUserId,
          onlyofficeUrl: cleanUrl(input.onlyofficeUrl ?? '', policy), ...(letterData(input.letter) as object), createdBy: actor.id,
        }, include,
      });
      await log(tx, actor, r, 'created', 'создан черновик');
      return getReport(tx, actor, id);
    });
  } catch (err) {
    if (input.type === 'soc_shift' && isUniqueViolation(err)) throw shiftTaken();
    throw err;
  }
}

const FIELD_LABELS: Record<string, string> = {
  title: 'Название', summary: 'Краткое содержание', periodStart: 'Период', periodEnd: 'Период', shiftTypeId: 'Смена', dutyUserId: 'Дежурный', onlyofficeUrl: 'Ссылка OnlyOffice',
  letterSubject: 'Тема письма', letterTo: 'Кому', letterNumber: 'Номер письма', letterOn: 'Дата письма', letterBody: 'Текст письма',
};
const same = (a: unknown, b: unknown) => (a instanceof Date ? a.getTime() : a) === (b instanceof Date ? b.getTime() : b);

export async function updateReport(db: Db, actor: ReportActor, id: string, input: ReportFields & { version: number }, policy: ReportPolicy) {
  return withTx(db, async (tx) => {
    const r = await lockedDraft(tx, actor, id, input.version);
    const data: Record<string, unknown> = { ...letterData(input.letter) };
    if (input.title !== undefined) data.title = cleanTitle(input.title);
    if (input.summary !== undefined) data.summary = text(input.summary, 5000, 'Краткое содержание');
    if (input.onlyofficeUrl !== undefined) data.onlyofficeUrl = cleanUrl(input.onlyofficeUrl, policy);
    const [start, end] = [input.periodStart ?? iso(r.periodStart), input.periodEnd ?? iso(r.periodEnd)];
    checkPeriod(r.type, start, end);
    data.periodStart = dateOf(start);
    data.periodEnd = dateOf(end);
    if (r.type === 'soc_shift') {
      const shiftTypeId = input.shiftTypeId ?? (r.shiftTypeId as string);
      if (shiftTypeId !== r.shiftTypeId || start !== iso(r.periodStart)) {
        if (r.versionNo > 1) throw conflict('SHIFT_FIXED', 'У исправления дата и смена не меняются. Для другой смены создайте отдельный отчёт');
        const s = await checkShift(tx, start, shiftTypeId, r.seriesId);
        if (s.archivedAt && s.id !== r.shiftTypeId) throw badRequest('BAD_SHIFT', `Смена «${s.name}» в архиве — выберите другую`);
        if (s.id !== r.shiftTypeId) Object.assign(data, { shiftTypeId: s.id, shiftName: s.name });
      }
      if (input.dutyUserId !== undefined) data.dutyUserId = await checkDuty(tx, input.dutyUserId, r.dutyUserId);
    }
    const changed = Object.keys(data).filter((k) => !same(data[k], (r as unknown as Record<string, unknown>)[k]));
    if (!changed.length) return getReport(tx, actor, id);
    await tx.report.update({ where: { id }, data: { ...data, version: { increment: 1 } } });
    const fields = [...new Set(changed.map((k) => FIELD_LABELS[k]).filter(Boolean))];
    await log(tx, actor, r, 'updated', `изменено — ${fields.join(', ')}`, { fields });
    return getReport(tx, actor, id);
  });
}

// ---------------------------------------------------------------- готов, исправление, удаление, архив

export async function finalizeReport(db: Db, actor: ReportActor, id: string, version: number) {
  return withTx(db, async (tx) => {
    const r = await lockedDraft(tx, actor, id, version);
    if (!r.onlyofficeUrl && !(await tx.reportFile.count({ where: { reportId: id, removedAt: null } }))) {
      throw badRequest('REPORT_EMPTY', 'Приложите файл или укажите ссылку OnlyOffice: без них отчёт не отметить готовым');
    }
    const prev = await tx.report.findFirst({ where: { seriesId: r.seriesId, status: 'final' }, include });
    if (prev) {
      await tx.report.update({ where: { id: prev.id }, data: { status: 'superseded', version: { increment: 1 } } });
      await log(tx, actor, prev, 'superseded', `заменён версией ${r.versionNo}`);
    }
    await tx.report.update({ where: { id }, data: { status: 'final', finalizedAt: new Date(), finalizedBy: actor.id, version: { increment: 1 } } });
    await log(tx, actor, r, 'finalized', 'отмечен готовым');
    return getReport(tx, actor, id);
  });
}

/** Исправление: черновик следующей версии с теми же полями и файлами. Прежняя остаётся действующей, пока он не готов. */
export async function newVersion(db: Db, actor: ReportActor, id: string, input: { version: number; comment: string }) {
  const comment = text(input.comment, 1000, 'Что исправляется');
  if (!comment) throw badRequest('NO_COMMENT', 'Напишите, что исправляется');
  return withTx(db, async (tx) => {
    const r = await locked(tx, actor, id);
    if (r.status !== 'final') throw conflict('REPORT_NOT_FINAL', 'Исправление создаётся из действующей готовой версии');
    if (r.version !== input.version) throw versionConflict();
    if (r.archivedAt) throw conflict('REPORT_ARCHIVED', 'Отчёт в архиве. Верните его из архива, чтобы исправить');
    if (await tx.report.count({ where: { seriesId: r.seriesId, status: 'draft', deletedAt: null } })) throw conflict('REPORT_HAS_DRAFT', 'Черновик исправления уже есть. Откройте его');
    const next = await tx.report.create({
      data: {
        seriesId: r.seriesId, previousId: r.id, versionNo: r.versionNo + 1, type: r.type, title: r.title, summary: r.summary, periodStart: r.periodStart, periodEnd: r.periodEnd,
        shiftTypeId: r.shiftTypeId, shiftName: r.shiftName, dutyUserId: r.dutyUserId, details: r.details as Prisma.InputJsonValue, changeComment: comment, onlyofficeUrl: r.onlyofficeUrl,
        letterSubject: r.letterSubject, letterTo: r.letterTo, letterNumber: r.letterNumber, letterOn: r.letterOn, letterBody: r.letterBody, createdBy: actor.id,
      }, include,
    });
    const files = await tx.reportFile.findMany({ where: { reportId: r.id, removedAt: null }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });
    const at = Date.now();
    await tx.reportFile.createMany({ data: files.map((f, i) => ({ reportId: next.id, fileId: f.fileId, kind: f.kind, createdBy: actor.id, createdAt: new Date(at + i) })) });
    await log(tx, actor, next, 'version_created', 'создан черновик исправления');
    return getReport(tx, actor, next.id);
  });
}

export async function deleteReport(db: Db, actor: ReportActor, id: string, version: number): Promise<{ openId: string | null }> {
  return withTx(db, async (tx) => {
    const r = await lockedDraft(tx, actor, id, version);
    await tx.report.update({ where: { id }, data: { deletedAt: new Date(), version: { increment: 1 } } });
    await log(tx, actor, r, 'deleted', 'черновик удалён');
    return { openId: r.previousId };
  });
}

export async function archiveReport(db: Db, actor: ReportActor, id: string, input: { version: number; archived: boolean }) {
  return withTx(db, async (tx) => {
    const r = await locked(tx, actor, id);
    if (!actor.perms.has('reports.manage')) throw forbidden();
    if (r.status !== 'final') throw conflict('REPORT_NOT_FINAL', 'В архив уходит действующая готовая версия. Черновик можно удалить');
    if (r.version !== input.version) throw versionConflict();
    if ((r.archivedAt !== null) === input.archived) return getReport(tx, actor, id);
    if (input.archived && (await tx.report.count({ where: { seriesId: r.seriesId, status: 'draft', deletedAt: null } }))) {
      throw conflict('REPORT_HAS_DRAFT', 'У отчёта есть черновик исправления. Завершите или удалите его');
    }
    await tx.report.update({ where: { id }, data: { archivedAt: input.archived ? new Date() : null, version: { increment: 1 } } });
    await log(tx, actor, r, input.archived ? 'archived' : 'unarchived', input.archived ? 'отправлен в архив' : 'возвращён из архива');
    return getReport(tx, actor, id);
  });
}

// ---------------------------------------------------------------- файлы

/**
 * Загрузить файл сразу к отчёту. Отдельной загрузки через POST /files здесь нет намеренно: непривязанный файл
 * оставил бы в общем журнале своё имя.
 */
export async function addReportFile(db: Db, store: FileStore, actor: ReportActor, id: string, name: string, data: Buffer, kind: 'attachment' | 'letter') {
  if (/\.(eml|msg)$/i.test(name.trim())) throw badRequest('BAD_FILE_TYPE', 'Письма (.eml, .msg) не принимаются. Сохраните письмо в PDF и приложите его');
  return withTx(db, async (tx) => {
    const r = await lockedDraft(tx, actor, id);
    if ((await tx.reportFile.count({ where: { reportId: id, removedAt: null } })) >= REPORT_FILES_MAX) {
      throw conflict('REPORT_FILES_LIMIT', `У отчёта не больше ${REPORT_FILES_MAX} файлов`);
    }
    const file = await uploadFile(tx, store, actor, name, data, { neutral: labelOf(r) });
    await tx.reportFile.create({ data: { reportId: id, fileId: file.id, kind, createdBy: actor.id } });
    await log(tx, actor, r, 'file_added', 'приложен файл', { fileId: file.id, sha256: file.sha256 });
    return getReport(tx, actor, id);
  }, { timeout: 60_000 });
}

export async function removeReportFile(db: Db, actor: ReportActor, id: string, linkId: string) {
  return withTx(db, async (tx) => {
    const r = await lockedDraft(tx, actor, id);
    const link = await tx.reportFile.findFirst({ where: { id: linkId, reportId: id } });
    if (!link) throw notFound('Запись о файле');
    if (link.removedAt) throw conflict('FILE_REMOVED', 'Файл уже убрали. Обновите карточку');
    await tx.reportFile.update({ where: { id: linkId }, data: { removedAt: new Date(), removedBy: actor.id } });
    const gone = await deleteIfUnreferenced(tx, actor, link.fileId, `убран из отчёта № ${r.series.number}`);
    await log(tx, actor, r, 'file_removed', 'убран файл', { fileId: link.fileId, fileDeleted: gone });
    return getReport(tx, actor, id);
  });
}

// ---------------------------------------------------------------- кому открыт доступ

/** Кого можно назначить: сотрудники с ib.work и reports.view или reports.soc. У кого reports.manage, отчёт и так открыт. */
const candidatesWhere = (): Prisma.UserWhereInput => ({
  AND: [
    workUsersWhere(),
    { roles: { some: { role: { permissions: { some: { permissionCode: { in: [...VIEWER_PERMS] } } } } } } },
    { NOT: { roles: { some: { role: { permissions: { some: { permissionCode: 'reports.manage' } } } } } } },
  ],
});
export const viewerCandidates = (db: Db) => db.user.findMany({ where: candidatesWhere(), select: { id: true, fullName: true }, orderBy: { fullName: 'asc' } });

async function forGrant(tx: Db, actor: ReportActor, id: string) {
  if (!actor.perms.has('reports.manage')) throw forbidden();
  const r = await locked(tx, actor, id);
  if (!restricted(r.type)) throw conflict('REPORT_OPEN_TYPE', 'Доступ поимённо назначается только отчётам аудита и отчётам регулятору');
  return r;
}

export async function grantViewers(db: Db, actor: ReportActor, id: string, userIds: readonly string[]) {
  const ids = [...new Set(userIds)];
  return withTx(db, async (tx) => {
    const r = await forGrant(tx, actor, id);
    if ((await tx.user.count({ where: { AND: [candidatesWhere(), { id: { in: ids } }] } })) !== ids.length) {
      throw badRequest('BAD_VIEWER', 'Открыть доступ можно только действующему сотруднику ИБ с правом на раздел «Отчёты»');
    }
    const has = new Set((await tx.reportViewer.findMany({ where: { seriesId: r.seriesId, revokedAt: null }, select: { userId: true } })).map((v) => v.userId));
    for (const userId of ids.filter((u) => !has.has(u))) {
      await tx.reportViewer.create({ data: { seriesId: r.seriesId, userId, grantedBy: actor.id } });
      await log(tx, actor, r, 'viewer_granted', 'открыт доступ сотруднику', { userId });
    }
    return getReport(tx, actor, id);
  });
}

export async function revokeViewer(db: Db, actor: ReportActor, id: string, userId: string) {
  return withTx(db, async (tx) => {
    const r = await forGrant(tx, actor, id);
    const v = await tx.reportViewer.findFirst({ where: { seriesId: r.seriesId, userId, revokedAt: null } });
    if (!v) throw conflict('VIEWER_REVOKED', 'Доступ уже закрыт. Обновите карточку');
    await tx.reportViewer.update({ where: { id: v.id }, data: { revokedAt: new Date(), revokedBy: actor.id } });
    await log(tx, actor, r, 'viewer_revoked', 'закрыт доступ сотруднику', { userId });
    return getReport(tx, actor, id);
  });
}
