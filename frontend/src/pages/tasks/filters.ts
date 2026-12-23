// Фильтры страницы «Задачи» (1.16.0, задание, п. 6.2): одно состояние — в адресе страницы (ссылку можно отправить,
// перезагрузка не сбрасывает), последний набор — в localStorage, сохранённые виды — в localStorage по id пользователя
// (решение владельца 18.12.2026, п. 5). Без DOM: проверяется vitest.
import type { BoardFilter } from '../../api/tasks';

export type QuickView = 'mine' | 'unassigned' | 'overdue' | 'review' | 'operplan' | 'escalations';
const VIEW_LABEL: Record<QuickView, string> = {
  mine: 'Мои', unassigned: 'Не назначенные', overdue: 'Просроченные', review: 'Жду проверки', operplan: 'Оперплан', escalations: 'Эскалации',
};
const VIEW_KEYS = (Object.keys(VIEW_LABEL) as QuickView[]).map((key) => ({ key }));

/** Разделы задач (1.18.0): условие считает сервер (tasks/scope.ts). */
export const SCOPES = [{ key: 'all' }, { key: 'work' }, { key: 'modules' }, { key: 'vulns' }, { key: 'registers' }] as const;
export type Scope = (typeof SCOPES)[number]['key'];
export const MODULES = [
  { key: 'mail', label: 'Из писем' },
  { key: 'document', label: 'Документы' },
  { key: 'evidence', label: 'Доказательства' },
  { key: 'document_control', label: 'Контроль' },
  { key: 'awareness', label: 'Рассылки' },
] as const;
export type ModuleKey = (typeof MODULES)[number]['key'];

/** Быстрые виды раздела. «Оперплан» — только в «Задачах» и пока у категории есть ключ. */
export function quickViews(scope: Scope, operPlan: boolean): { key: QuickView | ''; label: string }[] {
  const keys: QuickView[] = scope === 'vulns' || scope === 'registers'
    ? ['mine', 'unassigned', 'overdue', 'escalations']
    : ['mine', ...(scope === 'work' && operPlan ? ['operplan' as const] : []), 'unassigned', 'overdue', 'review'];
  return [{ key: '', label: 'Все' }, ...keys.map((key) => ({ key, label: key === 'escalations' && scope === 'vulns' ? 'Эскалации п. 7.4' : VIEW_LABEL[key] }))];
}

export const DUE_OPTIONS = [
  { key: 'overdue', label: 'Просрочено' },
  { key: 'today', label: 'Сегодня' },
  { key: 'week', label: '7 дней' },
  { key: 'none', label: 'Без срока' },
] as const;
export type DueKey = (typeof DUE_OPTIONS)[number]['key'];

export const SORTS = [
  { key: 'due', label: 'Срок' },
  { key: 'status', label: 'Статус' },
  { key: 'assignee', label: 'Исполнитель' },
  { key: 'source', label: 'Источник' },
  { key: 'created', label: 'Создана' },
  { key: 'number', label: '№' },
] as const;
export type SortKey = (typeof SORTS)[number]['key'];
export type Mode = 'list' | 'board';

/** Всё, что задаёт выдачу; пустые поля — фильтр не выбран. */
export interface TaskFilters {
  /** Раздел (1.18.0): страница «Задачи» — work; прежняя ссылка или вид без раздела — all. */
  scope: Scope;
  /** Чип вкладки «Из разделов». */
  module: ModuleKey | '';
  /** Узел «Уязвимостей» — вместе с правилом. */
  nodeId: string;
  view: QuickView | '';
  q: string;
  sources: string[];
  assignees: string[];
  due: DueKey | '';
  chainId: string;
  automationId: string;
  priorityId: string;
  /** Только список: колонка («Все выполненные →»). */
  status: string;
  archived: boolean;
  sort: SortKey;
  dir: 'asc' | 'desc';
}

export const EMPTY: TaskFilters = {
  scope: 'work', module: '', nodeId: '',
  view: '', q: '', sources: [], assignees: [], due: '', chainId: '', automationId: '', priorityId: '', status: '', archived: false, sort: 'due', dir: 'asc',
};

const UUID = /^[0-9a-f-]{36}$/i;
const ids = (v: string | null, extra: readonly string[] = []) => (v ?? '').split(',').filter((x) => UUID.test(x) || extra.includes(x));
const oneOf = <T extends string>(v: string | null, list: readonly { key: T }[]): T | '' => (list.some((o) => o.key === v) ? (v as T) : '');

