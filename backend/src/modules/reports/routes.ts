// Маршруты «Отчётов» (1.18.0, ADR-0059). На каждом — ib.work и один из кодов reports.*, затем проверка типа в сервисе.
// Модуль не в группе config.service: служебной учётной записи раздел закрыт.
import type { FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { Db } from '../../lib/db.js';
import { badRequest } from '../../lib/errors.js';
import type { FileStore } from '../../lib/file-store.js';
import { MAX_FILE_BYTES } from '../../lib/file-type.js';
import { PageQuery } from '../../lib/pagination.js';
import { ErrorResponse } from '../../plugins/errors.js';
import { requireAllPerms, requireAnyPerm, requirePerm } from '../../plugins/rbac.js';
import { FileOut } from '../files/routes.js';
import { actorOf } from '../settings/common.js';
import { REPORT_PERMS, REPORT_TYPES } from './access.js';
import * as svc from './service.js';

const tags = ['reports'];
const errors = { 400: ErrorResponse, 401: ErrorResponse, 403: ErrorResponse, 404: ErrorResponse, 409: ErrorResponse, 413: ErrorResponse };
const IdParams = z.object({ id: z.string().uuid() });
const IsoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Дата в формате ГГГГ-ММ-ДД');
const Version = z.number().int().positive();
const Type = z.enum(REPORT_TYPES);
const Status = z.enum(['draft', 'final', 'superseded']);
const Person = z.object({ id: z.string(), fullName: z.string() });

const Row = z.object({
  id: z.string(), number: z.number().int(), versionNo: z.number().int(), type: Type, typeLabel: z.string(), title: z.string(),
  periodStart: z.string(), periodEnd: z.string(), shiftName: z.string().nullable(), dutyUser: Person.nullable(),
  status: Status, statusLabel: z.string(), restricted: z.boolean(), archived: z.boolean(), author: Person, createdAt: z.string(), updatedAt: z.string(), canEdit: z.boolean(),
});
export const ReportOut = Row.extend({
  seriesId: z.string(), summary: z.string(), shiftTypeId: z.string().nullable(), changeComment: z.string(), onlyofficeUrl: z.string(),
  letter: z.object({ subject: z.string(), to: z.string(), number: z.string(), on: z.string().nullable(), body: z.string() }),
  version: z.number().int(), finalizedAt: z.string().nullable(), finalizedBy: Person.nullable(),
  files: z.array(z.object({ id: z.string(), kind: z.enum(['attachment', 'letter']), file: FileOut })),
  versions: z.array(z.object({ id: z.string(), versionNo: z.number().int(), status: z.string(), statusLabel: z.string(), changeComment: z.string(), finalizedAt: z.string().nullable() })),
  /** «Кому открыт доступ», с отозванными; null — тип открытый или нет права назначать. */
  viewers: z.array(z.object({ id: z.string(), user: Person, grantedBy: Person, grantedAt: z.string(), revokedBy: Person.nullable(), revokedAt: z.string().nullable() })).nullable(),
  history: z.array(z.object({ id: z.string(), at: z.string(), user: Person.nullable(), summary: z.string() })),
  can: z.object({ edit: z.boolean(), finalize: z.boolean(), delete: z.boolean(), newVersion: z.boolean(), archive: z.boolean(), grant: z.boolean() }),
});

const Fields = {
  summary: z.string().max(10_000).optional(), shiftTypeId: z.string().uuid().optional(), dutyUserId: z.string().uuid().nullable().optional(),
  onlyofficeUrl: z.string().max(2000).optional(),
  letter: z.object({
    subject: z.string().max(1000).optional(), to: z.string().max(2000).optional(), number: z.string().max(200).optional(), on: IsoDate.nullable().optional(), body: z.string().max(40_000).optional(),
  }).optional(),
};

export const reportRoutes: FastifyPluginAsyncZod<{ db: Db; store: FileStore; docUrlPrefix: string }> = async (app, { db, store, docUrlPrefix }) => {
  const view = [requirePerm('ib.work'), requireAnyPerm(REPORT_PERMS)];
  const edit = [requirePerm('ib.work'), requireAnyPerm(['reports.soc', 'reports.manage'])];
  const manage = requireAllPerms(['ib.work', 'reports.manage']);
  const actor = (request: FastifyRequest): svc.ReportActor => ({ ...actorOf(request), perms: request.user?.permissions ?? new Set<string>() });
  const policy = { urlPrefix: docUrlPrefix };
  const card = { 200: ReportOut, ...errors };

  app.get('/reports', {
    preHandler: view,
    schema: {
      tags, summary: 'Отчёты: строка на серию (готовая версия или первый черновик); числа по типам — с теми же фильтрами',
      querystring: PageQuery.extend({
        type: Type.optional(), status: z.enum(['draft', 'final']).optional(), from: IsoDate.optional(), to: IsoDate.optional(), authorId: z.string().uuid().optional(),
        q: z.string().max(200).optional(), archived: z.enum(['0', '1']).optional(),
      }),
      response: {
        200: z.object({
          items: z.array(Row), nextCursor: z.string().nullable(), total: z.number().int(),
          counts: z.array(z.object({ type: Type, label: z.string(), count: z.number().int() })), authors: z.array(Person),
        }), ...errors,
      },
    },
  }, async (request) => svc.listReports(db, actor(request), { ...request.query, archived: request.query.archived === '1' }));

  app.get('/reports/options', {
    preHandler: view,
    schema: {
      tags, summary: 'Для формы: какие типы можно создать, смены и сотрудники',
      response: { 200: z.object({ types: z.array(z.object({ type: Type, label: z.string(), restricted: z.boolean() })), shifts: z.array(z.object({ id: z.string(), name: z.string() })), people: z.array(Person) }), ...errors },
    },
  }, async (request) => svc.reportOptions(db, actor(request)));

  app.get('/reports/duty', {
    preHandler: edit,
    schema: { tags, summary: 'Дежурный смены по действующему графику', querystring: z.object({ date: IsoDate, shiftTypeId: z.string().uuid() }), response: { 200: z.object({ user: Person.nullable() }), ...errors } },
  }, async (request) => ({ user: await svc.dutyOf(db, request.query.date, request.query.shiftTypeId) }));

  app.get('/reports/viewer-candidates', {
    preHandler: manage, schema: { tags, summary: 'Кому можно открыть отчёт аудита или отчёт регулятору', response: { 200: z.object({ items: z.array(Person) }), ...errors } },
  }, async () => ({ items: await svc.viewerCandidates(db) }));

  app.post('/reports', {
    preHandler: edit,
    schema: {
      tags, summary: 'Создать черновик. Тип потом не меняется',
      body: z.object({ type: Type, title: z.string().min(1).max(1000), periodStart: IsoDate, periodEnd: IsoDate, ...Fields }), response: { 201: ReportOut, ...errors },
    },
  }, async (request, reply) => reply.status(201).send(await svc.createReport(db, actor(request), request.body, policy)));

  app.get('/reports/:id', { preHandler: view, schema: { tags, summary: 'Карточка отчёта; недоступный — 404', params: IdParams, response: card } },
    async (request) => svc.getReport(db, actor(request), request.params.id));

  app.patch('/reports/:id', {
    preHandler: edit,
    schema: {
      tags, summary: 'Изменить черновик (version обязателен; готовый — 409 REPORT_FINAL)', params: IdParams,
      body: z.object({ version: Version, title: z.string().max(1000).optional(), periodStart: IsoDate.optional(), periodEnd: IsoDate.optional(), ...Fields }), response: card,
    },
  }, async (request) => svc.updateReport(db, actor(request), request.params.id, request.body, policy));

  app.delete('/reports/:id', {
    preHandler: edit,
    schema: {
      tags, summary: 'Удалить черновик (мягко). openId — готовая версия, которая остаётся действующей', params: IdParams, querystring: z.object({ version: z.coerce.number().int().positive() }),
      response: { 200: z.object({ openId: z.string().nullable() }), ...errors },
    },
  }, async (request) => svc.deleteReport(db, actor(request), request.params.id, request.query.version));

  app.post('/reports/:id/finalize', { preHandler: edit, schema: { tags, summary: '«Готов»: содержимое больше не меняется', params: IdParams, body: z.object({ version: Version }), response: card } },
    async (request) => svc.finalizeReport(db, actor(request), request.params.id, request.body.version));

  app.post('/reports/:id/versions', {
    preHandler: edit,
    schema: { tags, summary: 'Черновик исправления готового отчёта', params: IdParams, body: z.object({ version: Version, comment: z.string().max(2000) }), response: { 201: ReportOut, ...errors } },
  }, async (request, reply) => reply.status(201).send(await svc.newVersion(db, actor(request), request.params.id, request.body)));

  app.post('/reports/:id/archive', { preHandler: manage, schema: { tags, summary: 'В архив и обратно (готовая версия)', params: IdParams, body: z.object({ version: Version, archived: z.boolean() }), response: card } },
    async (request) => svc.archiveReport(db, actor(request), request.params.id, request.body));

  app.post('/reports/:id/files', {
    preHandler: edit, bodyLimit: MAX_FILE_BYTES,
    schema: {
      tags, summary: 'Приложить файл к черновику: тело — содержимое (application/octet-stream), имя — X-File-Name. До 25 МБ, до 50 у отчёта; .eml и .msg не принимаются',
      params: IdParams, querystring: z.object({ kind: z.enum(['attachment', 'letter']).default('attachment') }), headers: z.object({ 'x-file-name': z.string().min(1).max(1000) }).passthrough(),
      response: { 201: ReportOut, ...errors },
    },
  }, async (request, reply) => {
    if (!Buffer.isBuffer(request.body)) throw badRequest('BAD_BODY', 'Файл передаётся телом запроса (application/octet-stream)');
    let name: string;
    try {
      name = decodeURIComponent(request.headers['x-file-name'] as string);
    } catch {
      throw badRequest('BAD_FILE_NAME', 'Имя файла передано неверно');
    }
    return reply.status(201).send(await svc.addReportFile(db, store, actor(request), request.params.id, name, request.body, request.query.kind));
  });

  app.delete('/reports/:id/files/:linkId', { preHandler: edit, schema: { tags, summary: 'Убрать файл из черновика', params: IdParams.extend({ linkId: z.string().uuid() }), response: card } },
    async (request) => svc.removeReportFile(db, actor(request), request.params.id, request.params.linkId));

  app.post('/reports/:id/viewers', { preHandler: manage, schema: { tags, summary: 'Открыть доступ поимённо (аудит и отчёт регулятору)', params: IdParams, body: z.object({ userIds: z.array(z.string().uuid()).min(1).max(50) }), response: card } },
    async (request) => svc.grantViewers(db, actor(request), request.params.id, request.body.userIds));

  app.delete('/reports/:id/viewers/:userId', { preHandler: manage, schema: { tags, summary: 'Закрыть доступ; действует сразу', params: IdParams.extend({ userId: z.string().uuid() }), response: card } },
    async (request) => svc.revokeViewer(db, actor(request), request.params.id, request.params.userId));
};
