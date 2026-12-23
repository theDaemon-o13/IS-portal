import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { Link, useLocation, useNavigate, useOutletContext, useSearchParams } from 'react-router-dom';
import { ApiError, type Me } from '../../api/client';
import { settingsApi } from '../../api/settings';
import { chainsApi, tasksApi, tkeys, type Task, type TaskListPage } from '../../api/tasks';
import { Overlay } from '../../components/Overlay';
import { useToast } from '../../components/Toast';
import {
  actionNeedsComment, plural, candidatesChip, candidatesLabel, cardStep, categoryTone, chainCounts, columnEntries, dueLabel, GROUP_CHAINS_KEY, initials, needsComment,
  overdueDays, sortColumn, sourceChip, todayLocal, type ProcessAction,
} from './logic';
import { FilterBar, FilterPop, type Option } from './FilterBar';
import { TaskList } from './TaskList';
import {
  apiFilter, deleteView, FILTER_KEYS, isDefault, loadLast, loadLayout, loadMode, loadViews, parseFilters, saveLast, saveLayout, saveMode, saveView,
  EMPTY, writeFilters, type ListLayout, type Mode, type SavedView, type TaskFilters,
} from './filters';
import { ChainPanel } from './ChainPanel';
import { SystemChainCard } from './SystemChainCard';
import { FileCount } from './TaskFiles';
import { useDraftFiles } from '../../components/files/FileDrop';
import { ChainSuggest, chainParam, type ChainChoice } from './ChainSuggest';
import { MailDrawer } from './MailDrawer';
import { TaskDrawer } from './TaskDrawer';
import { TaskBulkDialog } from './TaskBulkDialog';
import { Select } from '../../components/Select';
import { useMediaQuery } from '../../components/DetailPanel';

/** Сдвиг указателя, после которого нажатие на карточку — перетаскивание, а не щелчок. */
const DRAG_PX = 5;

interface Drag {
  task: Task;
  x0: number;
  y0: number;
  dx: number;
  dy: number;
  moving: boolean;
  over: string | null;
  /** Где была карточка при нажатии: копия под указателем рисуется поверх страницы, колонка с прокруткой её не обрезает. */
  rect: { left: number; top: number; width: number };
}

/** Ширина полосы у края доски, в которой перетаскивание прокручивает доску (колонки за краем окна). */
const EDGE_PX = 56;

function plusDays(n: number): string {
  const d = new Date();
  d.setDate(d.getDate() + n);
  return todayLocal(d);
}

/** «Группировать по цепочкам» (1.7.0): по умолчанию включено, выбор запоминается. */
function loadGroupChains(): boolean {
  try {
    return window.localStorage.getItem(GROUP_CHAINS_KEY) !== '0';
  } catch {
    return true;
  }
}
function saveGroupChains(on: boolean) {
  try {
    window.localStorage.setItem(GROUP_CHAINS_KEY, on ? '1' : '0');
  } catch {
    // хранилище недоступно — выбор просто не запомнится
  }
}
function Card({ t, today, archived, drag, canDrag, onPointerDown, onOpen, onStep, picking, picked, onPick, selected = false, ghost = false, onOpenChain, statusMenu }: {
  t: Task; today: string; archived: boolean; drag: Drag | null;
  /** 375 px (1.16.0, п. 6.3): перетаскивания нет — «Сменить статус» списком на карточке (то же право и те же проверки). */
  statusMenu?: { statuses: readonly { id: string; value: string }[]; onPick: (t: Task, statusId: string) => void };
  /** Метка цепочки на карточке (1.7.0): без группировки или одна задача цепочки в колонке; щелчок открывает цепочку. */
  onOpenChain?: (chainId: string) => void;
  /** Карточка открыта справа — подсвечена на доске. */
  selected?: boolean;
  /** Копия под указателем при перетаскивании: без обработчиков и data-task. */
  ghost?: boolean;
  /** Перетаскивание — только с правом «Задачи: свободная смена статуса» (релиз 1.2.0); без него щелчок открывает карточку. */
  canDrag: boolean;
  onPointerDown: (e: ReactPointerEvent<HTMLElement>, t: Task) => void; onOpen: (id: string) => void;
  /** Кнопка следующего шага на карточке: своя работа или «Проверить». */
  onStep: (t: Task, a: ProcessAction | 'review') => void;
  /** Режим «Выбрать»: щелчок отмечает карточку, не открывает и не перетаскивает. */
  picking: boolean; picked: boolean; onPick: (id: string) => void;
}) {
  const due = dueLabel(t, today);
  const dragging = !ghost && drag?.moving && drag.task.id === t.id;
  const draggable = canDrag && !archived && !picking && !ghost;
  const step = archived || picking || ghost ? null : cardStep(t);
  const cand = candidatesChip(t.candidates);
  const src = sourceChip(t);
  if (ghost) {
    return (
      <article className="card ghost" aria-hidden="true">
        <div className="card-t">{t.urgent && <span className="chip crit">срочно</span>}{t.title}</div>
        <div className="meta"><span className={`tag ${categoryTone(t.category)}`}><span className="tag-t">{t.category.value}</span></span></div>
      </article>
    );
  }
  return (
    <article className={`card${archived ? ' arch' : ''}${draggable ? '' : ' static'}${dragging ? ' dragging' : ''}${t.overdue ? ' late' : ''}${picked ? ' picked' : ''}${selected ? ' sel' : ''}`} tabIndex={0}
      aria-label={picking ? `Выбрать задачу ${t.title}` : `Открыть задачу ${t.title}`} aria-pressed={picking ? picked : undefined} aria-current={selected || undefined} data-task={t.id}
      onPointerDown={draggable ? (e) => onPointerDown(e, t) : undefined}
      onClick={picking ? () => onPick(t.id) : draggable ? undefined : () => onOpen(t.id)}
      onKeyDown={(e) => { if (e.key === 'Enter') (picking ? onPick : onOpen)(t.id); }}>
      <div className="card-t" title={t.title}>
        {picking && <input type="checkbox" className="card-pick" checked={picked} readOnly tabIndex={-1} aria-hidden="true" />}
        {t.urgent && <span className="chip crit">срочно</span>}{t.title}
      </div>
      <div className="meta card-top">
        <span className={`tag ${categoryTone(t.category)}`} title={t.category.value}><span className="tag-t">{t.category.value}</span></span>
        <span className={`mono card-due${due.late ? ' late-t' : ''}`} title={due.text}>{t.overdue && t.dueDate ? `−${overdueDays(t.dueDate, today)} дн` : due.text}</span>
      </div>
      <div className="meta">
        {t.assignee
          ? <span className="row nowrap gap6 who" title={t.assignee.fullName}><span className="av" aria-hidden="true">{initials(t.assignee.fullName)}</span><span className="who-n">{t.assignee.fullName}</span></span>
          : t.candidates.length
            ? (
              <span className="chip acc cand" data-testid="task-candidates" title={`Могут взять: ${candidatesLabel(t.candidates, t.candidates.length)}`}
                aria-label={`Могут взять: ${candidatesLabel(t.candidates, t.candidates.length)}`}>
                <span className="cand-k">Могут взять</span><span className="cand-n">{cand.first}</span>{cand.more > 0 && <span className="cand-more">+{cand.more}</span>}
              </span>
            )
            : <span className="row nowrap gap6 who" title={t.recipientLabel ? `Получатели: ${t.recipientLabel}` : 'Не назначена'}><span className="avatar sm ghost" aria-hidden="true">?</span><span className="who-n hint">не назначена</span></span>}
        <span className="row nowrap gap6 card-ind">
          <FileCount n={t.fileCount} />
          {t.commentCount > 0 && (
            <span className="clip card-cmt" title={`Комментариев: ${t.commentCount}`} aria-label={`Комментариев: ${t.commentCount}`} data-testid="card-comments">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M21 15a2 2 0 0 1-2 2H8l-5 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" /><path d="M8 9h8M8 13h5" />
              </svg>{t.commentCount}
            </span>
          )}
          {src && <span className="chip src" title={src.title} data-testid="task-source">{src.label}</span>}
        </span>
      </div>
      {t.reviewer && <div className="meta reviewer" data-testid="card-reviewer">Проверяет: {t.reviewer.fullName}</div>}
      {onOpenChain && t.chain && (
        <div className="meta">
          <button type="button" className="chip acc card-chain" title={`Открыть цепочку «${t.chain.title}»`} aria-label={`Открыть цепочку «${t.chain.title}»`}
            onPointerDown={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}
            onClick={(e) => { e.stopPropagation(); if (t.chain) onOpenChain(t.chain.id); }}>
            Цепочка: {t.chain.title}
          </button>
        </div>
      )}
      {statusMenu && !archived && !ghost && (
        <div className="card-step" onPointerDown={(e) => e.stopPropagation()} onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
          <Select className="inp sm" aria-label={`Сменить статус: ${t.title}`} value="" onChange={(e) => { if (e.target.value) statusMenu.onPick(t, e.target.value); }}>
            <option value="">Сменить статус…</option>
            {statusMenu.statuses.filter((x) => x.id !== t.status.id).map((x) => <option key={x.id} value={x.id}>{x.value}</option>)}
          </Select>
        </div>
      )}
      {step && (
        <div className="card-step">
          <button className="btn sm" type="button" onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => { e.stopPropagation(); onStep(t, step.action); }}>{step.label}</button>
        </div>
      )}
    </article>
  );
}