/** Состояние из адреса. Без раздела и без фильтров — «Задачи»; фильтры есть, а раздела нет — ссылка до 1.18.0. ?overdue=1 (дашборд) — вид «Просроченные», ?category= — источник. */
export function parseFilters(p: URLSearchParams): TaskFilters {
  const legacyCategory = p.get('category');
  const view = (oneOf(p.get('v'), VIEW_KEYS) || (p.get('overdue') === '1' ? 'overdue' : '')) as TaskFilters['view'];
  return {
    scope: oneOf(p.get('scope'), SCOPES) || (FILTER_KEYS.some((k) => p.has(k)) ? 'all' : 'work'),
    module: oneOf(p.get('module'), MODULES),
    nodeId: UUID.test(p.get('node') ?? '') ? (p.get('node') as string) : '',
    view,
    q: (p.get('q') ?? '').slice(0, 100),
    sources: [...new Set([...ids(p.get('src')), ...(legacyCategory && UUID.test(legacyCategory) ? [legacyCategory] : [])])],
    assignees: ids(p.get('who'), ['none']),
    due: oneOf(p.get('due'), DUE_OPTIONS),
    chainId: UUID.test(p.get('chainId') ?? '') ? (p.get('chainId') as string) : '',
    automationId: UUID.test(p.get('automation') ?? '') ? (p.get('automation') as string) : '',
    priorityId: UUID.test(p.get('prio') ?? '') ? (p.get('prio') as string) : '',
    status: UUID.test(p.get('status') ?? '') ? (p.get('status') as string) : '',
    archived: p.get('archive') === '1',
    sort: oneOf(p.get('sort'), SORTS) || 'due',
    dir: p.get('dir') === 'desc' ? 'desc' : 'asc',
  };
}

/** Ключи адреса, которыми владеют фильтры: при записи остальные (task, chain, mode…) не трогаются. */
export const FILTER_KEYS = ['scope', 'module', 'node', 'v', 'q', 'src', 'who', 'due', 'chainId', 'automation', 'prio', 'status', 'archive', 'sort', 'dir', 'overdue', 'category'] as const;

/** Записать фильтры в адрес: только непустые, порядок ключей постоянный. */
export function writeFilters(base: URLSearchParams, f: TaskFilters): URLSearchParams {
  const n = new URLSearchParams(base);
  for (const k of FILTER_KEYS) n.delete(k);
  if (f.view) n.set('v', f.view);
  if (f.q.trim()) n.set('q', f.q.trim());
  if (f.sources.length) n.set('src', f.sources.join(','));
  if (f.assignees.length) n.set('who', f.assignees.join(','));
  if (f.due) n.set('due', f.due);
  if (f.chainId) n.set('chainId', f.chainId);
  if (f.automationId) n.set('automation', f.automationId);
  if (f.priorityId) n.set('prio', f.priorityId);
  if (f.status) n.set('status', f.status);
  if (f.archived) n.set('archive', '1');
  if (f.sort !== 'due') n.set('sort', f.sort);
  if (f.dir !== 'asc') n.set('dir', f.dir);
  if (f.module) n.set('module', f.module);
  if (f.nodeId) n.set('node', f.nodeId);
  // Раздел пишется всегда, кроме чистой страницы «Задачи»: без него ссылка — прежняя, «все разделы».
  if (f.scope !== 'work' || FILTER_KEYS.some((k) => n.has(k))) n.set('scope', f.scope);
  return n;
}

/** Фильтр для API: тот же набор у доски и у списка; group и period решает страница. */
export function apiFilter(f: TaskFilters, group: boolean): BoardFilter {
  return {
    scope: f.scope,
    module: f.scope === 'modules' ? f.module || undefined : undefined,
    nodeId: f.nodeId || undefined,
    archived: f.archived,
    view: f.view || undefined,
    q: f.q.trim() || undefined,
    sources: f.sources.length ? f.sources : undefined,
    assignees: f.assignees.length ? f.assignees : undefined,
    due: f.due || undefined,
    chainId: f.chainId || undefined,
    automationId: f.automationId || undefined,
    priorityId: f.priorityId || undefined,
    group,
  };
}

