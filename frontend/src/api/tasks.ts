// Запросы раздела «Задачи». Типы — из сгенерированной схемы OpenAPI.
import { fileNameFrom } from './audit';
import { ApiError, request, type JsonOf } from './client';
import type { paths } from './generated/schema';

type Res<P extends keyof paths, M extends keyof paths[P], S extends number = 200> = paths[P][M] extends { responses: infer R }
  ? S extends keyof R ? JsonOf<R[S]> : never
  : never;
type Body<P extends keyof paths, M extends keyof paths[P]> = paths[P][M] extends { requestBody?: infer B } ? JsonOf<NonNullable<B>> : never;

export type TaskPage = Res<'/api/v1/tasks', 'get'>;
/** Доска (1.15.1): колонки с полным числом и первой порцией, карточки системных цепочек — всё считает сервер. */
export type TaskBoard = Res<'/api/v1/tasks/board', 'get'>;
export type BoardColumn = TaskBoard['columns'][number];
export type SystemChainCell = BoardColumn['systemChains'][number];
export type BoardColumnPage = Res<'/api/v1/tasks/board/column', 'get'>;
export interface BoardFilter {
  archived: boolean; categoryId?: string; automationId?: string; overdue?: boolean; chainId?: string; q?: string; group: boolean;
  /** 1.16.0: быстрый вид, источники и исполнители (несколько), срок, приоритет, колонка (список), период «Выполнено». */
  view?: 'mine' | 'unassigned' | 'overdue' | 'review' | 'operplan' | 'escalations';
  /** 1.18.0: раздел задач, чип «Из разделов», реестр, узел «Уязвимостей». */
  scope?: 'all' | 'work' | 'modules' | 'vulns' | 'registers';
  module?: string;
  registerId?: string;
  nodeId?: string;
  sources?: string[];
  assignees?: string[];
  due?: 'overdue' | 'today' | 'week' | 'none';
  priorityId?: string;
  status?: string;
  done?: 'period' | 'all';
}
const boardQs = (f: BoardFilter) => {
  const p = new URLSearchParams({ archived: String(f.archived), group: String(f.group) });
  if (f.categoryId) p.set('categoryId', f.categoryId);
  if (f.automationId) p.set('automationId', f.automationId);
  if (f.overdue) p.set('overdue', 'true');
  if (f.chainId) p.set('chainId', f.chainId);
  if (f.q?.trim()) p.set('q', f.q.trim());
  if (f.view) p.set('view', f.view);
  if (f.scope) p.set('scope', f.scope);
  if (f.module) p.set('module', f.module);
  if (f.registerId) p.set('registerId', f.registerId);
  if (f.nodeId) p.set('nodeId', f.nodeId);
  if (f.sources?.length) p.set('sources', f.sources.join(','));
  if (f.assignees?.length) p.set('assignees', f.assignees.join(','));
  if (f.due) p.set('due', f.due);
  if (f.priorityId) p.set('priorityId', f.priorityId);
  if (f.status) p.set('status', f.status);
  if (f.done) p.set('done', f.done);
  return p;
};
/** Автозадачи «Уязвимостей» по группам и подгруппам (1.18.0). */
export type VulnTaskGroups = Res<'/api/v1/tasks/vuln-groups', 'get'>;
export type AutoSource = 'register' | 'vuln_group';
/** Список задач (1.16.0). */
export type TaskListPage = Res<'/api/v1/tasks/list', 'get'>;
export type TaskViews = TaskListPage['views'];
export type ListChainRow = TaskListPage['systemChains'][number];
export type BulkAction = 'take' | 'assign' | 'status' | 'due' | 'priority' | 'archive' | 'restore';
export type BulkBody = Omit<Body<'/api/v1/tasks/bulk/{action}', 'post'>, 'items'>;
export type BulkResult = Res<'/api/v1/tasks/bulk/{action}', 'post'>;
export const BULK_MAX = 500;
export type Task = TaskPage['items'][number];
export type TaskDetail = Res<'/api/v1/tasks/{id}', 'get'>;
export type TaskComment = Res<'/api/v1/tasks/{id}/comments', 'get'>['items'][number];
export type TaskHistoryEntry = Res<'/api/v1/tasks/{id}/history', 'get'>['items'][number];
export type MailDraft = Res<'/api/v1/tasks/mail-draft', 'post'>;
export type NewTask = Body<'/api/v1/tasks', 'post'>;
export type TaskPatch = Body<'/api/v1/tasks/{id}', 'patch'>;
export type TaskSummary = Res<'/api/v1/tasks/summary', 'get'>;
/** «Мой день» (1.16.0). */
export type MyDay = Res<'/api/v1/me/today', 'get'>;
export type TaskBulkPreview = Res<'/api/v1/tasks/bulk-delete/preview', 'post'>;
export type TaskBulkResult = Res<'/api/v1/tasks/bulk-delete/apply', 'post'>;
/** Фильтр отчёта: период — по дате создания (по умолчанию), сроку или выполнению; даты YYYY-MM-DD включительно. */
export type TaskReportFilter = NonNullable<paths['/api/v1/tasks/report']['get']['parameters']['query']>;
export type TaskStats = Res<'/api/v1/tasks/stats', 'get'>;
export type TaskStatsFilter = NonNullable<paths['/api/v1/tasks/stats']['get']['parameters']['query']>;
/** Цепочки задач (1.7.0, ADR-0035). */
export type ChainPage = Res<'/api/v1/task-chains', 'get'>;
export type Chain = ChainPage['items'][number];
export type ChainDetail = Res<'/api/v1/task-chains/{id}', 'get'>;
export type ChainSuggestResult = Res<'/api/v1/task-chains/suggest', 'get'>;
export type ChainSuggestion = ChainSuggestResult['items'][number];
export type NewChain = Body<'/api/v1/task-chains', 'post'>;
export type ChainPatch = Body<'/api/v1/task-chains/{id}', 'patch'>;
export type TaskRef = { id: string; version: number };
export type ChainBySource = Res<'/api/v1/task-chains/by-source', 'get'>;
export type DiscoverPreview = Res<'/api/v1/task-chains/discover/preview', 'post'>;
export type DiscoverGroup = DiscoverPreview['groups'][number];
export type DiscoverApply = Body<'/api/v1/task-chains/discover/apply', 'post'>;
/** «Системные цепочки реестров» среди старых задач (1.14.0). */
export type SystemDiscoverPreview = Res<'/api/v1/task-chains/discover-system/preview', 'post'>;
/** Файлы задачи и очистка автозадач (1.17.0, ADR-0057). */
export type TaskFile = Res<'/api/v1/tasks/{id}/files', 'get'>['items'][number];
export type CleanupPreview = Res<'/api/v1/task-chains/cleanup/preview', 'post'>;

