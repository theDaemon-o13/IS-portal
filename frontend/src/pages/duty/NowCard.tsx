// Карточка «Сейчас на смене / Ближайшая смена» (docs/specs/duty.md, п. 11): только утверждённые графики.
// Нет утверждённого графика на сегодня — так и пишем, без пустой карточки.
import { useQuery } from '@tanstack/react-query';
import { dkeys, dutyApi, type DutyNow } from '../../api/duty';
import { dayMonth } from './logic';

export function nowText(d: DutyNow) {
  const cur = d.current.map((x) => ({ who: x.name, what: x.shift.name, until: x.endLocal.time, untilDate: x.endLocal.date }));
  const next = d.next.map((x) => ({ who: x.name, what: x.shift.name, from: x.startLocal.time, fromDate: x.startLocal.date }));
  return { cur, next };
}

export function NowCard() {
  const q = useQuery({ queryKey: dkeys.now, queryFn: dutyApi.now, refetchInterval: 60_000 });
  const d = q.data;
  return (
    <div className="kpi duty-now" data-testid="duty-now">
      <span className="l">Сейчас на смене</span>
      {!d && <span className="hint">{q.isError ? q.error.message : 'Загрузка…'}</span>}
      {d && !d.hasSchedule && !d.current.length && <span className="duty-now-empty">Нет утверждённого графика на сегодня</span>}
      {d && d.current.map((x) => (
        <span key={x.userId + x.start} className="duty-now-who"><b>{x.name}</b> <span className="hint">{x.shift.name.toLowerCase()} до {x.endLocal.time}{x.replaces ? ` · в графике ${x.replaces.name}` : ''}</span></span>
      ))}
      {d && d.hasSchedule && !d.current.length && <span className="hint">Сейчас смены нет</span>}
      {d && d.next[0] && (
        <span className="src">Ближайшая: {d.next.map((x) => (x.replaces ? `${x.name} (в графике ${x.replaces.name})` : x.name)).join(', ')} — {d.next[0].shift.name.toLowerCase()} с {d.next[0].startLocal.time}{d.next[0].startLocal.date !== d.now.slice(0, 10) ? `, ${dayMonth(d.next[0].startLocal.date)}` : ''}</span>
      )}
    </div>
  );
}
