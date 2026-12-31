// Маршруты раздела «Дежурство SOC» (1.15.0, ADR-0054, docs/specs/duty.md, п. 12). Просмотр — ib.work; создание,
// правка, статусы, импорт, настройки — ещё duty.manage. Модуль не в группе config.service: служебной учётной записи
// раздел закрыт (403 SERVICE_ACCOUNT). Справочник «Смены SOC» — dutyShiftTypeRoutes (settings.manage, в группе).
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { Db } from '../../lib/db.js';
import type { FileStore } from '../../lib/file-store.js';
import { dutyFormSchema, dutyRulesSchema } from '../../lib/duty-settings.js';
import { ErrorResponse } from '../../plugins/errors.js';
import { requireAllPerms, requirePerm } from '../../plugins/rbac.js';
import { actorOf } from '../settings/common.js';
import * as exp from './export.service.js';
import * as imp from './import.service.js';
import { dutyNow, mySchedule } from './now.js';
import * as svc from './service.js';
import * as settings from './settings.js';
import * as subst from './substitutions.js';
import * as wf from './workflow.js';

const tags = ['duty'];
const errors = { 400: ErrorResponse, 401: ErrorResponse, 403: ErrorResponse, 404: ErrorResponse, 409: ErrorResponse };
const IdParams = z.object({ id: z.string().uuid() });
const IsoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Дата в формате ГГГГ-ММ-ДД');
const Version = z.number().int().positive();
const Person = z.object({ id: z.string(), fullName: z.string() }).nullable();
const Status = z.enum(['draft', 'pending', 'approved', 'superseded']);
const Step = z.string().min(1).max(40).nullable();
const Steps = z.array(Step).min(1).max(31);
const FileRef = z.object({ id: z.string(), name: z.string(), mime: z.string(), size: z.number() }).nullable();
const Cell = z.object({ date: z.string(), userId: z.string(), shiftId: z.string(), source: z.enum(['auto', 'manual']) });
const Issue = z.object({
  kind: z.enum(['gap', 'double', 'rest', 'absence_conflict']), date: z.string(), shiftId: z.string().nullable(), userIds: z.array(z.string()),
  hours: z.number().nullable(), blocking: z.boolean(), message: z.string(),
});