export const tasksApi = {
  files: (id: string) => request<{ items: TaskFile[] }>('GET', `/api/v1/tasks/${id}/files`),
  addFiles: (id: string, fileIds: string[]) => request<{ items: TaskFile[] }>('POST', `/api/v1/tasks/${id}/files`, { fileIds }),
  removeFile: (id: string, linkId: string) => request<{ items: TaskFile[] }>('POST', `/api/v1/tasks/${id}/files/${linkId}/remove`),
  list: (q: { archived: boolean; categoryId?: string; automationId?: string; overdue?: boolean; chainId?: string; statusId?: string }) =>
    request<TaskPage>('GET', `/api/v1/tasks?archived=${q.archived}${q.categoryId ? `&categoryId=${q.categoryId}` : ''}${q.automationId ? `&automationId=${q.automationId}` : ''}${q.overdue ? '&overdue=true' : ''}${q.chainId ? `&chainId=${q.chainId}` : ''}${q.statusId ? `&statusId=${q.statusId}` : ''}`),
  /** Мои открытые задачи по разделам (1.18.0). */
  scopes: () => request<Res<'/api/v1/tasks/scopes', 'get'>>('GET', '/api/v1/tasks/scopes'),
  vulnGroups: () => request<VulnTaskGroups>('GET', '/api/v1/tasks/vuln-groups'),
  myDay: () => request<MyDay>('GET', '/api/v1/me/today'),
  board: (f: BoardFilter) => request<TaskBoard>('GET', `/api/v1/tasks/board?${boardQs(f).toString()}`),
  taskList: (f: BoardFilter, sort: string, dir: 'asc' | 'desc', cursor?: string, limit = 50) => {
    const p = boardQs(f);
    p.set('sort', sort);
    p.set('dir', dir);
    p.set('limit', String(limit));
    if (cursor) p.set('cursor', cursor);
    return request<TaskListPage>('GET', `/api/v1/tasks/list?${p.toString()}`);
  },
  bulk: (action: BulkAction, items: TaskRef[], body: BulkBody = {}) => request<BulkResult>('POST', `/api/v1/tasks/bulk/${action}`, { items, ...body }),
  boardColumn: (f: BoardFilter, statusId: string, cursor: string) => {
    const p = boardQs(f);
    p.set('statusId', statusId);
    p.set('cursor', cursor);
    return request<BoardColumnPage>('GET', `/api/v1/tasks/board/column?${p.toString()}`);
  },
  // Выбранные на доске (релиз 1.1.0): архив — ib.work, удаление — tasks.delete.
  bulkPreview: (action: 'archive' | 'delete', ids: string[]) => request<TaskBulkPreview>('POST', `/api/v1/tasks/bulk-${action}/preview`, { ids }),
  bulkApply: (action: 'archive' | 'delete', ids: string[], expected: { total: number; affected: number }) =>
    request<TaskBulkResult>('POST', `/api/v1/tasks/bulk-${action}/apply`, { ids, expected }),
  summary: () => request<TaskSummary>('GET', '/api/v1/tasks/summary'),
  get: (id: string) => request<TaskDetail>('GET', `/api/v1/tasks/${id}`),
  create: (body: NewTask) => request<Task>('POST', '/api/v1/tasks', body),
  update: (id: string, body: TaskPatch) => request<Task>('PATCH', `/api/v1/tasks/${id}`, body),
  // Кнопки процесса (релиз 1.2.0, ADR-0022): кто может — решает backend.
  action: (id: string, action: Task['actions'][number], version: number, comment?: string) =>
    request<Task>('POST', `/api/v1/tasks/${id}/actions/${action}`, { version, ...(comment ? { comment } : {}) }),
  // «Заменить проверяющего» (релиз 1.4.0): задача «На проверке», право «Задачи: свободная смена статуса».
  replaceReviewer: (id: string, version: number, reviewerId: string, comment?: string) =>
    request<Task>('POST', `/api/v1/tasks/${id}/reviewer`, { version, reviewerId, ...(comment ? { comment } : {}) }),
  /** «Взять себе все» на карточке системной цепочки (1.14.0): отказ по любой — не берётся ни одна. */
  takeMany: (tasks: TaskRef[], comment?: string) => request<{ taken: number }>('POST', '/api/v1/tasks/take-many', { tasks, ...(comment ? { comment } : {}) }),
  archive: (id: string, version: number) => request<Task>('POST', `/api/v1/tasks/${id}/archive`, { version }),
  restore: (id: string, version: number) => request<Task>('POST', `/api/v1/tasks/${id}/restore`, { version }),
  remove: (id: string, version: number) => request<undefined>('POST', `/api/v1/tasks/${id}/delete`, { version }),
  comments: (id: string) => request<Res<'/api/v1/tasks/{id}/comments', 'get'>>('GET', `/api/v1/tasks/${id}/comments`),
  addComment: (id: string, body: string, fileIds: string[] = []) =>
    request<TaskComment>('POST', `/api/v1/tasks/${id}/comments`, { body, ...(fileIds.length ? { fileIds } : {}) }),
  history: (id: string) => request<Res<'/api/v1/tasks/{id}/history', 'get'>>('GET', `/api/v1/tasks/${id}/history`),
  /** Отчёт по выполненным задачам (1.6.4) — по праву tasks.report. */
  stats: (f: TaskStatsFilter) => {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(f)) if (v) p.set(k, String(v));
    return request<TaskStats>('GET', `/api/v1/tasks/stats?${p.toString()}`);
  },
  mailDraft: (raw: string) => request<MailDraft>('POST', '/api/v1/tasks/mail-draft', { raw }),
  /** Список с текущими фильтрами в Excel (1.16.0) — тот же файл, что у отчёта, право tasks.report. */
  async listXlsx(f: BoardFilter): Promise<{ blob: Blob; fileName: string }> {
    const p = boardQs({ ...f, group: false });
    if (!f.done) p.set('done', 'all');
    const res = await fetch(`/api/v1/tasks/list.xlsx?${p.toString()}`, { credentials: 'same-origin' });
    if (!res.ok) {
      const data = (await res.json().catch(() => null)) as { error?: { code?: string; message?: string } } | null;
      throw new ApiError(res.status, data?.error?.code ?? 'UNKNOWN', data?.error?.message ?? 'Не удалось выгрузить список');
    }
    return { blob: await res.blob(), fileName: fileNameFrom(res.headers.get('Content-Disposition'), 'список задач.xlsx') };
  },
  // Отчёт в Excel (релиз 1.2.0) — по праву tasks.report; больше 100 000 задач — 409 «Сузьте период».
  async report(f: TaskReportFilter): Promise<{ blob: Blob; fileName: string }> {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(f)) if (v) p.set(k, String(v));
    const res = await fetch(`/api/v1/tasks/report?${p.toString()}`, { credentials: 'same-origin' });
    if (!res.ok) {
      const data = (await res.json().catch(() => null)) as { error?: { code?: string; message?: string } } | null;
      throw new ApiError(res.status, data?.error?.code ?? 'UNKNOWN', data?.error?.message ?? 'Не удалось выгрузить отчёт');
    }
    return { blob: await res.blob(), fileName: fileNameFrom(res.headers.get('Content-Disposition'), 'отчёт по задачам.xlsx') };
  },
};

