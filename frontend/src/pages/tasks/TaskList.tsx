import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState } from 'react';
import { tasksApi, tkeys, BULK_MAX, type BoardFilter, type BulkAction, type BulkResult, type Task, type TaskListPage, type TaskRef } from '../../api/tasks';
import { useHotkey } from '../../components/hotkeys';
import { Overlay } from '../../components/Overlay';
import { Select } from '../../components/Select';
import { useToast } from '../../components/Toast';
import { dueLabel, initials } from './logic';
import type { SortKey } from './filters';

const PAGE = 50;
const FLASH_MS = 1200;

export interface Person { id: string; fullName: string }
interface Props {
  filter: BoardFilter;
  sort: SortKey;
  dir: 'asc' | 'desc';
  onSort: (sort: SortKey, dir: 'asc' | 'desc') => void;
  openId: string | null;
  onOpen: (id: string) => void;
  onOpenChain: (chainId: string) => void;
  onFilterChain: (chainId: string) => void;
  today: string;
  meId: string;
  canAssign: boolean;
  canOverride: boolean;
  /** «Удалить» — право tasks.delete, окно удаления прежнее (TaskBulkDialog). */
  canDelete: boolean;
  onDelete: (ids: string[]) => void;
  people: Person[];
  statuses: { id: string; value: string }[];
  /** Ответ первой страницы — родителю: числа видов, источников, правил. */
  onMeta: (p: TaskListPage | undefined) => void;
  /** Порядок загруженных строк — для ↑/↓ в карточке (1.16.0). */
  onRows?: (ids: string[]) => void;
}

/** Что сделать с выбранными — окно перед применением. */
/** С какого числа задач массовое действие подтверждается вводом числа. */
export const CONFIRM_TYPE = 50;
type Pending = { action: BulkAction; refs: TaskRef[]; label: string; body: Parameters<typeof tasksApi.bulk>[2] };

const ACTION_DONE: Record<BulkAction, string> = {
  take: 'Взято', assign: 'Назначено', status: 'Статус изменён', due: 'Срок изменён', priority: 'Приоритет изменён', archive: 'В архиве', restore: 'Возвращено',
};

/**
 * Список задач (1.16.0, п. 6.4): таблица с порциями по курсору и сортировкой на сервере, выбор и массовые действия
 * (до 500), строки системных цепочек с полосой сроков при группировке. Клавиатура: J/K — по строкам, Enter — открыть,
 * X — выбрать, Esc — снять выбор.
 */
