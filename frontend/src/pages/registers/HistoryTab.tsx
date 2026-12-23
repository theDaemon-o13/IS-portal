import { useInfiniteQuery } from '@tanstack/react-query';
import { registersApi, type HistoryEntry } from '../../api/registers';
import { LoadError, SkeletonBlock } from '../../components/TableState';
import { formatDateTime } from '../settings/logic';
import { rkeys } from './keys';
import { viaText } from './logic';

/** «История изменений» реестра (1.18.1): все записи, новые сверху. Право — то же, что у истории в карточке. */
export function HistoryTab({ registerId, onOpen }: { registerId: string; onOpen: (recordId: string) => void }) {
  const q = useInfiniteQuery({
    queryKey: rkeys.registerHistory(registerId),
    queryFn: ({ pageParam }) => registersApi.registerHistory(registerId, pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
  const items = q.data?.pages.flatMap((p) => p.items) ?? [];
  return (
    <div className="panel panel-b" data-testid="register-history">
      {q.isPending && <SkeletonBlock rows={6} />}
      {q.isError && <LoadError message={q.error.message} onRetry={() => void q.refetch()} />}
      {q.isSuccess && items.length === 0 && <div className="empty">Записи ещё не менялись</div>}
      <div className="hist reg-hist">
        {items.map((h) => (
          <div key={h.id} className="hist-item">
            <div className="hist-meta">
              <button type="button" className="tl-link" onClick={() => onOpen(h.record.id)}>#{h.record.number} {h.record.title || 'Без названия'}</button>
              <time>{formatDateTime(h.at)}</time>
            </div>
            <div className="m">{h.actor?.fullName ?? 'Система'}{viaText(h.via)}</div>
            <Changes h={h} />
          </div>
        ))}
      </div>
      {q.hasNextPage && <button className="btn sm mt12" type="button" disabled={q.isFetchingNextPage} onClick={() => void q.fetchNextPage()}>{q.isFetchingNextPage ? 'Загрузка…' : 'Показать ещё'}</button>}
    </div>
  );
}

/** Что изменилось: список полей или краткое описание действия. Одинаково в карточке и на вкладке. */
export function Changes({ h }: { h: HistoryEntry }) {
  return (
    <>
      {h.changes.length > 1 && h.changes.every((c) => !c.from)
        // Новая запись: «пусто → значение» по каждому полю — одной строкой.
        ? <div>{h.changes.filter((c) => c.to).map((c) => `${c.label}: ${c.to}`).join(' · ')}</div>
        : h.changes.length > 0
        ? <ul>{h.changes.map((c, i) => <li key={i}>«{c.label}»: {c.from || '—'} → {c.to || '—'}</li>)}</ul>
        : <div className="m">{h.summary}</div>}
      {h.reason && <div className="m">Причина: {h.reason}</div>}
    </>
  );
}
