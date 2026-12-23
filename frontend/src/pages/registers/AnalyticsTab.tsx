import { useQueries, useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { registersApi, type RegisterDetail, type Widget } from '../../api/registers';
import { LoadError, SkeletonBlock } from '../../components/TableState';
import { rkeys } from './keys';
import { monthLabel } from './logic';

const num = (n: number | null) => (n === null ? '—' : n.toLocaleString('ru-RU', { maximumFractionDigits: 1 }));
const DEADLINES = [['overdue', 'Просрочено', 'crit'], ['soon', '≤ 7 дней', 'high'], ['ok', 'В срок', 'low']] as const;

/** «Аналитика» (1.18.1): показатели по полям с ролью «Для аналитики»; строка открывает записи с этим фильтром. */
export function AnalyticsTab({ reg, recordsHref, fieldsHref }: {
  reg: RegisterDetail;
  /** Ссылка на вкладку записей с фильтром. */
  recordsHref: (query: string) => string;
  /** Настройка полей — у кого есть право. */
  fieldsHref: string | null;
}) {
  const q = useQuery({ queryKey: rkeys.analytics(reg.id), queryFn: () => registersApi.analytics(reg.id) });
  if (q.isPending) return <div className="panel panel-b"><SkeletonBlock rows={6} /></div>;
  if (q.isError) return <LoadError message={q.error.message} onRetry={() => void q.refetch()} />;
  if (!q.data.items.length) {
    return (
      <div className="panel empty">
        Ни у одного поля не выбрана роль «Для аналитики».
        {fieldsHref && <Link className="btn sm" to={fieldsHref}>Настроить поля</Link>}
      </div>
    );
  }
  return (
    <div className="an-grid" data-testid="register-analytics">
      {q.data.items.map((w) => (
        <section key={w.fieldId} className="panel an-card" aria-label={w.label}>
          <h3>{w.label}</h3>
          {w.kind === 'distribution' && <Distribution w={w} href={(key) => recordsHref(`f=${w.fieldId}:${key}`)} />}
          {w.kind === 'metric' && (
            <dl className="an-metric">
              <div><dt>Среднее</dt><dd>{num(w.avg)}</dd></div>
              <div><dt>Максимум</dt><dd>{num(w.max)}</dd></div>
              <div><dt>Заполнено</dt><dd>{num(w.filled)}</dd></div>
            </dl>
          )}
          {w.kind === 'timeline' && <Timeline w={w} />}
          {w.kind === 'deadline' && <Deadlines registerId={reg.id} href={(s) => recordsHref(`deadline=${s}`)} />}
        </section>
      ))}
    </div>
  );
}

function Distribution({ w, href }: { w: Widget; href: (key: string) => string }) {
  const rows = [...w.rows, ...(w.empty ? [{ label: 'Не заполнено', count: w.empty, key: null }] : [])];
  const total = rows.reduce((s, r) => s + r.count, 0);
  const max = Math.max(1, ...rows.map((r) => r.count));
  if (!total) return <div className="hint">Записей пока нет</div>;
  return (
    <div className="bars an-bars">
      {rows.map((r) => {
        const inner = (
          <>
            <span className="bar-label" title={r.label}>{r.label}</span>
            <span className="bar-track">{r.count > 0 && <span className="bar-fill" style={{ width: `${(r.count / max) * 100}%` }} />}</span>
            <span className="mono bar-n">{r.count}</span>
          </>
        );
        return r.key && r.count
          ? <Link key={r.label} className="bar-row bar-link" to={href(r.key)}>{inner}</Link>
          : <div key={r.label} className="bar-row">{inner}</div>;
      })}
    </div>
  );
}

/** Записи по месяцам за последний год: один ряд столбцов, подпись — у каждого месяца. */
function Timeline({ w }: { w: Widget }) {
  const max = Math.max(1, ...w.rows.map((r) => r.count));
  if (!w.rows.some((r) => r.count)) return <div className="hint">За последние 12 месяцев дат нет. Заполнено всего: {w.filled}</div>;
  return (
    <>
      <ol className="an-months">
        {w.rows.map((r) => (
          <li key={r.label} title={`${monthLabel(r.label, true)}: ${r.count}`}>
            <span className="mono">{r.count || ''}</span>
            <span className="an-col" style={{ height: `${(r.count / max) * 100}%` }} />
            <small>{monthLabel(r.label)}</small>
          </li>
        ))}
      </ol>
      <div className="hint">За 12 месяцев, записей с датой всего: {w.filled}</div>
    </>
  );
}

function Deadlines({ registerId, href }: { registerId: string; href: (state: string) => string }) {
  const qs = useQueries({
    queries: DEADLINES.map(([state]) => ({
      queryKey: [...rkeys.records(registerId), 'count', state],
      queryFn: () => registersApi.records(registerId, { filter: { deadline: state }, limit: 1 }).then((p) => p.total),
    })),
  });
  return (
    <div className="an-dl">
      {DEADLINES.map(([state, label, tone], i) => (
        <Link key={state} to={href(state)}>
          <b className="mono">{qs[i]?.data ?? (qs[i]?.isError ? '—' : '…')}</b>
          <span className={`chip ${tone}`}>{label}</span>
        </Link>
      ))}
    </div>
  );
}
