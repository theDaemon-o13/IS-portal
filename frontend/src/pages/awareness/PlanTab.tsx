// «Осведомлённость → План и результаты» (1.18.1): год по месяцам — плановые и срочные рассылки, тесты INDIGO; средний
// результат по подразделениям с порогом «Хорошо» («Параметры портала»). Только чтение.
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { awarenessApi, awarenessKeys, type PlanItem, type YearPlan } from '../../api/awareness';
import { LoadError, SkeletonBlock } from '../../components/TableState';
import { MONTHS, ru } from './logic';
import { byMonth, PLAN_KIND, planTone, stateText } from './plan-logic';

const pct = (n: number) => `${String(n).replace('.', ',')}%`;

function Mark({ i }: { i: PlanItem }) {
  const body = (
    <>
      <span className="mono">{i.date.slice(8)}</span>
      <span className="min0">{i.title}<small>{stateText(i)}</small></span>
    </>
  );
  const cls = `plan-i ${planTone(i)}`;
  const label = `${ru(i.date)}: ${PLAN_KIND[i.kind].toLowerCase()}, ${i.title}, ${stateText(i)}`;
  return i.letterId
    ? <Link className={cls} to={`/awareness/letters?letter=${i.letterId}`} title={label} aria-label={label}>{body}</Link>
    : <div className={cls} title={label}>{body}</div>;
}

function Results({ r }: { r: NonNullable<YearPlan['results']> }) {
  return (
    <section className="panel" data-testid="plan-results">
      <div className="panel-h">
        <h3>Результаты INDIGO по подразделениям</h3>
        <Link className="sub" to={r.link}>{r.attempts} попыток за всё время</Link>
      </div>
      <div className="panel-b">
        {r.departments.length === 0 ? <div className="empty">Результатов ещё нет. Загрузите отчёт INDIGO в реестр «Результаты INDIGO».</div> : (
          <>
            <p className="hint">Средний результат {r.average === null ? '—' : pct(r.average)}. Черта — порог «Хорошо», {pct(r.threshold)}: ниже него {r.departments.filter((d) => d.below).length} из {r.departments.length}.</p>
            <div className="plan-res">
              {r.departments.map((d) => {
                const inner = (
                  <>
                    <span className="t" title={d.label}>{d.label}</span>
                    <span className="track"><i className={d.below ? 'below' : ''} style={{ width: `${d.average}%` }} /><u style={{ left: `${r.threshold}%` }} /></span>
                    <span className="n">{pct(d.average)}</span>
                    <span className="hint">{d.below ? 'ниже порога' : ''}</span>
                  </>
                );
                return d.link ? <Link key={d.label} to={d.link}>{inner}</Link> : <div key={d.label}>{inner}</div>;
              })}
            </div>
          </>
        )}
      </div>
    </section>
  );
}

export function PlanTab() {
  const [year, setYear] = useState<number | undefined>();
  const q = useQuery({ queryKey: awarenessKeys.plan(year), queryFn: () => awarenessApi.plan(year), placeholderData: (p) => p });
  const p = q.data;
  if (q.isError && !p) return <LoadError message={q.error.message} onRetry={() => void q.refetch()} />;
  if (!p) return <SkeletonBlock rows={8} />;
  const shown = year ?? p.year;
  const months = byMonth(p.items);
  const thisMonth = p.today.startsWith(String(p.year)) ? Number(p.today.slice(5, 7)) - 1 : -1;
  return (
    <div className="stack">
      <section className="panel" data-testid="year-plan" aria-busy={q.isFetching}>
        <div className="panel-h plan-h">
          <h3>План на {p.year} год</h3>
          <span className="plan-legend" aria-hidden="true">
            <span><i className="planned" />Плановая</span><span><i className="urgent" />Срочная</span><span><i className="test" />Тест</span><span><i className="late" />Не отправлена в срок</span>
          </span>
          <span className="row gap6">
            <button type="button" className="btn sm" aria-label="Предыдущий год" disabled={shown <= 2000} onClick={() => setYear(shown - 1)}>‹</button>
            <button type="button" className="btn sm" aria-label="Следующий год" disabled={shown >= 2100} onClick={() => setYear(shown + 1)}>›</button>
          </span>
        </div>
        <ol className="plan-months">
          {MONTHS.map((name, m) => (
            <li key={name} className={m === thisMonth ? 'now' : undefined} aria-current={m === thisMonth ? 'date' : undefined}>
              <h4>{name}</h4>
              {months[m]?.length ? months[m]?.map((i, n) => <Mark key={`${i.date}${n}`} i={i} />) : <span className="hint">—</span>}
            </li>
          ))}
        </ol>
        {p.items.length === 0 && <p className="hint plan-none">На этот год рассылок и тестов нет. Плановые даты появятся из правил на вкладке <Link to="/awareness/schedule">«Расписание»</Link>.</p>}
      </section>
      {p.results && <Results r={p.results} />}
    </div>
  );
}