/** Сколько фильтров выбрано (без вида, поиска и сортировки) — «Фильтры (N)» на 375 px. */
export function activeCount(f: TaskFilters): number {
  return f.sources.length + f.assignees.length + (f.due ? 1 : 0) + (f.chainId ? 1 : 0) + (f.automationId ? 1 : 0) + (f.priorityId ? 1 : 0) + (f.status ? 1 : 0) + (f.nodeId ? 1 : 0);
}

export function isDefault(f: TaskFilters): boolean {
  return !f.view && !f.module && !f.q.trim() && activeCount(f) === 0 && !f.archived;
}

/** Снимаемые плашки выбранных фильтров: подпись и что останется после снятия. */
export interface Plaque { key: string; label: string; without: TaskFilters }
export function plaques(f: TaskFilters, names: { source: (id: string) => string; person: (id: string) => string; chain: (id: string) => string; automation: (id: string) => string; priority: (id: string) => string; status: (id: string) => string; node?: (id: string) => string }): Plaque[] {
  const out: Plaque[] = [];
  for (const id of f.sources) out.push({ key: `src:${id}`, label: `Источник: ${names.source(id)}`, without: { ...f, sources: f.sources.filter((x) => x !== id) } });
  for (const id of f.assignees) out.push({ key: `who:${id}`, label: id === 'none' ? 'Без исполнителя' : `Исполнитель: ${names.person(id)}`, without: { ...f, assignees: f.assignees.filter((x) => x !== id) } });
  if (f.due) out.push({ key: 'due', label: `Срок: ${DUE_OPTIONS.find((o) => o.key === f.due)?.label ?? ''}`, without: { ...f, due: '' } });
  if (f.chainId) out.push({ key: 'chain', label: `Цепочка: ${names.chain(f.chainId)}`, without: { ...f, chainId: '' } });
  if (f.nodeId) out.push({ key: 'node', label: `Тип систем: ${names.node?.(f.nodeId) ?? 'выбранный'}`, without: { ...f, nodeId: '' } });
  if (f.automationId) out.push({ key: 'auto', label: `Правило: ${names.automation(f.automationId)}`, without: { ...f, automationId: '' } });
  if (f.priorityId) out.push({ key: 'prio', label: `Приоритет: ${names.priority(f.priorityId)}`, without: { ...f, priorityId: '' } });
  if (f.status) out.push({ key: 'status', label: `Статус: ${names.status(f.status)}`, without: { ...f, status: '' } });
  return out;
}

/** Переключить значение в списке (множественный выбор). */
export function toggle(list: readonly string[], id: string): string[] {
  return list.includes(id) ? list.filter((x) => x !== id) : [...list, id];
}

// ---------- localStorage: последний набор, режим, сохранённые виды ----------

/** Столбцы списка (п. 6.4): «Задача» всегда; остальные — выбором. Плотность — обычная или плотная. */
export const LIST_COLS = ['number', 'assignee', 'status', 'due', 'priority', 'created'] as const;
export type ListCol = (typeof LIST_COLS)[number];
export const LIST_COL_LABEL: Record<ListCol, string> = { number: '№', assignee: 'Исполнитель', status: 'Статус', due: 'Срок', priority: 'Приоритет', created: 'Создана' };
export interface ListLayout { cols: ListCol[]; density: 'normal' | 'compact' }
export const DEFAULT_LAYOUT: ListLayout = { cols: ['number', 'assignee', 'status', 'due'], density: 'normal' };
export function sanitizeLayout(v: unknown): ListLayout {
  const o = (v && typeof v === 'object' ? v : {}) as Partial<ListLayout>;
  const cols = Array.isArray(o.cols) ? LIST_COLS.filter((c) => (o.cols as unknown[]).includes(c)) : DEFAULT_LAYOUT.cols;
  return { cols, density: o.density === 'compact' ? 'compact' : 'normal' };
}
export interface SavedView { id: string; name: string; filters: TaskFilters; mode: Mode; layout?: ListLayout }
export const SAVED_MAX = 20;
const LAST_KEY = (userId: string) => `ibportal.tasks.last.${userId}`;
const VIEWS_KEY = (userId: string) => `ibportal.tasks.views.${userId}`;
const MODE_KEY = 'ibportal.tasks.mode';
const LAYOUT_KEY = (userId: string) => `ibportal.tasks.layout.${userId}`;

