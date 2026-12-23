// Графики портала (1.18.1): без библиотек, цвета — токены темы. Линии рисует SVG, растянутый по ширине, а подписи — HTML
// поверх него, поэтому текст не искажается. У каждого графика есть таблица для экранного диктора.
import { useId, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { axisMax, linePath, spread } from './charts-logic';

export interface LineSeries {
  name: string;
  /** Токен цвета: accent, danger. */
  tone: 'accent' | 'danger';
  values: number[];
}

/** Линии по одним и тем же датам: подписи последних значений справа, значения точки — по наведению и стрелками. */
export function LineChart({ title, labels, series, height = 180 }: { title: string; labels: string[]; series: LineSeries[]; height?: number }) {
  const [at, setAt] = useState<number | null>(null);
  const id = useId();
  const top = axisMax(series.flatMap((s) => s.values));
  const last = labels.length - 1;
  const x = (i: number) => (last > 0 ? (i / last) * 100 : 50);
  const y = (v: number) => 100 - (v / top) * 100;
  const ends = spread(series.map((s) => y(s.values[last] ?? 0)), (18 / height) * 100);
  const onMove = (e: PointerEvent<HTMLDivElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    setAt(Math.min(last, Math.max(0, Math.round(((e.clientX - box.left) / box.width) * last))));
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    setAt((v) => Math.min(last, Math.max(0, (v ?? last) + (e.key === 'ArrowLeft' ? -1 : 1))));
  };
  return (
    <figure className="chart" aria-labelledby={id}>
      <figcaption id={id} className="sr-only">{title}</figcaption>
      <div className="chart-legend" aria-hidden="true">{series.map((s) => <span key={s.name}><i className={`t-${s.tone}`} />{s.name}</span>)}</div>
      <div className="chart-box" style={{ height }}>
        <div className="chart-y" aria-hidden="true">{[top, top / 2, 0].map((v) => <span key={v} style={{ top: `${y(v)}%` }}>{v}</span>)}</div>
        <div
          className="chart-plot" tabIndex={0} role="img" aria-label={`${title}. ${labels[at ?? last]}: ${series.map((s) => `${s.name.toLowerCase()} ${s.values[at ?? last]}`).join(', ')}`}
          onPointerMove={onMove} onPointerLeave={() => setAt(null)} onKeyDown={onKey} onBlur={() => setAt(null)}
        >
          <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
            {[0, 50, 100].map((g) => <line key={g} className="grid" x1="0" x2="100" y1={g} y2={g} />)}
            {at !== null && <line className="cross" x1={x(at)} x2={x(at)} y1="0" y2="100" />}
            {series.map((s) => <path key={s.name} className={`ln t-${s.tone}`} d={linePath(s.values.map((v, i) => [x(i), y(v)]))} />)}
          </svg>
          {series.map((s) => <i key={s.name} className={`dot t-${s.tone}`} style={{ left: `${x(at ?? last)}%`, top: `${y(s.values[at ?? last] ?? 0)}%` }} />)}
          {at !== null && (
            <div className="chart-tip" style={at > last / 2 ? { right: `${100 - x(at) + 2}%` } : { left: `${x(at) + 2}%` }} aria-hidden="true">
              <b>{labels[at]}</b>
              {series.map((s) => <span key={s.name}><i className={`t-${s.tone}`} />{s.name}<em>{s.values[at]}</em></span>)}
            </div>
          )}
        </div>
        <div className="chart-ends" aria-hidden="true">{series.map((s, i) => <b key={s.name} style={{ top: `${ends[i]}%` }}>{s.values[last]}</b>)}</div>
      </div>
      <div className="chart-x" aria-hidden="true"><span>{labels[0]}</span><span>{labels[Math.floor(last / 2)]}</span><span>{labels[last]}</span></div>
      <table className="sr-only">
        <caption>{title}</caption>
        <thead><tr><th scope="col">Дата</th>{series.map((s) => <th key={s.name} scope="col">{s.name}</th>)}</tr></thead>
        <tbody>{labels.map((l, i) => <tr key={l}><th scope="row">{l}</th>{series.map((s) => <td key={s.name}>{s.values[i]}</td>)}</tr>)}</tbody>
      </table>
    </figure>
  );
}

/** Линия тренда рядом с числом: форма без осей, точные значения — в подсказке. */
export function Spark({ values, label }: { values: number[]; label: string }) {
  const top = Math.max(1, ...values);
  const pts = values.map((v, i): [number, number] => [(i / Math.max(1, values.length - 1)) * 100, 95 - (v / top) * 90]);
  return (
    <svg className="spark" viewBox="0 0 100 100" preserveAspectRatio="none" role="img" aria-label={label}>
      <title>{label}</title>
      <path className="ln t-accent" d={linePath(pts)} />
    </svg>
  );
}

/** Доли одной полосой. Числа — в подсказке и для экранного диктора; легенда общая, над таблицей. */
export function SplitBar({ parts }: { parts: { key: string; label: string; tone: string; count: number }[] }) {
  const shown = parts.filter((p) => p.count > 0);
  const text = shown.map((p) => `${p.label.toLowerCase()} — ${p.count}`).join(', ');
  if (!shown.length) return <span className="split-bar empty" />;
  return (
    <span className="split-bar" role="img" aria-label={text} title={text}>
      {shown.map((p) => <i key={p.key} className={`s-${p.tone}`} style={{ flexGrow: p.count }} />)}
    </span>
  );
}