/** Где показаны задачи: страница раздела (1.18.0) — «Уязвимости → Задачи и сроки» или вкладка «Задачи» реестра. */
export interface TasksPlace {
  scope: 'vulns' | 'registers';
  registerId?: string;
  title?: string;
  intro: string;
  /** Кнопки в шапке. */
  actions?: ReactNode;
  /** Блок над списком: выбор подгруппы ставит узел и правило в фильтр. */
  top?: (pick: (nodeId: string, automationId: string) => void, picked: { nodeId: string; automationId: string }) => ReactNode;
  nodeName?: (id: string) => string | undefined;
}

/** Параметры адреса без потери хеша: выбранный реестр «Конструктора» — в хеше. */
function useParamsKeepHash() {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const { pathname, hash } = useLocation();
  const set = useCallback((next: (p: URLSearchParams) => URLSearchParams, opts?: { replace?: boolean }) => {
    const qs = next(new URLSearchParams(params)).toString();
    navigate({ pathname, search: qs ? `?${qs}` : '', hash }, { replace: opts?.replace, preventScrollReset: true });
  }, [params, navigate, pathname, hash]);
  return [params, set] as const;
}

const OTHER_SCOPES = [
  { key: 'modules', label: 'Из разделов', to: '/tasks?scope=modules&v=mine' },
  { key: 'vulns', label: 'Уязвимости', to: '/vulns/tasks?v=mine' },
  { key: 'registers', label: 'Реестры', to: '/tasks?scope=registers&v=mine' },
] as const;

/** «Ещё N ваших задач» (1.18.0): назначенные мне задачи других разделов не теряются из виду. */
function OtherMine({ scope, mine }: { scope: string; mine: Record<'work' | 'modules' | 'vulns' | 'registers', number> }) {
  const rest = OTHER_SCOPES.filter((o) => o.key !== scope && mine[o.key] > 0);
  const n = rest.reduce((s, o) => s + mine[o.key], 0);
  if (!n) return null;
  return (
    <p className="hint other-mine" data-testid="other-mine">
      Ещё {n.toLocaleString('ru-RU')} {plural(n, 'ваша задача', 'ваши задачи', 'ваших задач')}:{' '}
      {rest.map((o, i) => <span key={o.key}>{i > 0 && ' · '}<Link to={o.to}>{o.label}</Link> {mine[o.key].toLocaleString('ru-RU')}</span>)}
    </p>
  );
}

const SCOPE_NOTE: Partial<Record<TaskFilters['scope'], string>> = {
  all: 'Показаны задачи всех разделов', vulns: 'Показаны автозадачи «Уязвимостей»', registers: 'Показаны автозадачи реестров',
};

export function TasksPage() {
  return <TasksView />;
}