interface Store { getItem(k: string): string | null; setItem(k: string, v: string): void }
const ls = (): Store | null => {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
};
const read = <T>(s: Store | null, key: string): T | null => {
  try {
    const raw = s?.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
};

/** Испорченная или старая запись — через разбор адреса: в фильтры попадают только допустимые значения.
 *  Вид, сохранённый до 1.18.0, — без раздела: показывает все задачи, как раньше. */
export function sanitize(v: unknown): TaskFilters {
  if (!v || typeof v !== 'object') return { ...EMPTY };
  return parseFilters(writeFilters(new URLSearchParams(), { ...EMPTY, scope: 'all', ...(v as Partial<TaskFilters>) }));
}

export function loadLast(userId: string, store: Store | null = ls()): TaskFilters | null {
  const v = read<Partial<TaskFilters>>(store, LAST_KEY(userId));
  // Набор, запомненный до 1.18.0, — без раздела: не восстанавливается, страница открывается с «Задачами».
  return v && v.scope ? sanitize(v) : null;
}
/** Поиск и архив в последний набор не входят: вернувшись на страницу, человек не ищет прежнюю строку
 *  и не попадает в архив, не заметив этого. */
export function saveLast(userId: string, f: TaskFilters, store: Store | null = ls()) {
  try { store?.setItem(LAST_KEY(userId), JSON.stringify({ ...f, q: '', archived: false })); } catch { /* квота — не критично */ }
}
export function loadMode(store: Store | null = ls()): Mode {
  return store?.getItem(MODE_KEY) === 'board' ? 'board' : 'list';
}
export function saveMode(mode: Mode, store: Store | null = ls()) {
  try { store?.setItem(MODE_KEY, mode); } catch { /* не критично */ }
}
export function loadLayout(userId: string, store: Store | null = ls()): ListLayout {
  const v = read<unknown>(store, LAYOUT_KEY(userId));
  return v ? sanitizeLayout(v) : { ...DEFAULT_LAYOUT, cols: [...DEFAULT_LAYOUT.cols] };
}
export function saveLayout(userId: string, layout: ListLayout, store: Store | null = ls()) {
  try { store?.setItem(LAYOUT_KEY(userId), JSON.stringify(sanitizeLayout(layout))); } catch { /* не критично */ }
}
export function loadViews(userId: string, store: Store | null = ls()): SavedView[] {
  const v = read<unknown[]>(store, VIEWS_KEY(userId));
  if (!Array.isArray(v)) return [];
  return v.flatMap((x) => {
    const o = x as Partial<SavedView>;
    if (typeof o.id !== 'string' || typeof o.name !== 'string' || !o.name.trim()) return [];
    return [{ id: o.id, name: o.name.slice(0, 60), filters: sanitize(o.filters), mode: o.mode === 'board' ? 'board' : 'list', ...(o.layout ? { layout: sanitizeLayout(o.layout) } : {}) } as SavedView];
  }).slice(0, SAVED_MAX);
}
/** Сохранить вид: то же имя (без регистра) — заменить; больше SAVED_MAX — ошибка, а не тихая потеря. */
export function saveView(userId: string, name: string, filters: TaskFilters, mode: Mode, store: Store | null = ls(), layout?: ListLayout): SavedView[] {
  const clean = name.trim().slice(0, 60);
  if (!clean) throw new Error('Введите название вида');
  const list = loadViews(userId, store);
  const same = list.find((v) => v.name.toLocaleLowerCase('ru') === clean.toLocaleLowerCase('ru'));
  if (!same && list.length >= SAVED_MAX) throw new Error(`Видов не больше ${SAVED_MAX} — удалите ненужный`);
  const item: SavedView = { id: same?.id ?? `v${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`, name: clean, filters, mode, ...(layout ? { layout: sanitizeLayout(layout) } : {}) };
  const next = same ? list.map((v) => (v.id === same.id ? item : v)) : [...list, item];
  store?.setItem(VIEWS_KEY(userId), JSON.stringify(next));
  return next;
}
export function deleteView(userId: string, id: string, store: Store | null = ls()): SavedView[] {
  const next = loadViews(userId, store).filter((v) => v.id !== id);
  store?.setItem(VIEWS_KEY(userId), JSON.stringify(next));
  return next;
}