export function TaskList(p: Props) {
  const qc = useQueryClient();
  const toast = useToast();
  const q = useInfiniteQuery({
    queryKey: tkeys.taskList(p.filter, p.sort, p.dir),
    queryFn: ({ pageParam }) => tasksApi.taskList(p.filter, p.sort, p.dir, pageParam, PAGE),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
  const first = q.data?.pages[0];
  const { onMeta } = p;
  useEffect(() => onMeta(first), [first, onMeta]);
  const rows = useMemo(() => q.data?.pages.flatMap((pg) => pg.items) ?? [], [q.data]);
  const { onRows } = p;
  useEffect(() => onRows?.(rows.map((r) => r.id)), [rows, onRows]);
  const chains = first?.systemChains ?? [];
  const rowsTotal = first?.rowsTotal ?? 0;

  // Выбор: id → версия (действие уходит с версией, как одиночное).
  const [picked, setPicked] = useState<Map<string, number>>(new Map());
  const filterKey = JSON.stringify([p.filter, p.sort, p.dir]);
  useEffect(() => setPicked(new Map()), [filterKey]);
  const togglePick = (t: Task) => setPicked((m) => { const n = new Map(m); if (n.has(t.id)) n.delete(t.id); else n.set(t.id, t.version); return n; });
  const allOnPage = rows.length > 0 && rows.every((t) => picked.has(t.id));
  const pickPage = () => setPicked((m) => { const n = new Map(m); if (allOnPage) rows.forEach((t) => n.delete(t.id)); else rows.forEach((t) => n.set(t.id, t.version)); return n; });
  const [pickingAll, setPickingAll] = useState(false);
  const pickAll = async () => {
    setPickingAll(true);
    try {
      const n = new Map<string, number>();
      let cursor: string | undefined;
      do {
        const pg = await tasksApi.taskList(p.filter, p.sort, p.dir, cursor, 200);
        for (const t of pg.items) if (n.size < BULK_MAX) n.set(t.id, t.version);
        cursor = pg.nextCursor ?? undefined;
      } while (cursor && n.size < BULK_MAX);
      setPicked(n);
      if (rowsTotal > BULK_MAX) toast(`Выбраны первые ${BULK_MAX} — больше за одно действие нельзя`, 'warn');
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Не удалось выбрать задачи', 'error');
    } finally {
      setPickingAll(false);
    }
  };

  // Клавиатура: курсор строки.
  const [cur, setCur] = useState(-1);
  const body = useRef<HTMLTableSectionElement>(null);
  const focusRow = (i: number) => {
    const next = Math.max(0, Math.min(rows.length - 1, i));
    setCur(next);
    (body.current?.querySelectorAll<HTMLTableRowElement>('tr[data-task]')[next])?.focus();
  };
  // Открыта задача — J/K листают задачи в панели (она без затемнения), курсор — от открытой строки.
  const at = p.openId ? rows.findIndex((r) => r.id === p.openId) : -1;
  const step = (d: number) => {
    const from = at >= 0 ? at : cur;
    const i = Math.max(0, Math.min(rows.length - 1, from + d));
    focusRow(i);
    const t = rows[i];
    if (at >= 0 && t && t.id !== p.openId) p.onOpen(t.id);
  };
  useHotkey('j', () => step(1), { enabled: rows.length > 0 });
  useHotkey('k', () => step(-1), { enabled: rows.length > 0 });
  useHotkey('x', () => { const t = rows[cur]; if (t) togglePick(t); }, { enabled: cur >= 0 });
  useHotkey('Escape', () => setPicked(new Map()), { enabled: picked.size > 0 });

  // Массовое действие: окно подтверждения → итог; «Отменить» — обратным действием по «было».
  const [pending, setPending] = useState<Pending | null>(null);
  const [form, setForm] = useState({ assigneeId: p.meId, statusId: '', dueDate: '', comment: '' });
  const [result, setResult] = useState<{ label: string; r: BulkResult } | null>(null);
  const [running, setRunning] = useState(false);
  /** Больше CONFIRM_TYPE задач — подтверждение вводом числа (задание п. 7). */
  const [typed, setTyped] = useState('');
  const confirmRef = useRef<HTMLFormElement>(null);
  useEffect(() => {
    setTyped('');
    if (pending) window.setTimeout(() => confirmRef.current?.querySelector<HTMLElement>('input, select, textarea, button[type=submit]')?.focus(), 0);
  }, [pending]);
  const mustType = !!pending && pending.refs.length > CONFIRM_TYPE;
  const typedOk = !mustType || Number(typed.replace(/\s/g, '')) === pending?.refs.length;
  const [flash, setFlash] = useState<ReadonlySet<string>>(new Set());
  const refs = (): TaskRef[] => [...picked].map(([id, version]) => ({ id, version }));
  const ask = (action: BulkAction, label: string) => setPending({ action, refs: refs(), label, body: {} });

  const undoOf = (action: BulkAction, r: BulkResult) => {
    const done = r.results.filter((x) => x.ok && x.task && x.before);
    if (!done.length || action === 'take' || action === 'status') return undefined;
    if (action === 'archive' || action === 'restore') {
      const back: BulkAction = action === 'archive' ? 'restore' : 'archive';
      return () => run(back, done.map((x) => ({ id: x.id, version: x.task?.version ?? 0 })), {}, 'Отмена', false);
    }
    // Разные «было» — отдельным действием на каждое значение.
    const field = action === 'assign' ? 'assigneeId' : action === 'due' ? 'dueDate' : 'priorityId';
    const groups = new Map<string, TaskRef[]>();
    for (const x of done) {
      const v = String(x.before?.[field] ?? '');
      groups.set(v, [...(groups.get(v) ?? []), { id: x.id, version: x.task?.version ?? 0 }]);
    }
    return async () => {
      for (const [v, list] of groups) await run(action, list, { [field]: v || null }, 'Отмена', false);
    };
  };

  async function run(action: BulkAction, list: TaskRef[], extra: Parameters<typeof tasksApi.bulk>[2], label: string, withUndo = true) {
    setRunning(true);
    try {
      const r = await tasksApi.bulk(action, list, extra);
      await qc.invalidateQueries({ queryKey: tkeys.all });
      setPicked(new Map());
      setFlash(new Set(r.results.filter((x) => x.ok).map((x) => x.id)));
      window.setTimeout(() => setFlash(new Set()), FLASH_MS);
      if (r.failed) setResult({ label, r });
      const text = `${ACTION_DONE[action]}: ${r.done} из ${list.length}${r.failed ? ` · не изменено: ${r.failed}` : ''}`;
      toast(text, r.failed ? 'warn' : 'ok', withUndo ? { undo: undoOf(action, r) } : undefined);
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Не удалось выполнить действие', 'error');
    } finally {
      setRunning(false);
      setPending(null);
    }
  }

  const sortBtn = (key: SortKey, label: string) => {
    const on = p.sort === key;
    return (
      <button type="button" className={`th-sort${on ? ' on' : ''}`} aria-label={`Сортировать: ${label}`}
        onClick={() => p.onSort(key, on && p.dir === 'asc' ? 'desc' : 'asc')}>
        {label}{on && <span aria-hidden="true">{p.dir === 'asc' ? ' ↑' : ' ↓'}</span>}
      </button>
    );
  };
  const ariaSort = (key: SortKey) => (p.sort === key ? (p.dir === 'asc' ? 'ascending' : 'descending') : undefined);
  const fmt = (n: number) => n.toLocaleString('ru-RU');

  return (
    <div className="tlist" data-testid="task-list">
      {picked.size > 0 && (
        <div className="bulk-bar tl-bulk" role="toolbar" aria-label="Действия с выбранными задачами">
          <b>Выбрано: {fmt(picked.size)}</b>
          <button className="btn sm" type="button" disabled={running} onClick={() => ask('take', 'Взять себе')}>Взять себе</button>
          {p.canAssign && <button className="btn sm" type="button" disabled={running} onClick={() => ask('assign', 'Назначить')}>Назначить…</button>}
          {p.canOverride && <button className="btn sm" type="button" disabled={running} onClick={() => ask('status', 'Сменить статус')}>Статус…</button>}
          <button className="btn sm" type="button" disabled={running} onClick={() => ask('due', 'Сменить срок')}>Срок…</button>
          {!p.filter.archived
            ? <button className="btn sm" type="button" disabled={running} onClick={() => ask('archive', 'В архив')}>В архив</button>
            : <button className="btn sm" type="button" disabled={running} onClick={() => ask('restore', 'Вернуть из архива')}>Вернуть</button>}
          {p.canDelete && <button className="btn sm danger-t" type="button" disabled={running} onClick={() => p.onDelete([...picked.keys()])}>Удалить…</button>}
          <button className="btn ghost sm" type="button" aria-label="Снять выбор (Esc)" onClick={() => setPicked(new Map())}>×</button>
        </div>
      )}
      {allOnPage && rowsTotal > rows.length && (
        <div className="banner blue tl-banner" role="status">
          Выбраны {fmt(picked.size)} на этой странице.
          <button type="button" className="btn sm link" disabled={pickingAll} onClick={() => void pickAll()}>
            {pickingAll ? 'Выбираю…' : `Выбрать все ${fmt(Math.min(rowsTotal, BULK_MAX))} по фильтру`}
          </button>
          {rowsTotal > BULK_MAX && <span className="hint">не больше {BULK_MAX} за действие</span>}
        </div>
      )}

      {chains.length > 0 && (
        <ul className="tl-chains" aria-label="Автозадачи реестров">
          {chains.map((c) => {
            const sum = c.overdue + c.soon + c.later || 1;
            return (
              <li key={c.chain.id} className="tl-chain" data-chain={c.chain.title}>
                <button type="button" className="tl-chain-t" onClick={() => p.onFilterChain(c.chain.id)} title="Показать задачи цепочки">{c.chain.title}</button>
                <span className="hint">{fmt(c.open)} открыто{c.unassigned ? ` · ${fmt(c.unassigned)} не назначено` : ''}</span>
                <span className="tl-chain-bar" aria-label={`Просрочено ${c.overdue}, до 7 дней ${c.soon}, позже ${c.later}`}>
                  <span className="today-bar">
                    <span className="od" style={{ width: `${(c.overdue / sum) * 100}%` }} />
                    <span className="sn" style={{ width: `${(c.soon / sum) * 100}%` }} />
                    <span className="lt" style={{ width: `${(c.later / sum) * 100}%` }} />
                  </span>
                  <span className="mono"><b className={c.overdue ? 'tone-crit' : ''}>{fmt(c.overdue)}</b> · {fmt(c.soon)} · {fmt(c.later)}</span>
                </span>
                <button type="button" className="btn ghost sm" onClick={() => p.onOpenChain(c.chain.id)}>Цепочка</button>
              </li>
            );
          })}
        </ul>
      )}

      <div className="panel tl-wrap">
        <table className="tl">
          <thead>
            <tr>
              <th scope="col" className="tl-ck"><input type="checkbox" aria-label="Выбрать задачи на странице" checked={allOnPage} disabled={!rows.length} onChange={pickPage} /></th>
              <th scope="col" className="tl-n" aria-sort={ariaSort('number')}>{sortBtn('number', '№')}</th>
              <th scope="col" aria-sort={ariaSort('source')}>Задача <span className="th-sub">{sortBtn('source', 'источник')}</span></th>
              <th scope="col" className="tl-who" aria-sort={ariaSort('assignee')}>{sortBtn('assignee', 'Исполнитель')}</th>
              <th scope="col" className="tl-st" aria-sort={ariaSort('status')}>{sortBtn('status', 'Статус')}</th>
              <th scope="col" className="tl-due" aria-sort={ariaSort('due')}>{sortBtn('due', 'Срок')}</th>
            </tr>
          </thead>
          <tbody ref={body}>
            {q.isPending && [0, 1, 2, 3, 4].map((i) => <tr key={i}><td colSpan={6}><span className="skel" /></td></tr>)}
            {rows.map((t, i) => {
              const due = dueLabel(t, p.today);
              const sel = picked.has(t.id);
              return (
                <tr key={t.id} data-task={t.id} tabIndex={0} aria-selected={sel} aria-current={p.openId === t.id ? 'true' : undefined}
                  className={`${sel ? 'sel' : ''}${flash.has(t.id) ? ' flash' : ''}`}
                  onFocus={() => setCur(i)}
                  onKeyDown={(e) => { if (e.key === 'Enter' && e.target === e.currentTarget) p.onOpen(t.id); }}
                  onClick={(e) => { if ((e.target as HTMLElement).closest('input,button,a')) return; p.onOpen(t.id); }}>
                  <td className="tl-ck"><input type="checkbox" aria-label={`Выбрать задачу #${t.number}`} checked={sel} onChange={() => togglePick(t)} /></td>
                  <td className="tl-n mono">{t.number}</td>
                  <td className="tl-t">
                    <span className="tl-title">{t.title}</span>
                    <span className="tl-sub">
                      {t.category.value}
                      {t.chain && <> · <button type="button" className="tl-link" onClick={() => p.onOpenChain(t.chain?.id ?? '')}>{t.chain.title}</button></>}
                      {t.commentCount > 0 && <> · комментариев {t.commentCount}</>}
                    </span>
                  </td>
                  <td className="tl-who">
                    {t.assignee
                      ? <span className="tl-person"><span className="avatar sm" aria-hidden="true">{initials(t.assignee.fullName)}</span><span className="tl-name">{t.assignee.fullName}</span></span>
                      : <span className="tl-person"><span className="avatar sm ghost" aria-hidden="true">?</span><span className="hint">не назначена</span></span>}
                  </td>
                  <td className="tl-st"><span className="chip">{t.status.value}</span></td>
                  <td className={`tl-due mono${due.late ? ' late' : ''}`}>{due.text}</td>
                </tr>
              );
            })}
            {q.isSuccess && rows.length === 0 && (
              <tr><td colSpan={6}><div className="empty" data-testid="list-empty">{p.filter.archived ? 'В архиве таких задач нет' : 'Задач по этим фильтрам нет'}</div></td></tr>
            )}
          </tbody>
        </table>
        {q.isError && <div className="banner red">{q.error.message}</div>}
        <div className="tl-foot">
          <span className="hint" data-testid="list-count">Показано {fmt(rows.length)} из {fmt(rowsTotal)}</span>
          {q.hasNextPage && (
            <button type="button" className="btn sm" disabled={q.isFetchingNextPage} onClick={() => void q.fetchNextPage()}>
              {q.isFetchingNextPage ? 'Загрузка…' : 'Показать ещё'}
            </button>
          )}
        </div>
      </div>

      {pending && (
        <Overlay>
          <div className="backdrop" role="presentation">
            <form ref={confirmRef} className="modal panel" role="dialog" aria-modal="true" aria-labelledby="bulk-title"
              onKeyDown={(e) => { if (e.key === 'Escape' && !running) { e.preventDefault(); setPending(null); } }}
              onSubmit={(e) => {
                e.preventDefault();
                if (!typedOk) return;
                const extra = pending.action === 'assign' ? { assigneeId: form.assigneeId || null }
                  : pending.action === 'status' ? { statusId: form.statusId, ...(form.comment.trim() ? { comment: form.comment.trim() } : {}) }
                  : pending.action === 'due' ? { dueDate: form.dueDate || null } : {};
                void run(pending.action, pending.refs, extra, pending.label);
              }}>
              <h2 id="bulk-title">{pending.label}: изменить {fmt(pending.refs.length)} {pending.refs.length === 1 ? 'задачу' : 'задач'}?</h2>
              <p className="hint">Каждая задача проверяется как при одиночном действии. Что нельзя изменить, останется как есть — покажу причину.</p>
              {pending.action === 'assign' && (
                <Select className="inp" aria-label="Исполнитель" value={form.assigneeId} onChange={(e) => setForm({ ...form, assigneeId: e.target.value })}>
                  <option value="">— снять исполнителя</option>
                  {p.people.map((x) => <option key={x.id} value={x.id}>{x.fullName}</option>)}
                </Select>
              )}
              {pending.action === 'status' && (
                <>
                  <Select className="inp" aria-label="Статус" value={form.statusId} onChange={(e) => setForm({ ...form, statusId: e.target.value })}>
                    <option value="">— выберите статус</option>
                    {p.statuses.map((x) => <option key={x.id} value={x.id}>{x.value}</option>)}
                  </Select>
                  <textarea className="inp mt12" maxLength={4000} placeholder="Комментарий к переходу (где колонка требует)" aria-label="Комментарий к переходу" value={form.comment}
                    onChange={(e) => setForm({ ...form, comment: e.target.value })} />
                </>
              )}
              {pending.action === 'due' && (
                <input className="inp" type="date" aria-label="Новый срок" value={form.dueDate} onChange={(e) => setForm({ ...form, dueDate: e.target.value })} />
              )}
              {mustType && (
                <label className="field mt12">
                  <span>Чтобы подтвердить, введите число задач: {pending.refs.length}</span>
                  <input className="inp" inputMode="numeric" autoComplete="off" aria-label="Число задач для подтверждения" value={typed} onChange={(e) => setTyped(e.target.value)} />
                </label>
              )}
              <div className="row end mt12">
                <button className="btn" type="button" onClick={() => setPending(null)} disabled={running}>Отмена</button>
                <button className="btn primary" type="submit" disabled={running || !typedOk || (pending.action === 'status' && !form.statusId)}>
                  {running ? 'Применяю…' : `Изменить ${fmt(pending.refs.length)}`}
                </button>
              </div>
            </form>
          </div>
        </Overlay>
      )}

      {result && (
        <Overlay>
          <div className="backdrop" role="presentation">
            <div className="modal panel" role="dialog" aria-modal="true" aria-labelledby="bulk-res">
              <h2 id="bulk-res">{result.label}: изменено {fmt(result.r.done)}, не изменено {fmt(result.r.failed)}</h2>
              <ul className="bulk-fail" data-testid="bulk-failures">
                {result.r.results.filter((x) => !x.ok).slice(0, 100).map((x) => (
                  <li key={x.id}><span className="mono">#{x.number ?? '—'}</span> {x.error?.message}</li>
                ))}
              </ul>
              {result.r.failed > 100 && <p className="hint">И ещё {fmt(result.r.failed - 100)}.</p>}
              <div className="row end mt12"><button className="btn primary" type="button" autoFocus onClick={() => setResult(null)}>Понятно</button></div>
            </div>
          </div>
        </Overlay>
      )}
    </div>
  );
}