export function TasksView({ place }: { place?: TasksPlace }) {
  const me = useOutletContext<Me>();
  const qc = useQueryClient();
  const toast = useToast();
  const [params, setParams] = useParamsKeepHash();
  const openId = params.get('task');
  // Цепочки (1.7.0): ?chain= — открыта панель цепочки.
  const openChain = params.get('chain');
  const fixed = place?.scope;
  const f = useMemo(() => { const x = parseFilters(params); return fixed ? { ...x, scope: fixed, module: '' as const } : x; }, [params, fixed]);
  const scopes = useQuery({ queryKey: tkeys.scopes, queryFn: tasksApi.scopes, enabled: !place });
  // Режим (1.16.0): список — главный вид; выбор запоминается, ?mode= в адресе главнее.
  const mode: Mode = params.get('mode') === 'board' ? 'board' : params.get('mode') === 'list' ? 'list' : loadMode();
  const setMode = (m: Mode) => { saveMode(m); setParams((pp) => { const n = new URLSearchParams(pp); n.set('mode', m); return n; }); };
  const setFilters = useCallback((nf: TaskFilters) => {
    if (!fixed && nf.scope === 'work') saveLast(me.id, nf);
    setParams((pp) => { const n = writeFilters(pp, nf); if (fixed) n.delete('scope'); return n; });
  }, [me.id, setParams, fixed]);
  // Без фильтров в адресе — последний набор этого пользователя (перезагрузка и переход из меню его не сбрасывают).
  const restored = useRef(false);
  useEffect(() => {
    if (restored.current || fixed) return;
    restored.current = true;
    // Ссылка на задачу или цепочку (уведомление, «Мой день», возврат после входа) открывается как есть.
    if (FILTER_KEYS.some((k) => params.has(k)) || params.has('task') || params.has('chain')) return;
    const last = loadLast(me.id);
    if (last && !isDefault(last)) setParams((pp) => writeFilters(pp, last), { replace: true });
  }, [me.id, params, setParams, fixed]);
  const [groupPref, setGroup] = useState(loadGroupChains);
  // У «Уязвимостей» список делят подгруппы над ним — вторая группировка по цепочкам не нужна.
  const group = groupPref && !(fixed === 'vulns' && mode === 'list');
  const toggleGroup = () => setGroup((v) => { saveGroupChains(!v); return !v; });
  // Поиск — на сервере (1.15.1), запрос уходит через 300 мс после последнего ввода.
  const [search, setSearch] = useState(f.q);
  useEffect(() => {
    const t = window.setTimeout(() => { if (search.trim() !== f.q) setFilters({ ...f, q: search.trim() }); }, 300);
    return () => window.clearTimeout(t);
  }, [search, f, setFilters]);
  useEffect(() => setSearch((s) => (s.trim() === f.q ? s : f.q)), [f.q]);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const [bulk, setBulk] = useState<{ action: 'archive' | 'delete'; ids: string[] } | null>(null);
  const [mailOpen, setMailOpen] = useState(false);
  const [newOpen, setNewOpen] = useState(false);
  // «Создать» в верхней панели и клавиша C (1.16.0): /tasks?create=task — окно новой задачи, create=mail — из письма.
  const quickTitle = useRef<HTMLInputElement>(null);
  const createParam = params.get('create');
  useEffect(() => {
    if (!createParam) return;
    if (createParam === 'mail') setMailOpen(true);
    else setNewOpen(true);
    setParams((pp) => { const n = new URLSearchParams(pp); n.delete('create'); return n; }, { replace: true });
  }, [createParam, setParams]);
  const [autoOpen, setAutoOpen] = useState(() => { try { return window.localStorage.getItem('ibportal.tasks.autoLane') !== '0'; } catch { return true; } });
  const toggleAuto = () => setAutoOpen((v) => { try { window.localStorage.setItem('ibportal.tasks.autoLane', v ? '0' : '1'); } catch { /* не критично */ } return !v; });
  const [drag, setDrag] = useState<Drag | null>(null);
  // Перетаскивание в колонку, где нужен комментарий: окно «Комментарий к переходу».
  const [pendingMove, setPendingMove] = useState<{ t: Task; statusId: string; comment: string } | null>(null);
  const dragRef = useRef<Drag | null>(null);
  const boardRef = useRef<HTMLDivElement>(null);
  // 375 px (п. 6.3): одна колонка на экран, переключатель сегментами с числами.
  const phone = useMediaQuery('(max-width: 640px)');
  const [phoneCol, setPhoneCol] = useState<string | null>(null);
  const today = todayLocal();

  const statuses = useQuery({ queryKey: tkeys.statuses, queryFn: () => settingsApi.items('task_statuses', false) });
  const cols = statuses.data?.items ?? [];
  const categories = useQuery({ queryKey: tkeys.categories, queryFn: () => settingsApi.items('task_categories', false) });
  const priorities = useQuery({ queryKey: ['settings', 'items', 'task_priorities'], queryFn: () => settingsApi.items('task_priorities', false) });
  const people = useQuery({ queryKey: ['settings', 'userOptions'], queryFn: settingsApi.userOptions });
  const filter = { ...apiFilter(f, group), registerId: place?.registerId };
  // Доска (1.15.1): числа — с сервера по одному фильтру; колонка — первая порция. «Выполнено» — за период (tasks.board).
  const tasks = useQuery({ queryKey: tkeys.board(filter), queryFn: () => tasksApi.board(filter), enabled: mode === 'board' });
  const [listMeta, setListMeta] = useState<TaskListPage | undefined>(undefined);
  const [listIds, setListIds] = useState<string[]>([]);
  const meta = mode === 'board' ? tasks.data : listMeta;
  // Следующие порции колонок: «Показать ещё». Новый ответ доски (фильтр, обновление после действия) сбрасывает их.
  const [more, setMore] = useState<Record<string, { items: Task[]; cursor: string | null }>>({});
  const [loadingMore, setLoadingMore] = useState<string | null>(null);
  useEffect(() => setMore({}), [tasks.data]);
  const loadMore = async (statusId: string, cursor: string) => {
    setLoadingMore(statusId);
    try {
      const pg = await tasksApi.boardColumn(filter, statusId, cursor);
      setMore((m) => ({ ...m, [statusId]: { items: [...(m[statusId]?.items ?? []), ...pg.items], cursor: pg.nextCursor } }));
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Не удалось загрузить карточки', 'error');
    } finally {
      setLoadingMore(null);
    }
  };
  // Счётчики цепочек (все задачи цепочки, а не только колонки): для свёрнутых карточек и фильтра.
  const chainList = useQuery({ queryKey: tkeys.chainList({ board: true }), queryFn: () => chainsApi.list({}) });
  const chainInfo = new Map((chainList.data?.items ?? []).map((c) => [c.id, c]));

  const setParam = useCallback((patch: Record<string, string | null>) => {
    setParams((pp) => {
      const n = new URLSearchParams(pp);
      for (const [k, v] of Object.entries(patch)) if (v === null) n.delete(k); else n.set(k, v);
      return n;
    });
  }, [setParams]);
  const openTask = useCallback((id: string) => setParam({ task: id }), [setParam]);

  const canOverride = me.permissions.includes('tasks.status.override');
  const canAssign = me.permissions.includes('tasks.assign');
  const canDelete = me.permissions.includes('tasks.delete');
  const [quick, setQuick] = useState({ title: '', categoryId: '', assigneeId: me.id, dueDate: plusDays(5) });
  const quickCategories = (categories.data?.items ?? []).filter((c) => c.systemKey !== 'register' && c.systemKey !== 'mail' && c.systemKey !== 'documents' && c.systemKey !== 'evidence');
  const quickCategory = quick.categoryId || quickCategories[0]?.id || '';
  /** Выбор из подсказки цепочки (1.7.0): уходит вместе с задачей. */
  const [quickChain, setQuickChain] = useState<ChainChoice | null>(null);
  const quickFiles = useDraftFiles();
  const create = useMutation({
    mutationFn: () => tasksApi.create({
      title: quick.title, categoryId: quickCategory, assigneeId: quick.assigneeId || null, dueDate: quick.dueDate || null, chain: chainParam(quickChain), fileIds: quickFiles.ids,
    }),
    onSuccess: async (t) => {
      setQuick({ ...quick, title: '' });
      setQuickChain(null);
      quickFiles.reset();
      setNewOpen(false);
      await qc.invalidateQueries({ queryKey: tkeys.all });
      toast(`Задача #${t.number} назначена${t.assignee ? `: ${t.assignee.fullName}` : ''}${t.chain ? `, цепочка «${t.chain.title}»` : ''}`);
    },
    onError: (e) => toast(e instanceof Error ? e.message : 'Не удалось поставить задачу', 'error'),
  });
  useEffect(() => { if (newOpen) window.setTimeout(() => quickTitle.current?.focus(), 0); }, [newOpen]);
  const moved = async (t: Task) => {
    setPendingMove(null);
    await qc.invalidateQueries({ queryKey: tkeys.all });
    toast(`«${t.title}» → ${t.status.value}`);
  };
  const moveFailed = async (e: unknown) => {
    await qc.invalidateQueries({ queryKey: tkeys.all });
    toast(e instanceof ApiError && e.code === 'VERSION_CONFLICT' ? 'Задачу успели изменить — доска обновлена, повторите' : e instanceof Error ? e.message : 'Не удалось сменить статус', 'error');
  };
  const move = useMutation({
    mutationFn: ({ t, statusId, comment }: { t: Task; statusId: string; comment?: string; inDialog?: boolean }) =>
      tasksApi.update(t.id, { version: t.version, statusId, ...(comment ? { comment } : {}) }),
    onSuccess: moved,
    // Из окна «Комментарий к переходу» ошибка показывается в самом окне (move.error), без всплывающего сообщения.
    onError: (e, v) => (v.inDialog ? qc.invalidateQueries({ queryKey: tkeys.all }) : moveFailed(e)),
  });
  const moveError = move.error
    ? move.error instanceof ApiError && move.error.code === 'VERSION_CONFLICT' ? 'Задачу успели изменить — доска обновлена. Закройте окно и перенесите снова' : move.error.message
    : null;
  const step = useMutation({
    mutationFn: ({ t, action }: { t: Task; action: ProcessAction }) => tasksApi.action(t.id, action, t.version),
    onSuccess: moved,
    onError: moveFailed,
  });
  // «Взять себе все» на карточке системной цепочки (1.14.0): тот же шаг take для каждой, одной транзакцией.
  const takeAll = useMutation({
    mutationFn: (list: Task[]) => tasksApi.takeMany(list.map((t) => ({ id: t.id, version: t.version }))),
    onSuccess: async (r) => {
      await qc.invalidateQueries({ queryKey: tkeys.all });
      toast(`Взято задач: ${r.taken}. Они в колонке «Поставленные»`);
    },
    onError: moveFailed,
  });
  const onTakeAll = (list: Task[]) => {
    const first = list[0];
    if (first && (!statuses.isSuccess || actionNeedsComment(cols, first, 'take'))) {
      toast('Для «Взять себе» нужен комментарий — возьмите задачи по одной из карточки', 'error');
      return;
    }
    takeAll.mutate(list);
  };
  // Шаг с карточки: без комментария — сразу; с обязательным комментарием и «Проверить» — открыть карточку.
  const onStep = (t: Task, a: ProcessAction | 'review') => {
    if (a === 'review' || !statuses.isSuccess || actionNeedsComment(cols, t, a)) openTask(t.id);
    else step.mutate({ t, action: a });
  };

  // «Сменить статус» на карточке (телефон): как отпускание карточки над колонкой.
  const pickStatus = (t: Task, statusId: string) => {
    if (needsComment(cols, t.status.id, statusId)) {
      move.reset();
      setPendingMove({ t, statusId, comment: '' });
    } else move.mutate({ t, statusId });
  };
  const statusMenu = phone && canOverride ? { statuses: cols, onPick: pickStatus } : undefined;

  // Перетаскивание: нажатие → сдвиг больше DRAG_PX → карточка едет за указателем; отпускание над колонкой меняет статус.
  // Без сдвига это щелчок — открывается карточка.
  const onPointerDown = (e: ReactPointerEvent<HTMLElement>, t: Task) => {
    if (e.button !== 0) return;
    const r = e.currentTarget.getBoundingClientRect();
    const d: Drag = { task: t, x0: e.clientX, y0: e.clientY, dx: 0, dy: 0, moving: false, over: null, rect: { left: r.left, top: r.top, width: r.width } };
    dragRef.current = d;
    setDrag(d);
  };
  useEffect(() => {
    if (!drag) return;
    const onMove = (e: PointerEvent) => {
      const d = dragRef.current;
      if (!d) return;
      const dx = e.clientX - d.x0;
      const dy = e.clientY - d.y0;
      const moving = d.moving || Math.hypot(dx, dy) > DRAG_PX;
      const col = moving ? (document.elementsFromPoint(e.clientX, e.clientY).find((el) => el.classList.contains('col')) as HTMLElement | undefined) : undefined;
      const board = boardRef.current;
      if (moving && board) {
        const b = board.getBoundingClientRect();
        if (e.clientX < b.left + EDGE_PX) board.scrollLeft -= 14;
        else if (e.clientX > b.right - EDGE_PX) board.scrollLeft += 14;
      }
      const next = { ...d, dx, dy, moving, over: col?.dataset.status ?? null };
      dragRef.current = next;
      setDrag(next);
    };
    const onUp = () => {
      const d = dragRef.current;
      dragRef.current = null;
      setDrag(null);
      if (!d) return;
      if (!d.moving) {
        openTask(d.task.id);
        return;
      }
      if (!d.over || d.over === d.task.status.id) return;
      if (needsComment(cols, d.task.status.id, d.over)) {
        move.reset();
        setPendingMove({ t: d.task, statusId: d.over, comment: '' });
      }
      else move.mutate({ t: d.task, statusId: d.over });
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp, { once: true });
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    // Подписка живёт, пока идёт нажатие; само состояние — в dragRef.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [drag !== null]);

  // Системная цепочка без активных задач (1.14.0) на доске не видна; системные цепочки свёрнуты только на обычной доске.
  const systemGroup = group && !f.automationId && !f.chainId;
  const columnsData = new Map((tasks.data?.columns ?? []).map((c) => [c.statusId, c]));
  const columnItems = (statusId: string): Task[] => [...(columnsData.get(statusId)?.items ?? []), ...(more[statusId]?.items ?? [])];
  const columnCursor = (statusId: string) => (more[statusId] ? more[statusId].cursor : columnsData.get(statusId)?.nextCursor ?? null);
  const fmt = (n: number) => n.toLocaleString('ru-RU');
  const submitQuick = (e: FormEvent) => { e.preventDefault(); create.mutate(); };

  // Подписи и варианты фильтров.
  const catCounts = new Map((meta?.categories ?? []).map((c) => [c.categoryId, c.count]));
  const sourceOpts: Option[] = (categories.data?.items ?? [])
    .filter((c) => !c.archived || catCounts.has(c.id) || f.sources.includes(c.id))
    .map((c) => ({ id: c.id, label: c.value, count: catCounts.get(c.id) ?? 0, muted: !catCounts.get(c.id) }));
  const peopleOpts: Option[] = (people.data?.items ?? []).map((x) => ({ id: x.id, label: x.id === me.id ? `${x.fullName} (я)` : x.fullName }));
  const chainOpts: Option[] = (chainList.data?.items ?? []).filter((c) => (c.status === 'open' && (f.scope === 'all' || (c.kind === 'system') === (f.scope === 'vulns' || f.scope === 'registers'))) || c.id === f.chainId).map((c) => ({ id: c.id, label: c.title }));
  const autoOpts: Option[] = (meta?.automations ?? []).map((a) => ({ id: a.automationId, label: a.label, count: a.count }));
  const prioOpts: Option[] = (priorities.data?.items ?? []).map((x) => ({ id: x.id, label: x.value }));
  const nameOf = (list: Option[], fallback: string) => (id: string) => list.find((o) => o.id === id)?.label ?? fallback;
  const names = {
    source: nameOf(sourceOpts, 'источник'), person: nameOf(peopleOpts, 'сотрудник'), chain: (id: string) => chainInfo.get(id)?.title ?? 'выбранная',
    automation: nameOf(autoOpts, 'правило'), priority: nameOf(prioOpts, 'приоритет'), status: (id: string) => cols.find((c) => c.id === id)?.value ?? 'статус',
    node: (id: string) => place?.nodeName?.(id) ?? 'выбранный',
  };
  const [saved, setSaved] = useState<SavedView[]>(() => loadViews(me.id));
  const [layout, setLayoutState] = useState<ListLayout>(() => loadLayout(me.id));
  const setLayout = (l: ListLayout) => { setLayoutState(l); saveLayout(me.id, l); };
  const [naming, setNaming] = useState<string | null>(null);
  const onSaveView = () => setNaming('');
  const commitView = (e: FormEvent) => {
    e.preventDefault();
    if (naming === null) return;
    try {
      setSaved(saveView(me.id, naming, f, mode, undefined, layout));
      toast(`Вид «${naming.trim()}» сохранён`);
      setNaming(null);
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Не удалось сохранить вид', 'error');
    }
  };
  const onApplyView = (v: SavedView) => {
    saveMode(v.mode);
    if (v.filters.scope === 'work') saveLast(me.id, v.filters);
    setSearch(v.filters.q);
    if (v.layout) setLayout(v.layout);
    setParams((pp) => { const n = writeFilters(pp, v.filters); n.set('mode', v.mode); return n; });
  };
  const onDeleteView = (v: SavedView) => setSaved(deleteView(me.id, v.id));

  const doneCol = cols.find((c) => c.systemKey === 'done');
  const doneDays = tasks.data?.doneDays ?? 0;
  const workloadRows = tasks.data?.workload ?? [];
  const autoChains = cols.flatMap((c) => columnsData.get(c.id)?.systemChains ?? []);
  const autoSummary = {
    chains: new Set(autoChains.map((x) => x.chain.id)).size,
    records: autoChains.reduce((s0, x) => s0 + x.count, 0),
    overdue: autoChains.reduce((s0, x) => s0 + x.overdue, 0),
  };
  const showAutoLane = mode === 'board' && systemGroup && !f.archived && autoSummary.chains > 0;
  const activeCol = phone ? (cols.find((c) => c.id === phoneCol) ?? cols.find((c) => (columnsData.get(c.id)?.total ?? 0) > 0) ?? cols[0])?.id : undefined;

  // ↑/↓ карточки: соседи по списку или по колонкам доски слева направо, сверху вниз.
  const navIds = mode === 'list' ? listIds : cols.flatMap((c) => sortColumn(columnItems(c.id)).map((t) => t.id));
  const navIndex = openId ? navIds.indexOf(openId) : -1;

  const workload = (
    <FilterPop label="Загрузка" active={false} testid="workload" wide>
      {(close) => (
        <div className="fpop-list" aria-label="Загрузка сотрудников">
          <div className="fpop-h">Загрузка сотрудников · открытые задачи</div>
          <div className="bars">
            {workloadRows.map((w) => {
              const max = Math.max(1, ...workloadRows.map((x) => x.count));
              return (
                <button key={w.userId ?? 'none'} type="button" className="bar bar-btn" title={`Показать задачи: ${w.fullName}`}
                  onClick={() => { setFilters({ ...f, assignees: [w.userId ?? 'none'] }); close(); }}>
                  <span className="t">{w.fullName}</span>
                  <span className="track"><span className="fill" style={{ width: `${(w.count / max) * 100}%` }} /></span>
                  <span className="n mono">{fmt(w.count)}</span>
                </button>
              );
            })}
            {tasks.isSuccess && workloadRows.length === 0 && <div className="hint">Открытых задач нет</div>}
          </div>
        </div>
      )}
    </FilterPop>
  );

  return (
    <>
      <div className="head">
        <div>
          {place ? place.title && <h1>{place.title}</h1> : <h1>Задачи</h1>}
          <p>
            {place?.intro ?? (f.scope === 'modules' ? 'Задачи, которые поставили письма, документы, доказательства и рассылки.' : 'Поручения, проекты и оперплан. Нажмите задачу, чтобы открыть её.')}
            {mode === 'board' && (canOverride ? ' Перетащите карточку в другую колонку, чтобы сменить статус.' : ' Статус меняется кнопками в карточке.')}
          </p>
        </div>
        <div className="row">
          <div className="seg" role="group" aria-label="Вид">
            <button type="button" aria-pressed={mode === 'list'} onClick={() => setMode('list')}>Список</button>
            <button type="button" aria-pressed={mode === 'board'} onClick={() => setMode('board')}>Доска</button>
          </div>
          {place?.actions}
          {!place && (
            <>
              <Link className="btn" to="/tasks/chains">Цепочки</Link>
              <button className="btn" type="button" onClick={() => setMailOpen(true)}>Задача из письма</button>
              <button className="btn primary" type="button" onClick={() => setNewOpen(true)}>+ Задача</button>
            </>
          )}
        </div>
      </div>
      {!place && (
        <>
          <div className="tabs task-tabs" role="tablist" aria-label="Разделы задач">
            {([['work', 'Задачи'], ['modules', 'Из разделов']] as const).map(([k, t]) => (
              <button key={k} type="button" role="tab" aria-selected={f.scope === k} onClick={() => { setSearch(''); setFilters({ ...EMPTY, scope: k }); }}>{t}</button>
            ))}
          </div>
          {SCOPE_NOTE[f.scope] && (
            <div className="note scope-note" role="status" data-testid="scope-note">
              {SCOPE_NOTE[f.scope]}. <button type="button" className="btn sm link" onClick={() => setFilters({ ...EMPTY, scope: 'work' })}>Только «Задачи»</button>
            </div>
          )}
          {scopes.data && f.scope !== 'all' && <OtherMine scope={f.scope} mine={scopes.data.mine} />}
        </>
      )}
      {place?.top?.((nodeId, automationId) => setFilters({ ...f, nodeId, automationId, chainId: '' }), { nodeId: f.nodeId, automationId: f.automationId })}

      <FilterBar f={f} set={setFilters} mode={mode} views={meta?.views} modules={meta?.modules} operPlan={!!scopes.data?.operPlanCategoryId} embedded={!!place} search={search} onSearch={setSearch}
        sources={sourceOpts} people={peopleOpts} chains={chainOpts} automations={autoOpts} priorities={prioOpts} names={names}
        saved={saved} onSaveView={onSaveView} onApplyView={onApplyView} onDeleteView={onDeleteView} archivedTotal={meta?.archivedTotal}
        extra={(
          <div className="fbar-x">
            {!(fixed === 'vulns' && mode === 'list') && <button type="button" className={`btn sm fbtn${group ? ' on' : ''}`} aria-pressed={group} onClick={toggleGroup}>Группировать по цепочкам</button>}
            {mode === 'board' && workload}
          </div>
        )} />

      {f.archived && (
        <div className="note arch-note">
          Показаны задачи в архиве: {fmt(meta?.views.all ?? 0)}. Откройте задачу, чтобы вернуть её. Чтобы выйти из архива, нажмите «Архив» ещё раз.
        </div>
      )}
      {f.view === 'overdue' && <div className="sr-only" data-testid="overdue-filter">Показаны только просроченные задачи</div>}

      {mode === 'list' ? (
        <TaskList filter={{ ...filter, status: f.status || undefined }} sort={f.sort} dir={f.dir} onSort={(sort, dir) => setFilters({ ...f, sort, dir })}
          openId={openId} onOpen={openTask} onOpenChain={(id) => setParam({ chain: id })} onFilterChain={(id) => setFilters({ ...f, chainId: id })}
          today={today} meId={me.id} canAssign={canAssign} canOverride={canOverride} canDelete={canDelete}
          onDelete={(ids) => setBulk({ action: 'delete', ids })}
          people={(people.data?.items ?? []).map((x) => ({ id: x.id, fullName: x.fullName }))} statuses={cols} onMeta={setListMeta} onRows={setListIds}
          layout={layout} onLayout={setLayout} canExport={me.permissions.includes('tasks.report')} />
      ) : (
        <>
          {tasks.isError && <div className="form-error">{tasks.error.message}</div>}
          {phone && (
            <div className="seg board-seg" role="group" aria-label="Колонка доски">
              {cols.map((c) => (
                <button key={c.id} type="button" aria-pressed={c.id === activeCol} onClick={() => setPhoneCol(c.id)}>
                  {c.value} <span className="count">{fmt(columnsData.get(c.id)?.total ?? 0)}</span>
                </button>
              ))}
            </div>
          )}
          <section className="lane" aria-label="Задачи">
            {showAutoLane && <h2 className="lane-h">Задачи</h2>}
            <div ref={boardRef} className={`board${drag?.moving ? ' is-dragging' : ''}${phone ? ' phone' : ''}`}>
              {cols.map((c) => {
                const col = columnsData.get(c.id);
                const items = sortColumn(columnItems(c.id));
                const cursor = columnCursor(c.id);
                const chainHere = new Map((col?.chainCounts ?? []).map((x) => [x.chainId, x.count]));
                const total = col?.total ?? 0;
                const isDone = c.id === doneCol?.id;
                // Пустая колонка — узкая полоса с названием и нулём (в обеих дорожках одинаково, колонки дорожек совпадают);
                // узкая полоса принимает карточку при перетаскивании (подсвечивается), раскладка под указателем не прыгает.
                const collapsed = tasks.isSuccess && total === 0 && !phone;
                if (phone && c.id !== activeCol) return null;
                const over = drag?.moving && drag.over === c.id && drag.task.status.id !== c.id;
                return (
                  <div key={c.id} className={`col${over ? ' over' : ''}${collapsed ? ' collapsed' : ''}`} data-status={c.id} aria-label={`Колонка «${c.value}»`}>
                    <div className="col-h">
                      <span>{c.value}</span>
                      <span className="mono" data-testid="col-total">{fmt(total)}</span>
                      {isDone && doneDays > 0 && !f.archived && <span className="hint col-period">· {doneDays} дн</span>}
                    </div>
                    {over && c.systemKey === 'review' && <div className="col-hint">Отпустите: задача уйдёт на проверку руководителю исполнителя</div>}
                    {!showAutoLane && systemGroup && (col?.systemChains ?? []).map((cell) => {
                      const key = `${cell.chain.id}:${c.id}`;
                      const isOpen = expanded.has(key);
                      const toggle = () => setExpanded((s0) => { const n = new Set(s0); if (n.has(key)) n.delete(key); else n.add(key); return n; });
                      return (
                        <SystemChainCard key={key} cell={cell} statusId={c.id} archived={f.archived} open={isOpen} onToggle={toggle} onOpenChain={() => setParam({ chain: cell.chain.id })}
                          renderTask={(t) => (
                            <Card key={t.id} t={t} today={today} archived={f.archived} drag={drag} canDrag={canOverride && !phone} onPointerDown={onPointerDown} onOpen={openTask}
                              onStep={onStep} picking={false} picked={false} onPick={() => undefined} selected={openId === t.id} />
                          )}
                          onTakeAll={onTakeAll} taking={takeAll.isPending} />
                      );
                    })}
                    {columnEntries(items, group, systemGroup).map((e) => {
                      const card = (t: Task, standalone = true) => (
                        <Card key={t.id} t={t} today={today} archived={f.archived} drag={drag} canDrag={canOverride && !phone} onPointerDown={onPointerDown} onOpen={openTask}
                          onStep={onStep} picking={false} picked={false} onPick={() => undefined} selected={openId === t.id} statusMenu={statusMenu}
                          onOpenChain={!standalone ? undefined : (id: string) => setParam({ chain: id })} />
                      );
                      if (e.kind === 'task') return card(e.t);
                      const key = `${e.chain.id}:${c.id}`;
                      const isOpen = expanded.has(key) || e.tasks.some((t) => t.id === openId);
                      const info = chainInfo.get(e.chain.id);
                      return (
                        <div key={key} className={`chain-group${isOpen ? ' open' : ''}`} data-chain={e.chain.title}>
                          <div className="chain-card">
                            <button type="button" className="cc-toggle" aria-expanded={isOpen}
                              aria-label={`Цепочка «${e.chain.title}»: ${isOpen ? 'свернуть' : 'показать задачи'} (${chainHere.get(e.chain.id) ?? e.tasks.length} в колонке)`}
                              onClick={() => setExpanded((s0) => { const n = new Set(s0); if (n.has(key)) n.delete(key); else n.add(key); return n; })}>
                              <span className="cc-t">{e.chain.title}</span>
                            </button>
                            <div className="cc-row">
                              <span className="cc-m">{info ? `${chainCounts(info.counts)} · ` : ''}здесь {chainHere.get(e.chain.id) ?? e.tasks.length}</span>
                              <button type="button" className="btn ghost sm" onClick={() => setParam({ chain: e.chain.id })}>Цепочка</button>
                            </div>
                          </div>
                          {isOpen && e.tasks.map((t) => card(t, false))}
                        </div>
                      );
                    })}
                    {cursor && (
                      <button type="button" className="btn ghost sm col-more" disabled={loadingMore === c.id} onClick={() => void loadMore(c.id, cursor)}>
                        {loadingMore === c.id ? 'Загрузка…' : `Показать ещё · показано ${fmt(items.length)} из ${fmt(Math.max(items.length, total - (col?.systemChains ?? []).reduce((s0, x) => s0 + x.count, 0)))}`}
                      </button>
                    )}
                    {tasks.isSuccess && total === 0 && (
                      <div className="col-empty">{f.archived ? 'В архиве таких задач нет' : canOverride ? 'Перетащите сюда карточку' : 'Задач в этой колонке нет'}</div>
                    )}
                    {isDone && doneDays > 0 && !f.archived && (
                      <button type="button" className="btn sm link col-all" onClick={() => {
                        saveMode('list');
                        setParams((pp) => { const n = writeFilters(pp, { ...f, status: c.id, sort: 'created', dir: 'desc' }); n.set('mode', 'list'); return n; });
                      }}>Все выполненные →</button>
                    )}
                  </div>
                );
              })}
            </div>
          </section>
          {showAutoLane && (
            <section className={`lane lane-auto${autoOpen ? '' : ' closed'}`} aria-label="Автозадачи реестров" data-testid="auto-lane">
              <button type="button" className="lane-h lane-toggle" aria-expanded={autoOpen} onClick={toggleAuto}>
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true"><path d={autoOpen ? 'M6 9l6 6 6-6' : 'M9 6l6 6-6 6'} /></svg>
                Автозадачи реестров
                <span className="hint">{fmt(autoSummary.chains)} {autoSummary.chains === 1 ? 'цепочка' : 'цепочек'} · {fmt(autoSummary.records)} задач{autoSummary.overdue ? ` · ${fmt(autoSummary.overdue)} просрочено` : ''}</span>
              </button>
              {autoOpen && (
                <div className={`board board-auto${phone ? ' phone' : ''}`}>
                  {cols.map((c) => {
                    const cells = columnsData.get(c.id)?.systemChains ?? [];
                    const empty = (columnsData.get(c.id)?.total ?? 0) === 0;
                    if (phone && c.id !== activeCol) return null;
                    return (
                      <div key={c.id} className={`acol${empty ? ' collapsed' : ''}`} data-status={c.id} aria-label={`Автозадачи: «${c.value}»`}>
                        {cells.map((cell) => {
                          const key = `${cell.chain.id}:${c.id}`;
                          const isOpen = expanded.has(key);
                          const toggle = () => setExpanded((s0) => { const n = new Set(s0); if (n.has(key)) n.delete(key); else n.add(key); return n; });
                          return (
                            <SystemChainCard key={key} cell={cell} statusId={c.id} archived={f.archived} open={isOpen} onToggle={toggle} onOpenChain={() => setParam({ chain: cell.chain.id })}
                              renderTask={(t) => (
                                <Card key={t.id} t={t} today={today} archived={f.archived} drag={drag} canDrag={canOverride && !phone} onPointerDown={onPointerDown} onOpen={openTask}
                                  onStep={onStep} picking={false} picked={false} onPick={() => undefined} selected={openId === t.id} />
                              )}
                              onTakeAll={onTakeAll} taking={takeAll.isPending} />
                          );
                        })}
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          )}
        </>
      )}
      {drag?.moving && (
        <Overlay>
          <div className="drag-ghost" style={{ left: drag.rect.left, top: drag.rect.top, width: drag.rect.width, transform: `translate(${drag.dx}px, ${drag.dy}px) rotate(1.5deg)` }}>
            <Card t={drag.task} today={today} archived={false} drag={null} canDrag={false} onPointerDown={() => undefined} onOpen={() => undefined}
              onStep={() => undefined} picking={false} picked={false} onPick={() => undefined} ghost />
          </div>
        </Overlay>
      )}
      {openChain && !openId && (
        <ChainPanel key={openChain} id={openChain} onClose={() => setParam({ chain: null })} onOpenTask={(id) => setParam({ chain: null, task: id })} />
      )}
      {openId && <TaskDrawer key={openId} id={openId} canDelete={canDelete} onClose={() => setParam({ task: null })} onOpenTask={openTask} modeless={mode === 'list'}
        onPrev={navIndex > 0 ? () => openTask(navIds[navIndex - 1] as string) : undefined}
        onNext={navIndex >= 0 && navIndex < navIds.length - 1 ? () => openTask(navIds[navIndex + 1] as string) : undefined}
        returnFocus={() => document.querySelector<HTMLElement>(`[data-task="${CSS.escape(openId)}"]`)} />}
      {bulk && <TaskBulkDialog action={bulk.action} ids={bulk.ids} onClose={() => setBulk(null)} onDone={() => setBulk(null)} />}
      {mailOpen && <MailDrawer meId={me.id} canAssign={canAssign} onClose={() => setMailOpen(false)} onCreated={(id) => { setMailOpen(false); openTask(id); }} />}
      {newOpen && (
        <Overlay>
          <div className="backdrop" role="presentation" onMouseDown={(e) => { if (e.target === e.currentTarget && !create.isPending) setNewOpen(false); }}>
            <div className="modal panel new-task" role="dialog" aria-modal="true" aria-labelledby="nt-title"
              onKeyDown={(e) => { if (e.key === 'Escape') setNewOpen(false); }}>
              <h2 id="nt-title">Новая задача</h2>
              <form className="quick" onSubmit={submitQuick} aria-label="Быстрая задача" onPaste={quickFiles.onPaste}>
                <input ref={quickTitle} className="inp" required maxLength={300} placeholder="Например: Проверить права в АБС после увольнения" value={quick.title}
                  onChange={(e) => setQuick({ ...quick, title: e.target.value })} aria-label="Новая задача" />
                <Select className="inp" value={quickCategory} onChange={(e) => setQuick({ ...quick, categoryId: e.target.value })} aria-label="Категория">
                  {quickCategories.map((c) => <option key={c.id} value={c.id}>{c.value}</option>)}
                </Select>
                <Select className="inp" value={quick.assigneeId} onChange={(e) => setQuick({ ...quick, assigneeId: e.target.value })} aria-label="Ответственный"
                  title={canAssign ? undefined : 'Поставить задачу другому может пользователь с правом «Задачи: постановка другим»'}>
                  <option value="">— не назначен</option>
                  {canAssign
                    ? people.data?.items.map((x) => <option key={x.id} value={x.id}>{x.fullName}</option>)
                    : <option value={me.id}>{me.fullName} (я)</option>}
                </Select>
                <input className="inp" type="date" value={quick.dueDate} onChange={(e) => setQuick({ ...quick, dueDate: e.target.value })} aria-label="Срок" />
                <ChainSuggest title={quick.title} choice={quickChain} onPick={setQuickChain} />
                {quickFiles.element('Приложить файлы')}
                {quickFiles.tooMany && <div className="form-error" role="alert">Сразу можно приложить до 10 файлов. Остальные добавьте в карточке.</div>}
                <div className="row end">
                  <button className="btn" type="button" onClick={() => setNewOpen(false)} disabled={create.isPending}>Отмена</button>
                  <button className="btn primary" type="submit" disabled={create.isPending || !quickCategory || quickFiles.busy || quickFiles.tooMany}>Назначить</button>
                </div>
              </form>
            </div>
          </div>
        </Overlay>
      )}
      {naming !== null && (
        <Overlay>
          <div className="backdrop" role="presentation">
            <form className="modal panel" role="dialog" aria-modal="true" aria-labelledby="sv-title" onSubmit={commitView}
              onKeyDown={(e) => { if (e.key === 'Escape') setNaming(null); }}>
              <h2 id="sv-title">Сохранить как вид</h2>
              <p className="hint">Фильтры, сортировка и {mode === 'board' ? 'доска' : 'список'} — под этим названием в «Видах». Видно только вам.</p>
              <input className="inp" autoFocus required maxLength={60} aria-label="Название вида" placeholder="Например: Мои просроченные" value={naming} onChange={(e) => setNaming(e.target.value)} />
              <div className="row end mt12">
                <button className="btn" type="button" onClick={() => setNaming(null)}>Отмена</button>
                <button className="btn primary" type="submit" disabled={!naming.trim()}>Сохранить</button>
              </div>
            </form>
          </div>
        </Overlay>
      )}
      {pendingMove && (
        <Overlay>
          <div className="backdrop" role="presentation">
            <form className="modal panel" role="dialog" aria-modal="true" aria-labelledby="mv-title"
              onSubmit={(e) => { e.preventDefault(); move.mutate({ t: pendingMove.t, statusId: pendingMove.statusId, comment: pendingMove.comment, inDialog: true }); }}>
              <h2 id="mv-title">Комментарий к переходу</h2>
              <p className="hint">
                «{pendingMove.t.title}»: {pendingMove.t.status.value} → {cols.find((c) => c.id === pendingMove.statusId)?.value}. Для этой колонки комментарий обязателен.
              </p>
              <textarea className="inp" required maxLength={4000} autoFocus aria-label="Комментарий к переходу" value={pendingMove.comment}
                onChange={(e) => setPendingMove({ ...pendingMove, comment: e.target.value })} />
              {moveError && <div className="form-error mt12" role="alert" data-testid="move-error">{moveError}</div>}
              <div className="row end mt12">
                <button className="btn" type="button" onClick={() => setPendingMove(null)} disabled={move.isPending}>Отмена</button>
                <button className="btn primary" type="submit" disabled={move.isPending || !pendingMove.comment.trim()}>Перенести</button>
              </div>
            </form>
          </div>
        </Overlay>
      )}
    </>
  );
}