export const chainsApi = {
  list: (q: { status?: 'open' | 'closed'; kind?: 'manual' | 'system'; ownerId?: string; q?: string } = {}) => {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(q)) if (v) p.set(k, v);
    return request<ChainPage>('GET', `/api/v1/task-chains?${p.toString()}`);
  },
  get: (id: string) => request<ChainDetail>('GET', `/api/v1/task-chains/${id}`),
  /** Системная цепочка группы «Уязвимостей» или реестра — ссылка «Задачи: N активных» (1.14.0). */
  bySource: (type: 'register' | 'vuln_group', id: string) => request<ChainBySource>('GET', `/api/v1/task-chains/by-source?type=${type}&id=${id}`),
  suggest: (title: string, taskId?: string) =>
    request<ChainSuggestResult>('GET', `/api/v1/task-chains/suggest?title=${encodeURIComponent(title)}${taskId ? `&taskId=${taskId}` : ''}`),
  create: (body: NewChain) => request<ChainDetail>('POST', '/api/v1/task-chains', body),
  update: (id: string, body: ChainPatch) => request<ChainDetail>('PATCH', `/api/v1/task-chains/${id}`, body),
  close: (id: string, version: number) => request<ChainDetail>('POST', `/api/v1/task-chains/${id}/close`, { version }),
  reopen: (id: string, version: number) => request<ChainDetail>('POST', `/api/v1/task-chains/${id}/reopen`, { version }),
  remove: (id: string, version: number) => request<undefined>('POST', `/api/v1/task-chains/${id}/delete`, { version }),
  attach: (id: string, tasks: TaskRef[], reopen = false) => request<ChainDetail>('POST', `/api/v1/task-chains/${id}/tasks`, { tasks, ...(reopen ? { reopen } : {}) }),
  detach: (id: string, taskId: string, version: number) => request<{ taskId: string; chainId: string }>('POST', `/api/v1/task-chains/${id}/tasks/${taskId}/detach`, { version }),
  /** «Найти цепочки среди старых задач» — «Задачи: постановка другим». */
  discoverPreview: () => request<DiscoverPreview>('POST', '/api/v1/task-chains/discover/preview'),
  discoverApply: (body: DiscoverApply) => request<{ created: number; attached: number; tasks: number }>('POST', '/api/v1/task-chains/discover/apply', body),
  systemDiscoverPreview: (src: AutoSource) => request<SystemDiscoverPreview>('POST', `/api/v1/task-chains/discover-system/preview?sourceType=${src}`),
  systemDiscoverApply: (src: AutoSource, p: SystemDiscoverPreview) => request<{ created: number; attached: number; tasks: number }>('POST', `/api/v1/task-chains/discover-system/apply?sourceType=${src}`, {
    expected: p.groups.map((g) => ({ sourceType: g.sourceType, sourceId: g.sourceId, tasks: g.tasks, fingerprint: g.fingerprint })),
  }),
  /** «Очистка автозадач реестров» (1.17.0): confirm — введённое число задач. */
  cleanupPreview: (src: AutoSource) => request<CleanupPreview>('POST', `/api/v1/task-chains/cleanup/preview?sourceType=${src}`),
  cleanupApply: (body: Body<'/api/v1/task-chains/cleanup/apply', 'post'>) => request<Res<'/api/v1/task-chains/cleanup/apply', 'post'>>('POST', '/api/v1/task-chains/cleanup/apply', body),
  move: (taskId: string, version: number, toChainId: string) => request<ChainDetail>('POST', `/api/v1/tasks/${taskId}/move-chain`, { version, toChainId }),
};

