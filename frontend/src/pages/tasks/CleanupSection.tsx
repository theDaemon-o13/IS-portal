import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { ApiError } from '../../api/client';
import { chainsApi, tkeys, type AutoSource, type CleanupPreview } from '../../api/tasks';
import { Overlay } from '../../components/Overlay';
import { useToast } from '../../components/Toast';
import { plural } from './logic';

const n = (k: number) => `${k} ${plural(k, 'задача', 'задачи', 'задач')}`;
type Row = CleanupPreview['chains'][number];
const willGo = (c: Row) => c.recordClosed + c.recordArchived + c.duplicates;
const RECORD = { open: '', closed: ' · запись закрыта', archived: ' · запись в архиве' } as const;

/**
 * «Очистка автозадач реестров» (1.17.0, ADR-0057): автозадачи, накопленные до правила «одна активная на запись».
 * Предпросмотр по цепочкам → выбор → окно с вводом числа → архив с причиной. Взятые задачи и эскалации по открытым
 * записям не трогаются. Состав изменился — 409, предпросмотр обновляется.
 */
export function CleanupSection({ source }: { source: AutoSource }) {
  const qc = useQueryClient();
  const toast = useToast();
  const preview = useQuery({ queryKey: ['tasks', 'chains', 'cleanup', source], queryFn: () => chainsApi.cleanupPreview(source), staleTime: 0, gcTime: 0 });
  const [off, setOff] = useState<ReadonlySet<string>>(new Set());
  const [asking, setAsking] = useState(false);
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const p = preview.data;
  const rows = (p?.chains ?? []).filter((c) => willGo(c) > 0);
  const picked = rows.filter((c) => !off.has(c.chain.id));
  const total = picked.reduce((s, c) => s + willGo(c), 0);
  const toggle = (id: string) => setOff((s) => { const next = new Set(s); if (!next.delete(id)) next.add(id); return next; });
  const close = () => { setAsking(false); setTyped(''); };

  const apply = async (e: FormEvent) => {
    e.preventDefault();
    // Окно — внутри формы «Найти цепочки» по дереву React: её отправка не должна сработать.
    e.stopPropagation();
    if (typed.trim() !== String(total)) return;
    setBusy(true);
    setError(null);
    try {
      const r = await chainsApi.cleanupApply({ expected: picked.map((c) => ({ chainId: c.chain.id, fingerprint: c.fingerprint })), confirm: total });
      toast(`В архив отправлено: ${n(r.archived)}`);
      await qc.invalidateQueries({ queryKey: tkeys.all });
    } catch (err) {
      setError(err instanceof ApiError && err.code === 'BULK_CHANGED'
        ? 'Задачи изменились, пока окно было открыто. Ничего не убрано. Предпросмотр обновлён — проверьте и повторите.'
        : err instanceof Error ? err.message : 'Не удалось выполнить очистку');
      await preview.refetch();
    } finally {
      setBusy(false);
      close();
    }
  };

  return (
    <section className="sys-discover" aria-label="Очистка автозадач реестров" data-testid="auto-cleanup">
      <h3>Очистка автозадач реестров</h3>
      <p className="hint">
        Не назначенные автозадачи уходят в архив, если запись закрыта или в архиве либо если по записи есть ещё одна: остаётся ближайшая по сроку.
        Взятые задачи и эскалации по открытым записям остаются. Из архива задачу можно вернуть.
      </p>
      {preview.isPending && <p className="hint">Считаем…</p>}
      {preview.isError && <p className="form-error">{preview.error.message}</p>}
      {p && rows.length === 0 && <div className="note" role="status">Убирать нечего: лишних автозадач нет.</div>}
      {p && rows.length > 0 && (
        <div className="tbl-wrap">
          <table className="cln-tbl">
            <thead><tr><th scope="col">Цепочка</th><th scope="col">Активных</th><th scope="col">Запись закрыта</th><th scope="col">Запись в архиве</th><th scope="col">Дубли</th><th scope="col">Останется</th></tr></thead>
            <tbody>
              {rows.map((c) => (
                <tr key={c.chain.id} data-chain={c.chain.title}>
                  <td><label className="check"><input type="checkbox" checked={!off.has(c.chain.id)} onChange={() => toggle(c.chain.id)} aria-label={`Очистить: ${c.chain.title}`} /><span>{c.chain.title}</span></label></td>
                  <td className="mono">{c.active}</td><td className="mono">{c.recordClosed}</td><td className="mono">{c.recordArchived}</td><td className="mono">{c.duplicates}</td>
                  <td className="mono">{c.active - (off.has(c.chain.id) ? 0 : willGo(c))}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {p && p.takenTotal > 0 && (
        <details className="sys-unknown" data-testid="cleanup-taken">
          <summary>Уже взяли: {n(p.takenTotal)} — не тронутся</summary>
          <ul>
            {p.taken.map((t) => <li key={t.id}><b>#{t.number}</b> {t.title} <span className="hint">— {t.assignee}{RECORD[t.recordState]}</span></li>)}
            {p.takenTotal > p.taken.length && <li className="hint">… и ещё {p.takenTotal - p.taken.length}</li>}
          </ul>
        </details>
      )}
      {error && <p className="form-error" role="alert">{error}</p>}
      {rows.length > 0 && (
        <div className="row end">
          <button className="btn" type="button" disabled={!total || busy} onClick={() => setAsking(true)}>Убрать в архив… ({total})</button>
        </div>
      )}
      {asking && (
        <Overlay>
          <div className="backdrop" role="presentation">
            <form className="modal panel" role="dialog" aria-modal="true" aria-labelledby="cln-title" data-testid="cleanup-confirm"
              onSubmit={(e) => void apply(e)} onKeyDown={(e) => { if (e.key === 'Escape' && !busy) { e.stopPropagation(); close(); } }}>
              <h2 id="cln-title">Убрать в архив {n(total)}?</h2>
              <p>Цепочек: {picked.length}. Задачи не удаляются: история остаётся, каждую можно вернуть из архива по одной.</p>
              <label className="fd-label">Чтобы подтвердить, введите {total}
                <input className="inp" autoFocus inputMode="numeric" autoComplete="off" value={typed} onChange={(e) => setTyped(e.target.value)} aria-label="Число задач" />
              </label>
              <div className="row end">
                <button className="btn" type="button" onClick={close} disabled={busy}>Отмена</button>
                <button className="btn danger" type="submit" disabled={busy || typed.trim() !== String(total)}>{busy ? 'Выполняется…' : 'Убрать в архив'}</button>
              </div>
            </form>
          </div>
        </Overlay>
      )}
    </section>
  );
}
