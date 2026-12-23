import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { conflict } from '../../lib/errors.js';
import { z } from 'zod';
import type { Db } from '../../lib/db.js';
import { ErrorResponse } from '../../plugins/errors.js';
import { requirePerm } from '../../plugins/rbac.js';
import { actorOf } from '../settings/common.js';
import { describeRules } from '../automations/service.js';
import { FileOut } from '../files/routes.js';
import * as board from './board.js';
import { vulnTaskGroups } from './auto-groups.js';
import * as taskFiles from './files.js';
import * as bulk from './bulk.js';
import { BULK_ACTION_MAX, BULK_ACTIONS, runBulk } from './bulk-actions.js';
import { getTaskBoardSettings } from './board-settings.js';
import { addDaysIso, todayIso } from '../../lib/today.js';
import type { TaskActor } from './flow.js';
import { PROCESS_ACTIONS, runAction, TAKE_MANY_MAX, takeMany, withActions } from './process.js';
import { exportTaskReport, REPORT_LIMIT, REPORT_PERIODS } from './report.js';
import { myScopes, TASK_MODULES, TASK_SCOPES } from './scope.js';
import { STATS_LIMIT, taskStats } from './stats.js';
import { replaceReviewer } from './reviewer.js';
import { myDay } from './today.js';

const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
import * as svc from './service.js';

const tags = ['tasks'];
const errors = { 400: ErrorResponse, 401: ErrorResponse, 403: ErrorResponse, 404: ErrorResponse, 409: ErrorResponse };
const IdParams = z.object({ id: z.string().uuid() });
const Version = z.object({ version: z.number().int().positive() });
const IsoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Дата в формате ГГГГ-ММ-ДД');

const Item = z.object({ id: z.string(), value: z.string(), color: z.string().nullable(), systemKey: z.string().nullable() });
const Person = z.object({ id: z.string(), fullName: z.string() });
const OriginLetter = z.object({ id: z.string(), number: z.number().int(), status: z.enum(['draft', 'review', 'approved', 'sent']), deleted: z.boolean() });
export const Task = z.object({
  id: z.string(),
  number: z.number().int(),
  title: z.string(),
  description: z.string(),
  status: Item,
  priority: Item,
  category: Item,
  assignee: Person.nullable(),
  /** Общая задача (1.6.4): кто может взять её себе; пусто — любой сотрудник ИБ. */
  candidates: z.array(Person),
  /** Проверяющий (релиз 1.4.0, ADR-0028): у задачи «На проверке»; null — проверка по правилам до 1.4.0 или задача не на проверке. */
  reviewer: Person.nullable(),
  dueDate: z.string().nullable(),
  overdue: z.boolean(),
  urgent: z.boolean(),
  /**
   * Откуда задача: manual, mail, automation, document, evidence. Строка, а не перечисление: значение из более новой
   * версии портала отдаётся как есть, без 500 (1.9.0, «расширить → перенести → сузить»); интерфейс показывает «Другое».
   */
  source: z.string(),
  /** Задача модуля писем (1.9.0): расписание — правило, плановая дата, письмо и этапы; письмо — срочная рассылка или доработка. */
  origin: z.discriminatedUnion('kind', [
    z.object({
      kind: z.literal('schedule'),
      rule: z.object({ id: z.string(), title: z.string() }),
      plannedDate: z.string(),
      letter: OriginLetter.nullable(),
      /** Этапы: черновик, согласование, отправка — выполнены по статусу письма; просрочен — невыполненный со сроком раньше сегодня. */
      stages: z.array(z.object({ key: z.enum(['draft', 'review', 'send']), due: z.string(), done: z.boolean(), overdue: z.boolean() })),
      /** Письмо отмечено отправленным — подсказка «Письмо отправлено — завершите задачу». */
      letterSent: z.boolean(),
    }),
    z.object({ kind: z.literal('letter'), reason: z.enum(['urgent', 'rework']), letter: OriginLetter, letterSent: z.boolean() }),
    /** Задача автоматизации контроля документа (1.11.0): документ, автоматизация, механизм контроля, номинальная дата запуска. */
    z.object({
      kind: z.literal('document_control'),
      document: z.object({ id: z.string(), number: z.number().int(), title: z.string() }),
      automation: z.object({ id: z.string(), title: z.string() }),
      control: z.object({ position: z.number().int(), requirement: z.string() }).nullable(),
      nominalDate: z.string(),
    }),
  ]).nullable(),
  record: z.object({ id: z.string(), registerId: z.string(), number: z.number().int() }).nullable(),
  automationId: z.string().nullable(),
  /** Метки получателей задачи автоматизации («Руководитель ДИКТ», «Владелец системы»…). */
  recipientLabel: z.string().nullable(),
  /** Задача по документу (этап 6): пересмотр (review) или доработка после возврата (returned). */
  document: z.object({ id: z.string(), number: z.number().int(), reason: z.enum(['review', 'returned', 'stage']) }).nullable(),
  /** Задача по доказательству (этап 7): отклонено или истекает срок действия. */
  evidence: z.object({ id: z.string(), number: z.number().int(), reason: z.enum(['rejected', 'expiring']) }).nullable(),
  completedAt: z.string().nullable(),
  /** Цепочка (1.7.0, ADR-0035): группировка по теме, на процесс не влияет. */
  chain: z.object({ id: z.string(), number: z.number().int(), title: z.string(), status: z.enum(['open', 'closed']), kind: z.enum(['manual', 'system']) }).nullable(),
  createdBy: Person.nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
  archived: z.boolean(),
  /** Почему портал убрал задачу в архив (1.17.0); code — строка: неизвестное значение отдаётся как есть. */
  archiveReason: z.object({ code: z.string(), text: z.string(), replacedBy: z.object({ id: z.string(), number: z.number().int() }).nullable() }).nullable(),
  commentCount: z.number().int(),
  fileCount: z.number().int(),
  version: z.number().int(),
  /** Кнопки процесса, доступные текущему пользователю (ADR-0022, ADR-0028): take, start, submit, complete, accept, return. */
  actions: z.array(z.enum(PROCESS_ACTIONS)),
});
const TaskDetail = Task.extend({
  record: z.object({
    id: z.string(), registerId: z.string(), registerName: z.string(), number: z.number().int(), title: z.string(),
    /** 1.6.1: реестр или запись удалены — задача остаётся. */
    registerDeleted: z.boolean(), recordDeleted: z.boolean(),
  }).nullable(),
  /** Метки и их e-mail: если ответственного нет, сотрудник ИБ пишет им вручную (для справки: письма портал не отправляет). */
  recipients: z.array(z.object({ label: z.string(), emails: z.array(z.string()) })),
  mail: z.object({
    from: z.string(), subject: z.string(), sent: z.string(), body: z.string(),
    rule: z.object({ id: z.string(), label: z.string() }).nullable(), ruleHits: z.array(z.string()), dueReason: z.string(),
  }).nullable(),
});
const Comment = z.object({
  id: z.string(), body: z.string(), files: z.array(z.object({ linkId: z.string(), file: FileOut })), author: Person.nullable(), automatic: z.boolean(), createdAt: z.string(),
  /** Комментарий перехода между колонками (релиз 1.2.0): откуда, куда и проверяющий, зафиксированный переходом (1.4.0). */
  transition: z.object({ from: z.string().nullable(), to: z.string(), reviewer: z.string().nullable() }).nullable(),
});