export const Schedule = z.object({
  id: z.string(), seriesId: z.string(), team: z.string(),
  periodStart: z.string(), periodEnd: z.string(), label: z.string(), monthLabel: z.string(),
  status: Status, statusLabel: z.string(), versionNo: z.number().int(), previousId: z.string().nullable(), imported: z.boolean(),
  template: z.object({ id: z.string(), name: z.string(), steps: z.array(z.string().nullable()) }).nullable(),
  approverTitle: z.string(), approverName: z.string(), preparedByName: z.string(), comment: z.string(),
  submittedAt: z.string().nullable(), submittedBy: Person, approvedOn: z.string().nullable(), approvedMarkedBy: Person,
  scanFile: FileRef, sourceFile: FileRef, createdBy: Person, createdAt: z.string(), updatedAt: z.string(), version: z.number().int(),
  members: z.array(z.object({
    userId: z.string(), fullName: z.string(), shortName: z.string(), active: z.boolean(), sortOrder: z.number().int(),
    formName: z.string(), formPosition: z.string(), cyclePhase: z.number().int().nullable(), acknowledgedAt: z.string().nullable(),
  })),
  cells: z.array(Cell),
  absences: z.array(z.object({
    id: z.string(), userId: z.string(), dateFrom: z.string(), dateTo: z.string(), kind: z.object({ id: z.string(), value: z.string() }), comment: z.string(),
  })),
  shifts: z.array(z.object({
    id: z.string(), code: z.string(), letter: z.string(), name: z.string(), startsAt: z.string(), endsAt: z.string(), required: z.boolean(),
  })),
  days: z.array(z.object({ date: z.string(), weekday: z.number().int(), working: z.boolean(), holiday: z.boolean(), title: z.string().nullable() })),
  checks: z.object({
    issues: z.array(Issue),
    coverage: z.array(z.object({ date: z.string(), shifts: z.array(z.object({ shiftId: z.string(), userIds: z.array(z.string()) })) })),
    totals: z.array(z.object({ userId: z.string(), shifts: z.number().int(), hours: z.number(), nightHours: z.number() })),
    blocking: z.number().int(), warnings: z.number().int(), gapDays: z.number().int(),
    /** Норма периода по производственному календарю — ориентир (рабочие дни × 8 ч − 1 ч перед праздником). */
    normHours: z.number(),
    /** 22:00–24:00 последнего дня закрывает ночь следующего графика — справка, не ошибка. */
    lastNightNote: z.boolean(),
  }),
  previous: z.object({ id: z.string(), label: z.string(), versionNo: z.number().int() }).nullable(),
  newer: z.object({ id: z.string(), versionNo: z.number().int(), status: z.string() }).nullable(),
  effective: z.object({ id: z.string(), versionNo: z.number().int() }).nullable(),
  /** Изменён без новой подписи (1.20.0, ADR-0063): причина и последняя версия, утверждённая обычным путём. */
  amended: z.object({ reason: z.string(), signedVersion: z.object({ id: z.string(), versionNo: z.number().int() }).nullable() }).nullable(),
  canAmend: z.boolean(),
  /** Замены (1.20.0): только у действующей версии; отменённые — в конце. */
  substitutions: z.array(z.object({
    id: z.string(), date: z.string(), shiftId: z.string(), label: z.string(), fromUserId: z.string(), fromName: z.string(), toUserId: z.string(), toName: z.string(),
    comment: z.string(), restHours: z.number().nullable(), createdBy: z.string(), createdAt: z.string(), late: z.boolean(),
    cancelledAt: z.string().nullable(), cancelledBy: z.string().nullable(), cancelReason: z.string().nullable(),
  })),
  factTotals: z.array(z.object({ userId: z.string(), shifts: z.number().int(), hours: z.number(), nightHours: z.number() })).nullable(),
  canSubstitute: z.boolean(),
  canEdit: z.boolean(), canManage: z.boolean(),
  /** Дежурному действующей версии: когда ознакомился (null — ждём). */
  myAck: z.object({ at: z.string().nullable() }).nullable(),
});

const OnDuty = z.object({
  userId: z.string(), name: z.string(), shift: z.object({ id: z.string(), name: z.string(), letter: z.string() }),
  start: z.string(), end: z.string(), startLocal: z.object({ date: z.string(), time: z.string() }), endLocal: z.object({ date: z.string(), time: z.string() }),
  scheduleId: z.string(),
  /** Кого заменяет; null — дежурит по графику. */
  replaces: z.object({ userId: z.string(), name: z.string() }).nullable(),
});
export const DutyNow = z.object({
  now: z.string(), hasSchedule: z.boolean(), schedule: z.object({ id: z.string(), label: z.string() }).nullable(),
  current: z.array(OnDuty), next: z.array(OnDuty),
});

const MemberIn = z.object({
  userId: z.string().uuid(), formName: z.string().trim().min(1, 'ФИО для формы').max(120), formPosition: z.string().trim().max(200),
});
const AbsenceIn = z.object({ userId: z.string().uuid(), dateFrom: IsoDate, dateTo: IsoDate });
const WizardIn = z.object({
  periodStart: IsoDate, periodEnd: IsoDate, steps: Steps,
  members: z.array(z.object({ userId: z.string().uuid(), phase: z.number().int().min(0).max(30).nullable() })).max(60),
  absences: z.array(AbsenceIn).max(200),
});
const Signatures = { approverTitle: z.string().max(300), approverName: z.string().max(200), preparedByName: z.string().max(200) };

