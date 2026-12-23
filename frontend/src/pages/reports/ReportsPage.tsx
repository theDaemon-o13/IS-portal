// «Отчёты» (1.18.0, ADR-0059): хранимые отчёты и «По задачам». Портал ничего не отправляет. Что видно — решает backend:
// отчёты аудита и регулятору без доступа не попадают ни в список, ни в числа.
import { keepPreviousData, useInfiniteQuery } from '@tanstack/react-query';
import { useCallback, useEffect, useState } from 'react';
import { Navigate, NavLink, useOutletContext, useSearchParams } from 'react-router-dom';
import type { Me } from '../../api/client';
import { reportsApi, repKeys } from '../../api/reports';
import { ChipScroller } from '../../components/ChipScroller';
import { Select } from '../../components/Select';
import { formatDateTime } from '../settings/logic';
import { canSeeReports, canSeeTaskStats, hasFilters, parseQuery, periodText, REPORT_TYPES, STATUS_TONE } from './logic';
import { ReportDrawer } from './ReportDrawer';
import { ReportForm } from './ReportForm';

/** Вкладки раздела: видна только та часть, на которую есть право; одна — вкладок нет. */
export function ReportTabs({ me }: { me: Me }) {
  if (!canSeeReports(me.permissions) || !canSeeTaskStats(me.permissions)) return null;
  return (
    <nav className="tabs page-tabs" aria-label="Разделы отчётов">
      <NavLink to="/reports" end className="rep-tab">Отчёты</NavLink>
      <NavLink to="/reports/tasks" className="rep-tab">По задачам</NavLink>
    </nav>
  );
}

export function ReportsPage() {
  const me = useOutletContext<Me>();
  return canSeeReports(me.permissions) ? <List me={me} /> : <Navigate to="/reports/tasks" replace />;
}