/** Файл задачи (1.17.0): связь, сам файл и может ли пользователь её снять. */
const TaskFile = z.object({
  id: z.string(), file: FileOut, commentId: z.string().nullable(), addedBy: Person, addedAt: z.string(), canRemove: z.boolean(),
});
const TaskFiles = z.object({ items: z.array(TaskFile) });
const FileIds = z.array(z.string().uuid()).max(taskFiles.TASK_FILES_AT_ONCE);

const view = requirePerm('ib.work');

type TaskOut = z.infer<typeof Task>;
const asTask = (t: unknown) => t as TaskOut;
/** Пользователь с правами сессии: процесс задач проверяет их в сервисе (tasks.assign, tasks.status.override; tasks.review — задачи до 1.4.0). */
const taskActor = (request: Parameters<typeof actorOf>[0]): TaskActor => ({ ...actorOf(request), perms: request.user?.permissions ?? new Set<string>() });

export const taskRoutes: FastifyPluginAsyncZod<{ db: Db }> = async (app, { db }) => {
  app.get('/tasks', {
    preHandler: view,
    schema: {
      tags, summary: 'Задачи на доске или в архиве (archived=true), с фильтром по категории',
      querystring: z.object({
        archived: z.enum(['true', 'false']).optional(),
        categoryId: z.string().uuid().optional(),
        /** Создано правилом автоматизации (релиз 1.1.0). */
        automationId: z.string().uuid().optional(),
        overdue: z.enum(['true', 'false']).optional(),
        /** Только задачи цепочки (1.7.0). */
        chainId: z.string().uuid().optional(),
        /** Только задачи колонки (1.15.1): раскрытая карточка системной цепочки. */
        statusId: z.string().uuid().optional(),
        limit: z.coerce.number().int().min(1).max(svc.BOARD_LIMIT).default(svc.BOARD_LIMIT),
        cursor: z.string().max(20).optional(),
      }),
      response: {
        200: z.object({
          items: z.array(Task), nextCursor: z.string().nullable(), total: z.number().int(),
          categories: z.array(z.object({ categoryId: z.string(), count: z.number().int() })), archivedTotal: z.number().int(),
          automations: z.array(z.object({ automationId: z.string(), label: z.string(), count: z.number().int() })),
        }),
        ...errors,
      },
    },
  }, async (request) => {
    const q = request.query;
    const page = await svc.listTasks(db, {
      archived: q.archived === 'true', categoryId: q.categoryId, automationId: q.automationId, overdue: q.overdue === 'true', chainId: q.chainId,
      statusId: q.statusId, limit: q.limit, cursor: q.cursor,
    });
    const names = await describeRules(db, page.automations.map((a) => a.automationId));
    const automations = page.automations.map((a) => ({ ...a, label: names.get(a.automationId) ?? 'Правило' })).sort((a, b) => a.label.localeCompare(b.label, 'ru'));
    return { ...page, items: (await withActions(db, taskActor(request), page.items)).map(asTask), automations };
  });

  // Доска (1.15.1): все числа — на сервере одним условием, колонки — первой порцией с полным числом в заголовке.
  const BoardQuery = z.object({
    archived: z.enum(['true', 'false']).optional(),
    categoryId: z.string().uuid().optional(),
    automationId: z.string().uuid().optional(),
    overdue: z.enum(['true', 'false']).optional(),
    chainId: z.string().uuid().optional(),
    q: z.string().max(board.SEARCH_MAX).optional(),
    group: z.enum(['true', 'false']).optional(),
    // 1.16.0: быстрый вид, исполнители и источники (через запятую), срок, приоритет, период «Выполнено».
    view: z.enum(board.TASK_VIEWS).optional(),
    assignees: z.string().max(4000).regex(/^((none|[0-9a-f-]{36})(,(none|[0-9a-f-]{36}))*)?$/i, 'Исполнители: id через запятую или none').optional(),
    sources: z.string().max(4000).regex(/^([0-9a-f-]{36}(,[0-9a-f-]{36})*)?$/i, 'Источники: id через запятую').optional(),
    due: z.enum(board.DUE_FILTERS).optional(),
    priorityId: z.string().uuid().optional(),
    /** Колонка — только у списка (у доски колонки и так раздельные). */
    status: z.string().uuid().optional(),
    /** period — «Выполнено» за период из «Параметров портала» (tasks.board), all — все выполненные. */
    done: z.enum(['period', 'all']).optional(),
    // 1.18.0: раздел «Задач»; без него — все задачи, как в 1.16.0.
    scope: z.enum(TASK_SCOPES).optional(),
    module: z.enum(TASK_MODULES).optional(),
    registerId: z.string().uuid().optional(),
    nodeId: z.string().uuid().optional(),
  });
  type BoardQ = z.infer<typeof BoardQuery>;
  const list = (v?: string) => (v ? v.split(',').filter(Boolean) : undefined);
  /** Фильтр из запроса; период «Выполнено» — по умолчанию у доски, у списка — только по done=period. */
  const filterOf = async (q: BoardQ, me: string, defaultDone: 'period' | 'all' = 'period'): Promise<board.BoardFilter> => {
    const done = q.done ?? defaultDone;
    const { doneDays } = done === 'period' ? await getTaskBoardSettings(db) : { doneDays: 0 };
    return {
      archived: q.archived === 'true', categoryId: q.categoryId, automationId: q.automationId, overdue: q.overdue === 'true',
      chainId: q.chainId, q: q.q, group: q.group === 'true',
      view: q.view, me, assignees: list(q.assignees), categoryIds: list(q.sources), due: q.due, priorityId: q.priorityId, statusId: q.status,
      scope: q.scope, module: q.module, registerId: q.registerId, nodeId: q.nodeId,
      doneSince: doneDays > 0 ? addDaysIso(todayIso(), -doneDays) : undefined,
    };
  };
  const Views = z.object({ all: z.number().int(), mine: z.number().int(), unassigned: z.number().int(), overdue: z.number().int(), review: z.number().int(), operplan: z.number().int(), escalations: z.number().int() });
  const Modules = z.array(z.object({ module: z.enum(TASK_MODULES), count: z.number().int() }));
  const SystemChainCell = z.object({
    chain: z.object({ id: z.string(), title: z.string() }),
    count: z.number().int(), unassigned: z.number().int(), overdue: z.number().int(), nearestDue: z.string().nullable(), takeable: z.number().int(),
  });
  app.get('/me/today', {
    preHandler: view,
    schema: {
      tags, summary: '«Мой день»: мои открытые задачи по сроку (просрочено, сегодня, на этой неделе) и задачи на моей проверке. Только чтение',
      response: {
        200: z.object({
          today: IsoDate, weekEnd: IsoDate,
          mine: z.object({
            counts: z.object({ overdue: z.number().int(), today: z.number().int(), week: z.number().int(), later: z.number().int(), noDue: z.number().int(), total: z.number().int() }),
            overdue: z.array(Task), today: z.array(Task), week: z.array(Task),
          }),
          review: z.object({ total: z.number().int(), items: z.array(Task) }),
        }),
        ...errors,
      },
    },
  }, async (request) => {
    const d = await myDay(db, taskActor(request));
    return { ...d, mine: { ...d.mine, overdue: d.mine.overdue.map(asTask), today: d.mine.today.map(asTask), week: d.mine.week.map(asTask) }, review: { ...d.review, items: d.review.items.map(asTask) } };
  });

  app.get('/tasks/scopes', {
    preHandler: view,
    schema: {
      tags, summary: 'Мои открытые задачи по разделам: ручные и оперплан, «Из разделов», «Уязвимости», «Реестры» (1.18.0)',
      response: {
        200: z.object({
          mine: z.object({ work: z.number().int(), modules: z.number().int(), vulns: z.number().int(), registers: z.number().int() }),
          /** Категория «Оперплан»; null — ключ не проставлен, вид скрыт. */
          operPlanCategoryId: z.string().nullable(),
        }),
        ...errors,
      },
    },
  }, async (request) => myScopes(db, actorOf(request).id));

  const GroupCounts = { records: z.number().int(), tasks: z.number().int(), unassigned: z.number().int(), overdue: z.number().int(), nearestDue: z.string().nullable() };
  app.get('/tasks/vuln-groups', {
    preHandler: view,
    schema: {
      tags, summary: 'Активные автозадачи «Уязвимостей» по группам и подгруппам «узел × правило»; records — активные записи (1.18.0)',
      response: {
        200: z.object({
          groups: z.array(z.object({
            groupId: z.string().nullable(), name: z.string(), ...GroupCounts,
            items: z.array(z.object({ nodeId: z.string().nullable(), node: z.string(), automationId: z.string(), rule: z.string(), escalation: z.boolean(), ...GroupCounts })),
          })),
          records: z.number().int(), tasks: z.number().int(),
        }),
        ...errors,
      },
    },
  }, async () => vulnTaskGroups(db));

  app.get('/tasks/board', {
    preHandler: view,
    schema: {
      tags, summary: 'Доска: колонки с полным числом и первой порцией карточек, карточки системных цепочек, чипы и загрузка — по одному фильтру',
      querystring: BoardQuery.extend({ perColumn: z.coerce.number().int().min(1).max(board.COLUMN_PAGE_MAX).default(board.COLUMN_PAGE) }),
      response: {
        200: z.object({
          total: z.number().int(), archivedTotal: z.number().int(),
          /** Числа быстрых видов при тех же остальных фильтрах (1.16.0). */
          views: Views,
          /** Чипы «Из разделов» — только при scope=modules (1.18.0). */
          modules: Modules,
          /** Период «Выполнено» в днях (tasks.board); 0 — все. */
          doneDays: z.number().int(),
          categories: z.array(z.object({ categoryId: z.string(), count: z.number().int() })),
          automations: z.array(z.object({ automationId: z.string(), label: z.string(), count: z.number().int() })),
          columns: z.array(z.object({
            statusId: z.string(), total: z.number().int(), items: z.array(Task), nextCursor: z.string().nullable(),
            systemChains: z.array(SystemChainCell),
            chainCounts: z.array(z.object({ chainId: z.string(), count: z.number().int() })),
          })),
          workload: z.array(z.object({ userId: z.string().nullable(), fullName: z.string(), count: z.number().int() })),
        }),
        ...errors,
      },
    },
  }, async (request) => {
    const q = request.query;
    const statuses = await db.catalogItem.findMany({
      where: { catalogCode: 'task_statuses', archivedAt: null, deletedAt: null }, select: { id: true }, orderBy: [{ sortOrder: 'asc' }, { value: 'asc' }],
    });
    const actor = taskActor(request);
    const f = await filterOf(q, actor.id);
    const v = await board.boardView(db, actor.id, f, statuses.map((s) => s.id), q.perColumn);
    const names = await describeRules(db, v.automations.map((a) => a.automationId));
    const automations = v.automations.map((a) => ({ ...a, label: names.get(a.automationId) ?? 'Правило' })).sort((a, b) => a.label.localeCompare(b.label, 'ru'));
    const columns = await Promise.all(v.columns.map(async (c) => ({ ...c, items: (await withActions(db, actor, c.items)).map(asTask) })));
    const doneDays = f.doneSince ? (await getTaskBoardSettings(db)).doneDays : 0;
    return { ...v, doneDays, automations, columns };
  });

  app.get('/tasks/board/column', {
    preHandler: view,
    schema: {
      tags, summary: 'Следующая порция карточек колонки доски с теми же фильтрами',
      querystring: BoardQuery.extend({
        statusId: z.string().uuid(),
        cursor: z.string().max(20).optional(),
        limit: z.coerce.number().int().min(1).max(board.COLUMN_PAGE_MAX).default(board.COLUMN_PAGE),
      }),
      response: { 200: z.object({ items: z.array(Task), nextCursor: z.string().nullable() }), ...errors },
    },
  }, async (request) => {
    const q = request.query;
    const page = await board.boardColumnPage(db, await filterOf(q, actorOf(request).id), q.statusId, q.cursor, q.limit);
    return { ...page, items: (await withActions(db, taskActor(request), page.items)).map(asTask) };
  });

  app.get('/tasks/list', {
    preHandler: view,
    schema: {
      tags, summary: 'Список задач (1.16.0): порция по курсору с сортировкой, полное число, числа быстрых видов; при группировке — строки системных цепочек с полосой сроков. Фильтры — как у доски',
      querystring: BoardQuery.extend({
        sort: z.enum(board.LIST_SORTS).default('due'),
        dir: z.enum(['asc', 'desc']).default('asc'),
        cursor: z.string().max(20).optional(),
        limit: z.coerce.number().int().min(1).max(board.LIST_PAGE_MAX).default(board.LIST_PAGE),
      }),
      response: {
        200: z.object({
          total: z.number().int(), rowsTotal: z.number().int(), views: Views, modules: Modules, archivedTotal: z.number().int(),
          categories: z.array(z.object({ categoryId: z.string(), count: z.number().int() })),
          automations: z.array(z.object({ automationId: z.string(), label: z.string(), count: z.number().int() })),
          items: z.array(Task), nextCursor: z.string().nullable(),
          systemChains: z.array(z.object({
            chain: z.object({ id: z.string(), title: z.string() }),
            count: z.number().int(), open: z.number().int(), overdue: z.number().int(), soon: z.number().int(), later: z.number().int(), unassigned: z.number().int(),
          })),
        }),
        ...errors,
      },
    },
  }, async (request) => {
    const q = request.query;
    const actor = taskActor(request);
    const r = await board.taskList(db, await filterOf(q, actor.id, 'all'), { sort: q.sort, dir: q.dir, cursor: q.cursor, limit: q.limit });
    const names = await describeRules(db, r.automations.map((a) => a.automationId));
    const automations = r.automations.map((a) => ({ ...a, label: names.get(a.automationId) ?? 'Правило' })).sort((a, b) => a.label.localeCompare(b.label, 'ru'));
    return { ...r, automations, items: (await withActions(db, actor, r.items)).map(asTask) };
  });

  // Массовые действия (1.16.0): каждая задача — как одиночное действие (права, переходы, журнал, уведомления).
  app.post('/tasks/bulk/:action', {
    preHandler: view,
    schema: {
      tags,
      summary: `Массовое действие, до ${BULK_ACTION_MAX} задач: take — взять себе, assign — назначить (tasks.assign), status — статус (tasks.status.override), due — срок, priority — приоритет, archive / restore. Что нельзя — в results с причиной, остальное применяется`,
      params: z.object({ action: z.enum(BULK_ACTIONS) }),
      body: z.object({
        items: z.array(Version.extend({ id: z.string().uuid() })).min(1).max(BULK_ACTION_MAX),
        assigneeId: z.string().uuid().nullable().optional(),
        statusId: z.string().uuid().optional(),
        dueDate: IsoDate.nullable().optional(),
        priorityId: z.string().uuid().optional(),
        comment: z.string().max(svc.COMMENT_MAX).optional(),
      }),
      response: {
        200: z.object({
          done: z.number().int(), failed: z.number().int(),
          results: z.array(z.object({
            id: z.string(), ok: z.boolean(), number: z.number().int().optional(),
            before: z.object({ assigneeId: z.string().nullable(), dueDate: z.string().nullable(), priorityId: z.string(), statusId: z.string() }).optional(),
            task: Task.optional(),
            error: z.object({ code: z.string(), message: z.string() }).optional(),
          })),
        }),
        ...errors,
      },
    },
  }, async (request) => {
    const actor = taskActor(request);
    const r = await runBulk(db, actor, request.params.action, request.body);
    const withButtons = await withActions(db, actor, r.results.flatMap((x) => (x.task ? [x.task] : [])));
    const byId = new Map(withButtons.map((t) => [t.id, t]));
    return { ...r, results: r.results.map((x) => ({ ...x, task: x.task ? asTask(byId.get(x.id) ?? x.task) : undefined })) };
  });

  app.get('/tasks/summary', {
    preHandler: view,
    schema: { tags, summary: 'Просроченные задачи: всего и мои (счётчик в меню)', response: { 200: z.object({ overdue: z.number().int(), overdueMine: z.number().int() }), ...errors } },
  }, async (request) => svc.taskSummary(db, actorOf(request).id));

  // Отчёт в Excel (релиз 1.2.0, ADR-0022) — по праву «Задачи: отчёт».
  app.get('/tasks/report', {
    preHandler: requirePerm('tasks.report'),
    schema: {
      tags, summary: `Отчёт по задачам в Excel (до ${REPORT_LIMIT} задач; больше — 409 «Сузьте период»)`,
      querystring: z.object({
        period: z.enum(REPORT_PERIODS).default('created'),
        from: IsoDate.optional(),
        to: IsoDate.optional(),
        assigneeId: z.string().uuid().optional(),
        creatorId: z.string().uuid().optional(),
        categoryId: z.string().uuid().optional(),
        statusId: z.string().uuid().optional(),
        overdue: z.enum(['true', 'false']).optional(),
        archived: z.enum(['true', 'false']).optional(),
      }),
    },
  }, async (request, reply) => {
    const q = request.query;
    const { fileName, buffer } = await exportTaskReport(db, actorOf(request), { ...q, overdue: q.overdue === 'true', archived: q.archived === 'true' });
    return reply
      .header('Content-Type', XLSX_TYPE)
      .header('Content-Disposition', `attachment; filename="tasks-report.xlsx"; filename*=UTF-8''${encodeURIComponent(fileName)}`)
      .header('Cache-Control', 'no-store')
      .send(buffer);
  });

  // Выгрузка списка (1.16.0, п. 6.4): тот же Excel, что у отчёта, по фильтрам списка (boardWhere) — по тому же праву.
  app.get('/tasks/list.xlsx', {
    preHandler: requirePerm('tasks.report'),
    schema: { tags, summary: `Список задач в Excel с фильтрами списка (до ${REPORT_LIMIT} задач; больше — 409)`, querystring: BoardQuery },
  }, async (request, reply) => {
    const q = request.query;
    const actor = actorOf(request);
    const f = { ...(await filterOf(q, actor.id, 'all')), group: false };
    const where = board.boardWhere(f, todayIso(), await board.boardContext(db));
    const ids = (await db.task.findMany({ where, select: { id: true }, take: REPORT_LIMIT + 1 })).map((t) => t.id);
    if (ids.length > REPORT_LIMIT) throw conflict('TOO_MANY_ROWS', `По фильтру больше ${REPORT_LIMIT.toLocaleString('ru-RU')} задач. Сузьте фильтр`);
    const describe = Object.entries(q).filter(([, v]) => v !== undefined && v !== '').map(([k, v]) => `${k}=${String(v)}`).join(', ');
    const { fileName, buffer } = await exportTaskReport(db, actor, { archived: f.archived, ids, listFilter: describe || 'все задачи' });
    return reply
      .header('Content-Type', XLSX_TYPE)
      .header('Content-Disposition', `attachment; filename="tasks-list.xlsx"; filename*=UTF-8''${encodeURIComponent(fileName)}`)
      .header('Cache-Control', 'no-store')
      .send(buffer);
  });

  // Отчёт по выполненным задачам (1.6.4) — по тому же праву «Задачи: отчёт».
  const Named = z.object({ id: z.string(), fullName: z.string() });
  app.get('/tasks/stats', {
    preHandler: requirePerm('tasks.report'),
    schema: {
      tags, summary: `Выполненные задачи за период: цифры, по неделям, сотрудникам и категориям, список (до ${STATS_LIMIT}; больше — 409)`,
      querystring: z.object({
        from: IsoDate, to: IsoDate,
        assigneeId: z.string().uuid().optional(),
        categoryId: z.string().uuid().optional(),
        late: z.enum(['true', 'false']).optional(),
        archived: z.enum(['true', 'false']).optional(),
      }).refine((q) => q.from <= q.to, { message: 'Начало периода позже конца', path: ['from'] }),
      response: {
        200: z.object({
          summary: z.object({ done: z.number().int(), onTime: z.number().int(), late: z.number().int(), avgLateDays: z.number().nullable(), avgLeadDays: z.number().nullable() }),
          weeks: z.array(z.object({ week: z.string(), onTime: z.number().int(), late: z.number().int() })),
          byAssignee: z.array(z.object({ id: z.string().nullable(), fullName: z.string(), done: z.number().int(), onTime: z.number().int(), late: z.number().int(), avgLeadDays: z.number().nullable() })),
          byCategory: z.array(z.object({ id: z.string(), value: z.string(), color: z.string().nullable(), done: z.number().int() })),
          items: z.array(z.object({
            id: z.string(), number: z.number().int(), title: z.string(),
            category: z.object({ id: z.string(), value: z.string(), color: z.string().nullable() }),
            assignee: Named.nullable(), createdAt: z.string(), startedAt: z.string().nullable(), completedAt: z.string(), dueDate: z.string().nullable(),
            lateDays: z.number().int().nullable(), leadDays: z.number().int(),
            closedBy: z.object({ how: z.enum(['accepted', 'self', 'system', 'override']), fullName: z.string().nullable() }),
          })),
        }),
        ...errors,
      },
    },
  }, async (request) => {
    const q = request.query;
    return taskStats(db, { from: q.from, to: q.to, assigneeId: q.assigneeId, categoryId: q.categoryId, late: q.late === 'true', archived: q.archived === 'true' });
  });

  app.post('/tasks/mail-draft', {
    preHandler: view,
    schema: {
      tags, summary: '«Почта → задача»: разобрать текст письма в черновик. Ничего не сохраняет',
      body: z.object({ raw: z.string().max(svc.RAW_MAX) }),
      response: {
        200: z.object({
          from: z.string(), subject: z.string(), sent: z.string(), body: z.string(), title: z.string(),
          dueDate: z.string(), dueReason: z.string(), urgent: z.boolean(), priorityId: z.string(), categoryId: z.string(),
          rule: z.object({ id: z.string(), label: z.string(), hits: z.array(z.string()) }).nullable(),
          assignee: Person.nullable(), assigneeReason: z.string(),
        }),
        ...errors,
      },
    },
  }, async (request) => svc.mailDraft(db, request.body.raw));

  app.post('/tasks', {
    preHandler: view,
    schema: {
      tags, summary: 'Поставить задачу. Без categoryId — категория «Без категории», без priorityId — «Обычный». С mail.raw — задача из письма (категория «Почта», письмо сохраняется)',
      body: z.object({
        title: z.string().max(svc.TITLE_MAX),
        description: z.string().max(svc.DESCRIPTION_MAX).optional(),
        categoryId: z.string().uuid().optional(),
        priorityId: z.string().uuid().optional(),
        assigneeId: z.string().uuid().nullable().optional(),
        dueDate: IsoDate.nullable().optional(),
        mail: z.object({ raw: z.string().max(svc.RAW_MAX) }).optional(),
        /** Загруженные файлы (POST /files) — прикладываются к новой задаче (1.17.0). */
        fileIds: FileIds.optional(),
        /** Цепочка из подсказки (1.7.0): существующая (reopen — «Вернуть в работу и добавить») или новая с задачами без цепочки. */
        chain: z.union([
          z.object({ id: z.string().uuid(), reopen: z.boolean().optional() }),
          z.object({ newTitle: z.string().max(300).optional(), withTasks: z.array(z.object({ id: z.string().uuid(), version: z.number().int().positive() })).max(200).optional() }),
        ]).optional(),
      }),
      response: { 201: Task, ...errors },
    },
  }, async (request, reply) => {
    const actor = taskActor(request);
    const [t] = await withActions(db, actor, [await svc.createTask(db, actor, request.body)]);
    return reply.status(201).send(asTask(t));
  });

  app.get('/tasks/:id', {
    preHandler: view,
    schema: { tags, summary: 'Карточка задачи', params: IdParams, response: { 200: TaskDetail, ...errors } },
  }, async (request) => {
    const [t] = await withActions(db, taskActor(request), [await svc.getTask(db, request.params.id)]);
    return t as z.infer<typeof TaskDetail>;
  });

  app.patch('/tasks/:id', {
    preHandler: view,
    schema: {
      tags,
      summary: 'Изменить задачу. statusId (перетаскивание) — только с правом tasks.status.override, иначе 403; другого исполнителя — tasks.assign. Нужна version; 409 — задачу успели изменить',
      params: IdParams,
      body: Version.extend({
        title: z.string().max(svc.TITLE_MAX).optional(),
        description: z.string().max(svc.DESCRIPTION_MAX).optional(),
        statusId: z.string().uuid().optional(),
        priorityId: z.string().uuid().optional(),
        categoryId: z.string().uuid().optional(),
        assigneeId: z.string().uuid().nullable().optional(),
        dueDate: IsoDate.nullable().optional(),
        /** Комментарий к смене statusId: обязателен, если этого требует признак колонки. */
        comment: z.string().max(svc.COMMENT_MAX).optional(),
      }),
      response: { 200: Task, ...errors },
    },
  }, async (request) => {
    const actor = taskActor(request);
    const [t] = await withActions(db, actor, [await svc.updateTask(db, actor, request.params.id, request.body)]);
    return asTask(t);
  });

  // Кнопки процесса (релиз 1.2.0, ADR-0022): кто может — проверяет сервис по исполнителю, автору, иерархии и правам.
  app.post('/tasks/:id/actions/:action', {
    preHandler: view,
    schema: {
      tags,
      summary: 'Шаг процесса: take — взять себе, start — в работу, submit — на проверку (проверяющий фиксируется; нет руководителя — 409 NO_REVIEWER), complete — завершить без проверки (только исполнитель без руководителя), accept — принять, return — вернуть в работу (только проверяющий)',
      params: IdParams.extend({ action: z.enum(PROCESS_ACTIONS) }),
      body: Version.extend({ comment: z.string().max(svc.COMMENT_MAX).optional() }),
      response: { 200: Task, ...errors },
    },
  }, async (request) => {
    const actor = taskActor(request);
    const [t] = await withActions(db, actor, [await runAction(db, actor, request.params.id, request.params.action, request.body)]);
    return asTask(t);
  });

  // «Взять себе все» на карточке системной цепочки (1.14.0): тот же шаг take для каждой задачи, одной транзакцией.
  app.post('/tasks/take-many', {
    preHandler: view,
    schema: {
      tags,
      summary: 'Взять себе несколько задач из Backlog: для каждой — те же проверки и журнал, что у «Взять себе»; отказ по любой — не берётся ни одна',
      body: z.object({
        tasks: z.array(z.object({ id: z.string().uuid(), version: z.number().int().positive() })).min(1).max(TAKE_MANY_MAX),
        comment: z.string().max(svc.COMMENT_MAX).optional(),
      }),
      response: { 200: z.object({ taken: z.number().int() }), ...errors },
    },
  }, async (request) => takeMany(db, taskActor(request), request.body.tasks, request.body.comment));

  // «Заменить проверяющего» (релиз 1.4.0, ADR-0028): задача «На проверке», новый — активный сотрудник ИБ, не исполнитель.
  app.post('/tasks/:id/reviewer', {
    preHandler: requirePerm('tasks.status.override'),
    schema: {
      tags,
      summary: 'Заменить проверяющего задачи «На проверке» (право tasks.status.override); запись в журнале, уведомление новому проверяющему',
      params: IdParams,
      body: Version.extend({ reviewerId: z.string().uuid(), comment: z.string().max(svc.COMMENT_MAX).optional() }),
      response: { 200: Task, ...errors },
    },
  }, async (request) => {
    const actor = taskActor(request);
    const [t] = await withActions(db, actor, [await replaceReviewer(db, actor, request.params.id, request.body)]);
    return asTask(t);
  });

  for (const [path, archived, summary] of [['archive', true, 'В архив'], ['restore', false, 'Вернуть на доску']] as const) {
    app.post(`/tasks/:id/${path}`, {
      preHandler: view,
      schema: { tags, summary, params: IdParams, body: Version, response: { 200: Task, ...errors } },
    }, async (request) => {
      const actor = taskActor(request);
      const [t] = await withActions(db, actor, [await svc.setTaskArchived(db, actor, request.params.id, request.body.version, archived)]);
      return asTask(t);
    });
  }

  app.post('/tasks/:id/delete', {
    preHandler: requirePerm('tasks.delete'),
    schema: { tags, summary: 'Удалить задачу (мягко, по праву «Задачи: удаление»)', params: IdParams, body: Version, response: { 204: z.null(), ...errors } },
  }, async (request, reply) => {
    await svc.deleteTask(db, actorOf(request), request.params.id, request.body.version);
    return reply.status(204).send(null);
  });

  // Массовые действия на доске (релиз 1.1.0, ADR-0016): архив — ib.work, удаление — tasks.delete.
  const Ids = z.array(z.string().uuid()).min(1).max(bulk.TASK_BULK_MAX_IDS);
  const Expected = z.object({ total: z.number().int(), affected: z.number().int() });
  const BulkPreview = z.object({
    total: z.number().int(), affected: z.number().int(), alreadyInState: z.number().int(), untouched: z.number().int(),
    linkedToLetters: z.number().int(),
    byStatus: z.array(z.object({ statusId: z.string(), label: z.string(), count: z.number().int() })),
  });
  const BulkResult = z.object({ archived: z.number().int(), deleted: z.number().int(), skipped: z.number().int() });
  for (const [action, perm, what] of [['archive', view, 'В архив'], ['delete', requirePerm('tasks.delete'), 'Удалить (мягко)']] as const) {
    app.post(`/tasks/bulk-${action}/preview`, {
      preHandler: perm,
      schema: { tags, summary: `${what} выбранные задачи: предпросмотр`, body: z.object({ ids: Ids }), response: { 200: BulkPreview, ...errors } },
    }, async (request) => bulk.previewTaskBulk(db, action, { ids: request.body.ids }));
    app.post(`/tasks/bulk-${action}/apply`, {
      preHandler: perm,
      schema: { tags, summary: `${what} выбранные задачи: применить`, body: z.object({ ids: Ids, expected: Expected }), response: { 200: BulkResult, ...errors } },
    }, async (request) => bulk.applyTaskBulk(db, actorOf(request), action, { ids: request.body.ids }, request.body.expected,
      { label: action === 'archive' ? 'массовая отправка в архив на доске' : 'массовое удаление на доске', entity: 'task', entityId: 'board' }));
  }

  app.get('/tasks/:id/comments', {
    preHandler: view,
    schema: { tags, summary: 'Комментарии', params: IdParams, response: { 200: z.object({ items: z.array(Comment) }), ...errors } },
  }, async (request) => ({ items: await svc.listComments(db, request.params.id) }));

  app.post('/tasks/:id/comments', {
    preHandler: view,
    schema: { tags, summary: 'Добавить комментарий: текст, файлы или то и другое', params: IdParams, body: z.object({ body: z.string().max(svc.COMMENT_MAX), fileIds: FileIds.optional() }), response: { 201: Comment, ...errors } },
  }, async (request, reply) => reply.status(201).send(await svc.addComment(db, actorOf(request), request.params.id, request.body.body, request.body.fileIds)));

  // Файлы задачи (1.17.0, ADR-0057): загрузка — POST /files, содержимое — GET /files/:id/content с проверкой прав.
  app.get('/tasks/:id/files', {
    preHandler: view,
    schema: { tags, summary: 'Файлы задачи и её комментариев', params: IdParams, response: { 200: TaskFiles, ...errors } },
  }, async (request) => ({ items: await taskFiles.listTaskFiles(db, taskActor(request), request.params.id) }));

  app.post('/tasks/:id/files', {
    preHandler: view,
    schema: {
      tags, summary: 'Приложить загруженные файлы: до 10 за раз, до 50 у задачи; задача в архиве — 409 TASK_ARCHIVED', params: IdParams,
      body: z.object({ fileIds: FileIds.min(1) }), response: { 201: TaskFiles, ...errors },
    },
  }, async (request, reply) => reply.status(201).send({ items: await taskFiles.addTaskFiles(db, taskActor(request), request.params.id, request.body.fileIds) }));

  app.post('/tasks/:id/files/:linkId/remove', {
    preHandler: view,
    schema: {
      tags, summary: 'Убрать файл (мягко): приложивший, исполнитель, автор задачи или tasks.assign; уже убран — 409 FILE_REMOVED',
      params: IdParams.extend({ linkId: z.string().uuid() }), response: { 200: TaskFiles, ...errors },
    },
  }, async (request) => ({ items: await taskFiles.removeTaskFile(db, taskActor(request), request.params.id, request.params.linkId) }));

  // История — по праву «История в карточках» (релиз 1.2.0, ADR-0021); комментарии видят все, кто видит задачу.
  app.get('/tasks/:id/history', {
    preHandler: requirePerm('history.view'),
    schema: {
      tags, summary: 'История изменений из журнала аудита', params: IdParams,
      response: {
        200: z.object({
          items: z.array(z.object({
            id: z.string(), at: z.string(), actor: z.object({ fullName: z.string(), login: z.string() }).nullable(), action: z.string(), summary: z.string(),
            changes: z.array(z.object({ label: z.string(), from: z.string(), to: z.string() })),
          })),
        }),
        ...errors,
      },
    },
  }, async (request) => ({ items: await svc.taskHistory(db, request.params.id) }));
};
