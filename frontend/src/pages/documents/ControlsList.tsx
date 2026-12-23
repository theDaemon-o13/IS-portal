// Вкладка «Механизмы контроля» раздела «Документы» (1.18.1): требования всех утверждённых документов и их ближайшая
// проверка. Только чтение: ведут механизмы в карточке документа.
import { useInfiniteQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { controlsApi, dkeys, type ControlsDue } from '../../api/documents';
import { ChipScroller } from '../../components/ChipScroller';
import { EmptyRow, ErrorRow, SkeletonRows } from '../../components/TableState';
import { formatDate } from '../registers/logic';
import { todayLocal } from '../tasks/logic';
import { waitDays } from './logic';

const FILTERS: { key: ControlsDue; title: string; tip?: string }[] = [
  { key: 'overdue', title: 'Проверка просрочена', tip: 'Срок задачи на проверку прошёл, а задача не закрыта' },
  { key: 'soon', title: 'В ближайшие 30 дней' },
  { key: 'none', title: 'Без расписания', tip: 'У механизма нет действующей автоматизации' },
];

export function ControlsList() {
  const [params, setParams] = useSearchParams();
  const due = FILTERS.find((f) => f.key === params.get('due'))?.key;
  const [text, setText] = useState('');
  const [q, setQ] = useState('');
  useEffect(() => {
    const t = setTimeout(() => setQ(text.trim()), 250);
    return () => clearTimeout(t);
  }, [text]);
  const list = useInfiniteQuery({
    queryKey: dkeys.allControls({ q, due }),
    queryFn: ({ pageParam }) => controlsApi.all({ q, due, cursor: pageParam }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (p) => p.nextCursor ?? undefined,
  });
  const items = list.data?.pages.flatMap((p) => p.items) ?? [];
  const counts = list.data?.pages[0]?.counts;
  const today = todayLocal();
  const pick = (d: ControlsDue | null) => setParams(d ? { due: d } : {}, { replace: true });
  return (
    <>
      <div className="row docs-bar">
        <ChipScroller label="Фильтр механизмов контроля" className="toolbar-grow">
          <button type="button" aria-pressed={!due} onClick={() => pick(null)}>Все <span className="mono">{counts?.all ?? ''}</span></button>
          {FILTERS.map((f) => (
            <button key={f.key} type="button" aria-pressed={due === f.key} title={f.tip} onClick={() => pick(f.key)}>{f.title} <span className="mono">{counts?.[f.key] ?? ''}</span></button>
          ))}
        </ChipScroller>
        <input className="inp docs-search" type="search" placeholder="Требование, механизм, документ" aria-label="Поиск по механизмам контроля" value={text} onChange={(e) => setText(e.target.value)} />
      </div>
      <section className="panel" data-testid="all-controls">
        <div className="tbl-wrap">
          <table className="cat-tbl ctl-tbl">
            <thead><tr><th scope="col">Требование</th><th scope="col">Документ</th><th scope="col">Проверка</th><th scope="col">Ответственный</th><th scope="col">Следующая</th></tr></thead>
            <tbody>
              {list.isPending && <SkeletonRows span={5} />}
              {list.isError && <ErrorRow span={5} message={list.error.message} onRetry={() => void list.refetch()} />}
              {list.isSuccess && items.length === 0 && (
                <EmptyRow span={5}>{q || due ? 'По этим условиям механизмов нет.' : 'Механизмов контроля ещё нет. Добавьте их в карточке утверждённого документа, на вкладке «Механизмы контроля».'}</EmptyRow>
              )}
              {items.map((c) => (
                <tr key={c.id} data-control-id={c.id}>
                  <td><div className="w500">{c.requirement}</div><div className="hint">{[c.clause, c.executorUnit].filter(Boolean).join(' · ')}</div></td>
                  <td><Link to={`/documents/approved?doc=${c.document.id}`}>{c.document.title}</Link><div className="hint">{c.document.owner}</div></td>
                  <td><div className="pre-line">{c.mechanism}</div>{c.checks.map((k) => <div key={k.id} className="hint">{k.cadenceLabel}</div>)}</td>
                  <td>{c.checks.length ? c.checks.map((k) => <div key={k.id} className={k.noAssignee ? 'late-t' : undefined}>{k.noAssignee ? 'Нет ответственного' : k.assignee}</div>) : <span className="hint">—</span>}</td>
                  <td>
                    {c.next ? <span className="nowrap">{formatDate(c.next)}</span> : <span className="hint">нет расписания</span>}
                    {c.openTask && (
                      <div className={c.overdue ? 'late-t' : 'hint'}>
                        <Link to={`/tasks/item/${c.openTask.id}`}>задача #{c.openTask.number}</Link>
                        {c.openTask.due && (c.overdue ? `, просрочена на ${waitDays(c.openTask.due, today)} дн.` : `, до ${formatDate(c.openTask.due)}`)}
                      </div>
                    )}
                  </td>
                </tr>
              ))}
              {list.isFetchingNextPage && <SkeletonRows span={5} rows={2} />}
            </tbody>
          </table>
        </div>
        {list.hasNextPage && <div className="panel-b"><button type="button" className="btn sm" disabled={list.isFetchingNextPage} onClick={() => void list.fetchNextPage()}>Показать ещё</button></div>}
      </section>
    </>
  );
}