export const tkeys = {
  all: ['tasks'] as const,
  list: (archived: boolean, categoryId: string, overdue = false, automationId = '', chainId = '') => ['tasks', 'list', archived, categoryId, overdue, automationId, chainId] as const,
  board: (f: BoardFilter) => ['tasks', 'board', f] as const,
  taskList: (f: BoardFilter, sort: string, dir: string) => ['tasks', 'list-v2', f, sort, dir] as const,
  /** Задачи системной цепочки в колонке — раскрытая карточка и «Взять себе все». */
  chainColumn: (archived: boolean, chainId: string, statusId: string) => ['tasks', 'list', archived, 'chain-column', chainId, statusId] as const,
  detail: (id: string) => ['tasks', 'detail', id] as const,
  comments: (id: string) => ['tasks', 'comments', id] as const,
  files: (id: string) => ['tasks', 'files', id] as const,
  history: (id: string) => ['tasks', 'history', id] as const,
  scopes: ['tasks', 'scopes'] as const,
  vulnGroups: ['tasks', 'vuln-groups'] as const,
  summary: ['tasks', 'summary'] as const,
  myDay: ['tasks', 'my-day'] as const,
  chains: ['tasks', 'chains'] as const,
  chainList: (q: object) => ['tasks', 'chains', 'list', q] as const,
  chain: (id: string) => ['tasks', 'chains', 'detail', id] as const,
  chainBySource: (type: string, id: string) => ['tasks', 'chains', 'source', type, id] as const,
  chainSuggest: (title: string, taskId = '') => ['tasks', 'chains', 'suggest', title, taskId] as const,
  statuses: ['settings', 'items', 'task_statuses'] as const,
  categories: ['settings', 'items', 'task_categories'] as const,
  priorities: ['settings', 'items', 'task_priorities'] as const,
};