function List({ me }: { me: Me }) {
  const [params, setParams] = useSearchParams();
  const f = parseQuery(params);
  const open = params.get('report');
  const [search, setSearch] = useState(f.q ?? '');
  const [creating, setCreating] = useState(false);
  const set = useCallback((patch: Record<string, string | null>, replace = true) => setParams((p) => {
    const n = new URLSearchParams(p);
    for (const [k, v] of Object.entries(patch)) if (v) n.set(k, v); else n.delete(k);
    return n;
  }, { replace, preventScrollReset: true }), [setParams]);
  // Поиск — с паузой: запрос не на каждую букву.
  const q = f.q ?? '';
  useEffect(() => {
    if (search.trim() === q) return undefined;
    const t = window.setTimeout(() => set({ q: search.trim() || null }), 300);
    return () => window.clearTimeout(t);
  }, [search, q, set]);
  const list = useInfiniteQuery({
    queryKey: repKeys.list(f), queryFn: ({ pageParam }) => reportsApi.list(f, pageParam), initialPageParam: undefined as string | undefined,
    getNextPageParam: (p) => p.nextCursor ?? undefined, placeholderData: keepPreviousData,
  });
  const first = list.data?.pages[0];
  const items = list.data?.pages.flatMap((p) => p.items) ?? [];
  const count = (t: string) => first?.counts.find((c) => c.type === t)?.count ?? 0;
  const canCreate = me.permissions.includes('reports.manage') || me.permissions.includes('reports.soc');
  const openReport = (id: string | null) => set({ report: id }, false);
  return (
    <>
      <div className="head">
        <div><h1>Отчёты</h1><p>Отчёты смен SOC, квартальные, аудита, по рискам и регулятору: файлы, письма и версии в одном месте.</p></div>
        {canCreate && <div className="row"><button className="btn primary" type="button" onClick={() => setCreating(true)}>+ Отчёт</button></div>}
      </div>
      <ReportTabs me={me} />
      <div className="row docs-bar">
        <ChipScroller label="Тип отчёта" className="toolbar-grow">
          <button type="button" aria-pressed={!f.type} onClick={() => set({ type: null })}>Все <span className="mono">{first?.counts.reduce((s, c) => s + c.count, 0) ?? 0}</span></button>
          {REPORT_TYPES.filter((t) => count(t.key) > 0 || f.type === t.key).map((t) => (
            <button key={t.key} type="button" data-type={t.key} aria-pressed={f.type === t.key} onClick={() => set({ type: t.key })}>{t.label} <span className="mono">{count(t.key)}</span></button>
          ))}
          <button type="button" className="arch-btn" aria-pressed={!!f.archived} onClick={() => set({ archived: f.archived ? null : '1' })}>Архив</button>
        </ChipScroller>
        <input className="inp docs-search" type="search" maxLength={200} placeholder="Поиск: номер, название, письмо" aria-label="Поиск отчётов" value={search} onChange={(e) => setSearch(e.target.value)} />
      </div>
      <div className="st-filters">
        <Select className="inp" aria-label="Статус" value={f.status ?? ''} onChange={(e) => set({ status: e.target.value })}>
          <option value="">Любой статус</option><option value="draft">Черновики</option><option value="final">Готовые</option>
        </Select>
        <Select className="inp" aria-label="Автор" value={f.authorId ?? ''} onChange={(e) => set({ author: e.target.value })}>
          <option value="">Все авторы</option>
          {first?.authors.map((a) => <option key={a.id} value={a.id}>{a.fullName}</option>)}
        </Select>
        <label className="st-f">Период с<input className="inp" type="date" max={f.to} value={f.from ?? ''} onChange={(e) => set({ from: e.target.value })} aria-label="Период с" /></label>
        <label className="st-f">по<input className="inp" type="date" min={f.from} value={f.to ?? ''} onChange={(e) => set({ to: e.target.value })} aria-label="Период по" /></label>
        {hasFilters(f) && <button type="button" className="btn sm link" onClick={() => { setSearch(''); set({ type: null, status: null, author: null, from: null, to: null, q: null, archived: null }); }}>Сбросить</button>}
      </div>
      {list.isError && <div className="form-error" role="alert">{list.error.message}</div>}
      <section className="panel" aria-label="Список отчётов">
        <div className="panel-h"><h3>{f.archived ? 'Архив' : 'Список'}</h3><span className="hint" data-testid="reports-total">{first?.total ?? 0}</span></div>
        <div className="tbl-wrap">
          <table className="rep-tbl">
            <thead><tr><th scope="col">№</th><th scope="col">Отчёт</th><th scope="col">Период</th><th scope="col">Автор</th><th scope="col">Изменён</th><th scope="col">Статус</th></tr></thead>
            <tbody>
              {items.map((r) => (
                <tr key={r.id} data-report={r.number} className={`click${open === r.id ? ' sel' : ''}`} aria-current={open === r.id || undefined} tabIndex={0}
                  onClick={() => openReport(r.id)} onKeyDown={(k) => { if (k.key === 'Enter') openReport(r.id); }}>
                  <td className="mono">{r.number}{r.versionNo > 1 && <span className="hint"> в.{r.versionNo}</span>}</td>
                  <td><div className="w500">{r.title}</div><div className="hint">{r.typeLabel}{r.dutyUser && ` · ${r.dutyUser.fullName}`}</div></td>
                  <td className="nowrap">{periodText(r)}</td>
                  <td>{r.author.fullName}</td>
                  <td className="mono nowrap">{formatDateTime(r.updatedAt)}</td>
                  <td><span className={`chip ${STATUS_TONE[r.status]}`}>{r.statusLabel}</span></td>
                </tr>
              ))}
              {list.isSuccess && !items.length && <tr><td colSpan={6} className="hint">{hasFilters(f) ? 'Ничего не найдено' : 'Отчётов пока нет'}</td></tr>}
            </tbody>
          </table>
        </div>
        {list.hasNextPage && <div className="panel-b"><button type="button" className="btn" disabled={list.isFetchingNextPage} onClick={() => void list.fetchNextPage()}>Показать ещё</button></div>}
      </section>
      {creating && <ReportForm initialType={f.type} onClose={() => setCreating(false)} onDone={(r) => { setCreating(false); void list.refetch(); openReport(r.id); }} />}
      {open && <ReportDrawer key={open} id={open} onOpen={openReport} onClose={() => openReport(null)} />}
    </>
  );
}