export const dutyRoutes: FastifyPluginAsyncZod<{ db: Db; store: FileStore }> = async (app, { db, store }) => {
  const view = requirePerm('ib.work');
  const manage = requireAllPerms(['ib.work', 'duty.manage']);
  const actor = (request: Parameters<typeof actorOf>[0]): svc.DutyActor => ({ ...actorOf(request), perms: request.user?.permissions ?? new Set<string>() });

  app.get('/duty/schedules', {
    preHandler: view,
    schema: {
      tags, summary: 'Графики дежурств: серии по периоду (вкладки), у каждой — открытая и действующая версии',
      response: {
        200: z.object({
          items: z.array(z.object({
            seriesId: z.string(), periodStart: z.string(), periodEnd: z.string(), label: z.string(), monthLabel: z.string(),
            effective: z.object({ id: z.string(), versionNo: z.number().int() }).nullable(),
            open: z.object({ id: z.string(), versionNo: z.number().int(), status: Status }).nullable(),
            defaultId: z.string(), status: Status,
            versions: z.array(z.object({ id: z.string(), versionNo: z.number().int(), status: Status })),
          })),
          today: z.string(),
        }),
        ...errors,
      },
    },
  }, async () => svc.listSeries(db));

  app.get('/duty/schedules/:id', {
    preHandler: view,
    schema: { tags, summary: 'График: дежурные, сетка, отсутствия, календарь, проверки', params: IdParams, response: { 200: Schedule, ...errors } },
  }, async (request) => svc.scheduleDetail(db, actor(request), request.params.id));

  app.get('/duty/now', {
    preHandler: view,
    schema: { tags, summary: 'Кто на смене сейчас и кто следующий (только утверждённые графики)', response: { 200: DutyNow, ...errors } },
  }, async () => dutyNow(db));

  app.get('/duty/my', {
    preHandler: view,
    schema: {
      tags, summary: 'Мои дежурства: ближайшие смены и графики, с которыми нужно ознакомиться',
      response: {
        200: z.object({
          upcoming: z.array(OnDuty),
          pendingAck: z.array(z.object({ id: z.string(), monthLabel: z.string(), versionNo: z.number().int() })),
        }),
        ...errors,
      },
    },
  }, async (request) => mySchedule(db, actorOf(request).id));

  app.get('/duty/schedules/:id/diff', {
    preHandler: view,
    schema: {
      tags, summary: 'Разница с предыдущей версией: было → стало по ячейкам, добавленные и снятые дежурные', params: IdParams,
      response: {
        200: z.object({
          previous: z.object({ id: z.string(), versionNo: z.number().int() }).nullable(),
          members: z.object({ added: z.array(z.object({ userId: z.string(), name: z.string() })), removed: z.array(z.object({ userId: z.string(), name: z.string() })) }),
          cells: z.array(z.object({ date: z.string(), userId: z.string(), name: z.string(), before: z.string().nullable(), after: z.string().nullable() })),
        }),
        ...errors,
      },
    },
  }, async (request) => wf.diff(db, request.params.id));

  for (const kind of ['form', 'analysis'] as const) {
    app.get(`/duty/schedules/:id/export/${kind}.xlsx`, {
      preHandler: view,
      schema: {
        tags, params: IdParams,
        summary: kind === 'form'
          ? 'Выгрузка по утверждённой форме (.xlsx): График_SOC_<гггг>-<мм>_v<версия>.xlsx; черновик и версию на утверждении — только duty.manage (403); в журнал'
          : 'Выгрузка для анализа (.xlsx): одна строка — одна смена; в журнал',
      },
    }, async (request, reply) => {
      const { fileName, buffer } = kind === 'form'
        ? await exp.exportForm(db, actor(request), request.params.id)
        : await exp.exportAnalysis(db, actor(request), request.params.id);
      return reply
        .header('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
        .header('Content-Disposition', `attachment; filename="duty-${kind}.xlsx"; filename*=UTF-8''${encodeURIComponent(fileName)}`)
        .header('Cache-Control', 'no-store')
        .send(buffer);
    });
  }

  app.post('/duty/schedules/:id/ack', {
    preHandler: view,
    schema: { tags, summary: '«Ознакомлен» с действующей версией (только дежурный графика)', params: IdParams, response: { 200: Schedule, ...errors } },
  }, async (request) => wf.acknowledge(db, actor(request), request.params.id));

  // ---------------------------------------------------------------- мастер и правка (duty.manage)

  app.get('/duty/wizard', {
    preHandler: manage,
    schema: {
      tags, summary: 'Мастер нового графика: период по умолчанию, предыдущий график, дежурные, подписи, шаблоны',
      querystring: z.object({ periodStart: IsoDate.optional() }),
      response: {
        200: z.object({
          periodStart: z.string(), periodEnd: z.string(),
          /** Действующие смены: шаги ротации — по code, предпросмотр — по id. */
          shifts: z.array(z.object({ id: z.string(), code: z.string(), letter: z.string(), name: z.string(), startsAt: z.string(), endsAt: z.string(), required: z.boolean() })),
          previous: z.object({ id: z.string(), label: z.string(), monthLabel: z.string(), templateId: z.string().nullable() }).nullable(),
          members: z.array(z.object({ userId: z.string(), formName: z.string(), formPosition: z.string() })),
          signatures: z.object(Signatures),
          defaultPosition: z.string(),
          users: z.array(z.object({ id: z.string(), fullName: z.string(), formName: z.string() })),
          templates: z.array(z.object({ id: z.string(), name: z.string(), steps: z.array(z.string().nullable()), system: z.boolean() })),
        }),
        ...errors,
      },
    },
  }, async (request) => svc.wizardDefaults(db, request.query.periodStart));

  app.post('/duty/wizard/preview', {
    preHandler: manage,
    schema: {
      tags, summary: 'Предпросмотр мастера: фазы дежурных (продолжение цикла или порядок строк), первые 8 дней, итог проверок',
      body: WizardIn,
      response: {
        200: z.object({
          members: z.array(z.object({ userId: z.string(), phase: z.number().int(), origin: z.enum(['manual', 'continued', 'order', 'order_mismatch']) })),
          previous: z.object({ id: z.string(), monthLabel: z.string() }).nullable(),
          preview: z.object({ dates: z.array(z.string()), cells: z.array(Cell) }),
          checks: z.object({ blocking: z.number().int(), warnings: z.number().int(), gapDays: z.number().int(), issues: z.array(Issue) }),
          /** Отдых между сменами шаблона по кругу: from, to — номера шагов; short — меньше порога. */
          rests: z.array(z.object({ from: z.number().int(), to: z.number().int(), hours: z.number(), short: z.boolean() })),
          minRestHours: z.number(),
        }),
        ...errors,
      },
    },
  }, async (request) => svc.wizardPreview(db, request.body));

  app.post('/duty/schedules', {
    preHandler: manage,
    schema: {
      tags, summary: '«Создать черновик»: назначения по шаблону (auto), отсутствия; период не пересекается с другими графиками (409 PERIOD_OVERLAP)',
      body: WizardIn.extend({
        templateId: z.string().uuid().nullable(),
        members: z.array(MemberIn.extend({ phase: z.number().int().min(0).max(30).nullable() })).min(1).max(60),
        absences: z.array(AbsenceIn.extend({ kindId: z.string().uuid(), comment: z.string().max(500).default('') })).max(200),
        ...Signatures,
      }),
      response: { 201: Schedule, ...errors },
    },
  }, async (request, reply) => reply.status(201).send(await svc.createSchedule(db, actor(request), request.body)));

  // ---------------------------------------------------------------- импорт утверждённой формы (.xlsx)

  const ImportRow = z.object({
    line: z.number().int(), formName: z.string(), formPosition: z.string(), nights: z.array(z.number().int()), days: z.array(z.number().int()),
    match: z.string().nullable(), suggestions: z.array(z.object({ userId: z.string(), fullName: z.string() })),
  });
  app.post('/duty/import/preview', {
    preHandler: manage,
    schema: {
      tags, summary: 'Импорт утверждённой формы, шаг 1: разбор файла (загружен через POST /files) и подсказки сопоставления ФИО',
      body: z.object({ fileId: z.string().uuid() }),
      response: {
        200: z.object({
          fileId: z.string(), fileName: z.string(), sheet: z.string(),
          month: z.number().int().nullable(), year: z.number().int().nullable(), dayNumbers: z.array(z.number().int()),
          period: z.object({ periodStart: z.string(), periodEnd: z.string() }).nullable(), overlap: z.string().nullable(),
          rows: z.array(ImportRow), users: z.array(z.object({ id: z.string(), fullName: z.string() })),
          approverTitle: z.string(), approverName: z.string(), preparedByName: z.string(), warnings: z.array(z.string()),
        }),
        ...errors,
      },
    },
  }, async (request) => imp.importPreview(db, store, actor(request), request.body.fileId));

  app.post('/duty/import', {
    preHandler: manage,
    schema: {
      tags, summary: 'Импорт, шаг 2: утверждённая версия 1 новой серии (imported). Все строки сопоставлены (400 UNMATCHED_MEMBERS), период не пересекается (409 PERIOD_OVERLAP)',
      body: z.object({
        fileId: z.string().uuid(),
        year: z.number().int().min(2000).max(2100).nullable(), month: z.number().int().min(0).max(11).nullable(),
        members: z.array(z.object({ line: z.number().int(), userId: z.string().uuid().nullable() })).max(60),
        approvedOn: IsoDate,
        ...Signatures,
      }),
      response: { 201: Schedule, ...errors },
    },
  }, async (request, reply) => reply.status(201).send(await imp.importApply(db, store, actor(request), request.body)));

  app.put('/duty/schedules/:id/cells', {
    preHandler: manage,
    schema: {
      tags, summary: 'Поставить или снять смену в ячейке (только черновик; 409 SCHEDULE_LOCKED, VERSION_CONFLICT, ABSENCE_DATE). Ячейка становится ручной',
      params: IdParams,
      body: z.object({ date: IsoDate, userId: z.string().uuid(), shiftId: z.string().uuid().nullable(), version: Version }),
      response: { 200: Schedule, ...errors },
    },
  }, async (request) => svc.setCell(db, actor(request), request.params.id, request.body));

  app.post('/duty/schedules/:id/absences', {
    preHandler: manage,
    schema: {
      tags, summary: 'Отсутствие с даты по дату: смены на эти даты снимаются', params: IdParams,
      body: AbsenceIn.extend({ kindId: z.string().uuid(), comment: z.string().max(500).default(''), version: Version }),
      response: { 200: z.object({ removedShifts: z.number().int(), schedule: Schedule }), ...errors },
    },
  }, async (request) => svc.addAbsence(db, actor(request), request.params.id, request.body));

  app.post('/duty/schedules/:id/absences/:absenceId/remove', {
    preHandler: manage,
    schema: {
      tags, summary: 'Снять отсутствие', params: z.object({ id: z.string().uuid(), absenceId: z.string().uuid() }),
      body: z.object({ version: Version }), response: { 200: Schedule, ...errors },
    },
  }, async (request) => svc.removeAbsence(db, actor(request), request.params.id, request.params.absenceId, request.body.version));

  app.put('/duty/schedules/:id/members', {
    preHandler: manage,
    schema: {
      tags, summary: 'Дежурные и порядок строк; снятые — вместе со своими сменами и отсутствиями', params: IdParams,
      body: z.object({ members: z.array(MemberIn.extend({ cyclePhase: z.number().int().min(0).max(30).nullable() })).min(1).max(60), version: Version }),
      response: { 200: Schedule, ...errors },
    },
  }, async (request) => svc.setMembers(db, actor(request), request.params.id, request.body));

  app.patch('/duty/schedules/:id', {
    preHandler: manage,
    schema: { tags, summary: 'Подписи графика (только черновик)', params: IdParams, body: z.object({ ...Signatures, version: Version }), response: { 200: Schedule, ...errors } },
  }, async (request) => svc.updateHeader(db, actor(request), request.params.id, request.body));

  app.post('/duty/schedules/:id/refill', {
    preHandler: manage,
    schema: {
      tags, summary: '«Перезаполнить по ротации»: apply=false — только счёт изменений; ручные ячейки не трогаются', params: IdParams,
      body: z.object({ apply: z.boolean(), version: Version, steps: Steps.nullable().optional() }),
      response: {
        200: z.object({ add: z.number().int(), change: z.number().int(), remove: z.number().int(), manualKept: z.number().int(), schedule: Schedule.nullable() }),
        ...errors,
      },
    },
  }, async (request) => svc.refill(db, actor(request), request.params.id, request.body));

  app.get('/duty/schedules/:id/candidates', {
    preHandler: manage,
    schema: {
      tags, summary: 'Подобрать замену для пробела: сначала с отдыхом не меньше порога, иначе свободные с пометкой', params: IdParams,
      querystring: z.object({ date: IsoDate, shiftId: z.string().uuid() }),
      response: {
        200: z.object({
          shift: z.object({ id: z.string(), name: z.string(), label: z.string() }).nullable(), minRestHours: z.number(),
          items: z.array(z.object({ userId: z.string(), shortName: z.string(), restHours: z.number().nullable(), shortRest: z.boolean() })),
        }),
        ...errors,
      },
    },
  }, async (request) => svc.candidates(db, request.params.id, request.query.date, request.query.shiftId));

  const Slot = { date: IsoDate, shiftId: z.string().uuid(), fromUserId: z.string().uuid() };
  app.get('/duty/schedules/:id/substitutes', {
    preHandler: manage,
    schema: {
      tags, summary: 'Кто может заменить в смене утверждённого графика: отдых и причина, если нельзя', params: IdParams, querystring: z.object(Slot),
      response: {
        200: z.object({
          label: z.string(), minRestHours: z.number(),
          items: z.array(z.object({ userId: z.string(), shortName: z.string(), restHours: z.number().nullable(), shortRest: z.boolean(), blocked: z.string().nullable() })),
        }),
        ...errors,
      },
    },
  }, async (request) => subst.substituteCandidates(db, request.params.id, request.query));

  app.post('/duty/schedules/:id/substitutions', {
    preHandler: manage,
    schema: {
      tags, summary: 'Поставить замену в утверждённом графике; график и выгрузки не меняются. Короткий отдых — 409 SHORT_REST без подтверждения', params: IdParams,
      body: z.object({ ...Slot, toUserId: z.string().uuid(), comment: z.string().max(500), confirmShortRest: z.boolean() }),
      response: { 201: Schedule, ...errors },
    },
  }, async (request, reply) => {
    await subst.createSubstitution(db, actor(request), request.params.id, request.body);
    return reply.code(201).send(await svc.scheduleDetail(db, actor(request), request.params.id));
  });

  app.post('/duty/substitutions/:id/cancel', {
    preHandler: manage,
    schema: { tags, summary: 'Отменить замену: в смене снова тот, кто в графике', params: IdParams, body: z.object({ reason: z.string().max(500) }), response: { 200: Schedule, ...errors } },
  }, async (request) => svc.scheduleDetail(db, actor(request), await subst.cancelSubstitution(db, actor(request), request.params.id, request.body.reason)));

  app.post('/duty/schedules/:id/archive', {
    preHandler: manage,
    schema: { tags, summary: 'Удалить черновик (в архив)', params: IdParams, body: z.object({ version: Version }), response: { 200: z.object({ ok: z.boolean() }), ...errors } },
  }, async (request) => svc.archiveDraft(db, actor(request), request.params.id, request.body.version));

  // ---------------------------------------------------------------- статусы

  app.post('/duty/schedules/:id/submit', {
    preHandler: manage,
    schema: {
      tags, summary: '«Отправить на утверждение»: пробелы покрытия — 409 COVERAGE_GAPS; отдых меньше порога — комментарий обязателен (400 REST_COMMENT_REQUIRED)',
      params: IdParams, body: z.object({ version: Version, comment: z.string().max(1000).default('') }), response: { 200: Schedule, ...errors },
    },
  }, async (request) => wf.submit(db, actor(request), request.params.id, request.body));

  app.post('/duty/schedules/:id/return', {
    preHandler: manage,
    schema: { tags, summary: '«Вернуть в черновик» с комментарием', params: IdParams, body: z.object({ version: Version, comment: z.string().max(1000) }), response: { 200: Schedule, ...errors } },
  }, async (request) => wf.returnToDraft(db, actor(request), request.params.id, request.body));

  app.post('/duty/schedules/:id/approve', {
    preHandler: manage,
    schema: {
      tags, summary: '«Отметить утверждённым»: дата утверждения, скан подписанного (pdf, png, jpg) по желанию; прежняя утверждённая версия — «Заменён»',
      params: IdParams, body: z.object({ version: Version, approvedOn: IsoDate, scanFileId: z.string().uuid().nullable() }),
      response: { 200: z.object({ warnings: z.array(z.string()), schedule: Schedule }), ...errors },
    },
  }, async (request) => wf.approve(db, actor(request), request.params.id, request.body));

  app.post('/duty/schedules/:id/amend', {
    preHandler: manage,
    schema: {
      tags, summary: '«Применить без новой подписи»: черновик изменения сразу становится действующей версией; причина обязательна, пробелы — 409 COVERAGE_GAPS',
      params: IdParams, body: z.object({ version: Version, reason: z.string().max(1000) }),
      response: { 200: z.object({ warnings: z.array(z.string()), schedule: Schedule }), ...errors },
    },
  }, async (request) => wf.amend(db, actor(request), request.params.id, request.body));

  app.post('/duty/schedules/:id/scan', {
    preHandler: manage,
    schema: { tags, summary: 'Приложить скан к утверждённой версии — один раз', params: IdParams, body: z.object({ version: Version, fileId: z.string().uuid() }), response: { 200: Schedule, ...errors } },
  }, async (request) => wf.attachScan(db, actor(request), request.params.id, request.body));

  app.post('/duty/schedules/:id/revise', {
    preHandler: manage,
    schema: { tags, summary: '«Изменить график»: черновик версии N+1 из действующей', params: IdParams, body: z.object({ version: Version }), response: { 201: Schedule, ...errors } },
  }, async (request, reply) => reply.status(201).send(await wf.revise(db, actor(request), request.params.id, request.body)));

  // ---------------------------------------------------------------- настройки раздела

  const SettingsOut = z.object({ form: dutyFormSchema, formVersion: z.number().int(), rules: dutyRulesSchema, rulesVersion: z.number().int() });
  app.get('/duty/settings', {
    preHandler: view,
    schema: { tags, summary: 'Настройки раздела: тексты формы и правила', response: { 200: SettingsOut, ...errors } },
  }, async () => settings.getSettings(db));

  app.put('/duty/settings/form', {
    preHandler: manage,
    schema: { tags, summary: 'Тексты формы графика', body: z.object({ form: dutyFormSchema, version: z.number().int().min(0) }), response: { 200: SettingsOut, ...errors } },
  }, async (request) => settings.setForm(db, actorOf(request), request.body));

  app.put('/duty/settings/rules', {
    preHandler: manage,
    schema: { tags, summary: 'Правила: порог отдыха, ночные часы, полоса на мониторе', body: z.object({ rules: dutyRulesSchema, version: z.number().int().min(0) }), response: { 200: SettingsOut, ...errors } },
  }, async (request) => settings.setRules(db, actorOf(request), request.body));

  const Templates = z.object({
    items: z.array(z.object({
      id: z.string(), name: z.string(), steps: z.array(z.string().nullable()), system: z.boolean(), archived: z.boolean(), version: z.number().int(), rests: z.array(z.number()),
    })),
  });
  app.get('/duty/templates', {
    preHandler: view,
    schema: { tags, summary: 'Шаблоны ротации', querystring: z.object({ archived: z.coerce.boolean().default(false) }), response: { 200: Templates, ...errors } },
  }, async (request) => settings.listTemplates(db, request.query.archived));

  app.post('/duty/templates', {
    preHandler: manage,
    schema: { tags, summary: 'Новый шаблон ротации', body: z.object({ name: z.string().max(200), steps: Steps }), response: { 201: z.object({ id: z.string() }), ...errors } },
  }, async (request, reply) => reply.status(201).send(await settings.createTemplate(db, actorOf(request), request.body)));

  app.patch('/duty/templates/:id', {
    preHandler: manage,
    schema: { tags, summary: 'Переименовать шаблон или отправить в архив', params: IdParams, body: z.object({ name: z.string().max(200).optional(), archived: z.boolean().optional(), version: Version }), response: { 200: Templates, ...errors } },
  }, async (request) => settings.updateTemplate(db, actorOf(request), request.params.id, request.body));
};

// ---------------------------------------------------------------- «Смены SOC» в «Справочниках» (settings.manage)

const ShiftTypes = z.object({
  items: z.array(z.object({
    id: z.string(), code: z.string(), letter: z.string(), name: z.string(), formName: z.string(), formCaption: z.string(),
    startsAt: z.string(), endsAt: z.string(), required: z.boolean(), sortOrder: z.number().int(), archived: z.boolean(), version: z.number().int(),
    hours: z.number(), nightHours: z.number(), used: z.number().int(),
  })),
});
const HM = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Время в формате ЧЧ:ММ');
const ShiftIn = z.object({
  letter: z.string().trim().min(1).max(2), name: z.string().trim().min(1).max(60), formName: z.string().trim().max(40),
  formCaption: z.string().max(60), startsAt: HM, endsAt: HM, required: z.boolean(),
});

export const dutyShiftTypeRoutes: FastifyPluginAsyncZod<{ db: Db }> = async (app, { db }) => {
  const guard = requirePerm('settings.manage');
  app.get('/duty/shift-types', {
    preHandler: guard,
    schema: { tags: ['catalogs'], summary: 'Справочник «Смены SOC»: время, подписи формы, «обязательна каждые сутки», часы и ночные часы', response: { 200: ShiftTypes, ...errors } },
  }, async () => settings.listShiftTypes(db));

  app.post('/duty/shift-types', {
    preHandler: guard,
    schema: { tags: ['catalogs'], summary: 'Новая смена', body: ShiftIn.extend({ code: z.string().max(31) }), response: { 201: z.object({ id: z.string() }), ...errors } },
  }, async (request, reply) => reply.status(201).send(await settings.createShiftType(db, actorOf(request), request.body)));

  app.patch('/duty/shift-types/:id', {
    preHandler: guard,
    schema: {
      tags: ['catalogs'], summary: 'Изменить смену или отправить в архив; время используемой смены не меняется (409 SHIFT_IN_USE)', params: IdParams,
      body: ShiftIn.partial().extend({ archived: z.boolean().optional(), version: Version }), response: { 200: ShiftTypes, ...errors },
    },
  }, async (request) => settings.updateShiftType(db, actorOf(request), request.params.id, request.body));
};
