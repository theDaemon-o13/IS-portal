// Сетка графика (docs/specs/duty.md, п. 7): строка на дежурного, день делится на половины — «н» (ночь, которая
// заканчивается в 10:00 этого числа, с хвостиком в предыдущий столбец) и «д» (10:00–22:00). Буква есть всегда,
// цвет не единственный носитель смысла; подсказка — точное время смены. Клавиатура: стрелки по половинам, Н, Д, О,
// Delete. В утверждённом графике поверх назначений — замены (1.20.0): у заменённого буква зачёркнута, у заменяющего —
// с меткой; щелчок по смене открывает замену. Столбец сегодняшнего дня обведён, при открытии сетка прокручена к нему. Под сеткой — «Покрытие» по половинам, справа — «Смен», «Часов», «Ночных».
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import type { Schedule } from '../../api/duty';
import {
  absenceOn, cellIndex, cellKey, dayMonth, fmtHours, halfTitle, halves, keyAction, moveFocus, scrollToDay, substitutionIndex, todayEdge, WEEKDAY_SHORT, type GridPos,
} from './logic';

export interface DutySlot {
  date: string;
  shiftId: string;
  fromUserId: string;
}

export interface GridActions {
  setCell: (date: string, userId: string, shiftId: string | null) => void;
  absence: (date: string, userId: string) => void;
  /** Утверждённый график: замена в этой смене (fromUserId — кто стоит в графике). */
  substitute: (slot: DutySlot) => void;
  /** Нельзя (отсутствие и т. п.) — сообщение пользователю. */
  notice: (text: string) => void;
}

export function DutyGrid({ s, today, actions, busy }: { s: Schedule; today: string; actions: GridActions; busy: boolean }) {
  const hs = halves(s.shifts);
  const cells = cellIndex(s.cells);
  const subs = substitutionIndex(s.substitutions);
  const facts = new Map(s.factTotals?.map((t) => [t.userId, t]) ?? []);
  const totals = new Map(s.checks.totals.map((t) => [t.userId, t]));
  const coverage = new Map(s.checks.coverage.map((c) => [c.date, c]));
  const issuesAt = (date: string, shiftId: string) => s.checks.issues.filter((i) => i.date === date && i.shiftId === shiftId && i.blocking);
  const [pos, setPos] = useState<GridPos>({ row: 0, day: 0, half: 0 });
  const table = useRef<HTMLTableElement>(null);
  const wrap = useRef<HTMLDivElement>(null);
  const edge = (date: string, half: number) => todayEdge(date === today, half, hs.length);

  // Месяц шире экрана: сегодняшний столбец в конце месяца иначе не виден. Только при открытии — дальше прокрутка за пользователем.
  useEffect(() => {
    const box = wrap.current;
    const day = box?.querySelector<HTMLElement>('.dg-day.today');
    const name = box?.querySelector<HTMLElement>('thead .dg-name');
    if (box && day) box.scrollLeft = scrollToDay({ left: day.offsetLeft, width: day.offsetWidth, view: box.clientWidth, sticky: name?.offsetWidth ?? 0 });
  }, []);

  const size = { rows: s.members.length, days: s.days.length, halves: hs.length };

  const focusAt = (p: GridPos) => {
    setPos(p);
    table.current?.querySelector<HTMLElement>(`[data-r="${p.row}"][data-d="${p.day}"][data-h="${p.half}"]`)?.focus();
  };

  const act = (p: GridPos, shiftId: string | null | 'toggle') => {
    if ((!s.canEdit && !s.canSubstitute) || busy) return;
    const m = s.members[p.row];
    const day = s.days[p.day];
    const half = hs[p.half];
    if (!m || !day || !half) return;
    if (!s.canEdit) {
      if (shiftId !== 'toggle') return;
      const taken = subs.into(day.date, half.id, m.userId);
      if (taken) actions.substitute({ date: day.date, shiftId: half.id, fromUserId: taken.fromUserId });
      else if (cells.get(cellKey(day.date, m.userId))?.shiftId === half.id) actions.substitute({ date: day.date, shiftId: half.id, fromUserId: m.userId });
      return;
    }
    const absent = absenceOn(s.absences, m.userId, day.date);
    if (absent && shiftId !== null) {
      actions.notice(`${m.shortName}: ${dayMonth(day.date)} — ${absent.kind.value.toLowerCase()}. Сначала снимите отсутствие`);
      return;
    }
    if (absent) return;
    const cur = cells.get(cellKey(day.date, m.userId));
    const next = shiftId === 'toggle' ? (cur?.shiftId === half.id ? null : half.id) : shiftId;
    if ((cur?.shiftId ?? null) === next) return;
    actions.setCell(day.date, m.userId, next);
  };

  const onKey = (e: KeyboardEvent<HTMLTableElement>) => {
    const moved = moveFocus(pos, e.key, size);
    if (moved) {
      e.preventDefault();
      focusAt(moved);
      return;
    }
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      act(pos, 'toggle');
      return;
    }
    const a = keyAction(e.key, s.shifts);
    if (!a || !s.canEdit) return;
    e.preventDefault();
    const m = s.members[pos.row];
    const day = s.days[pos.day];
    if (!m || !day) return;
    if (a.type === 'absence') actions.absence(day.date, m.userId);
    else act(pos, a.type === 'clear' ? null : a.shiftId);
  };

  return (
    <div className="duty-grid-wrap" ref={wrap}>
      <table className={`duty-grid${s.canEdit ? ' editable' : ''}${s.canSubstitute ? ' subst' : ''}`} ref={table} role="grid" aria-label={`График ${s.label}`} onKeyDown={onKey} aria-busy={busy}>
        <thead>
          <tr>
            <th scope="col" rowSpan={2} className="dg-name">Дежурный</th>
            {s.days.map((d) => (
              <th scope="col" key={d.date} colSpan={hs.length} className={`dg-day${d.working ? '' : ' off'}${d.holiday ? ' hol' : ''}${d.date === today ? ' today' : ''}`} aria-current={d.date === today ? 'date' : undefined} title={[d.date === today ? 'Сегодня' : '', d.title ?? (d.working ? '' : 'Выходной')].filter(Boolean).join(' · ') || undefined}>
                <span className="dg-n">{Number(d.date.slice(8))}</span>
                <span className="dg-w">{WEEKDAY_SHORT[d.weekday]}</span>
              </th>
            ))}
            <th scope="col" rowSpan={2} className="dg-tot">Смен</th>
            <th scope="col" rowSpan={2} className="dg-tot">Часов</th>
            <th scope="col" rowSpan={2} className="dg-tot">Ночных</th>
          </tr>
          <tr>
            {s.days.flatMap((d) => hs.map((h, hi) => (
              <th scope="col" key={`${d.date}${h.id}`} className={`dg-half-h${d.working ? '' : ' off'}${edge(d.date, hi)}`} title={`${h.name}: ${h.startsAt}–${h.endsAt}`}>{h.letter.toLowerCase()}</th>
            )))}
          </tr>
        </thead>
        <tbody>
          {s.members.map((m, r) => {
            const t = totals.get(m.userId);
            const f = facts.get(m.userId);
            return (
              <tr key={m.userId}>
                <th scope="row" className="dg-name" title={m.fullName}>
                  <span className="dg-person">{m.shortName}</span>
                  {!m.active && <span className="chip">отключён</span>}
                </th>
                {s.days.flatMap((d, di) => {
                  const absent = absenceOn(s.absences, m.userId, d.date);
                  const c = cells.get(cellKey(d.date, m.userId));
                  return hs.map((h, hi) => {
                    const out = subs.out(d.date, h.id, m.userId);
                    const into = subs.into(d.date, h.id, m.userId);
                    const on = (!absent && c?.shiftId === h.id && !out) || !!into;
                    const focus = pos.row === r && pos.day === di && pos.half === hi;
                    const night = h.startsAt > h.endsAt;
                    const label = into
                      ? `${halfTitle(m.shortName, h, d.date)} — замена, в графике ${into.fromName}; внёс ${into.createdBy}`
                      : out ? `${halfTitle(m.shortName, h, d.date)} — по графику, дежурит ${out.toName}; внёс ${out.createdBy}`
                      : absent
                      ? `${m.shortName}: ${dayMonth(d.date)} — ${absent.kind.value.toLowerCase()}`
                      : on ? `${halfTitle(m.shortName, h, d.date)}${c?.source === 'manual' ? ' (ручная правка)' : ''}` : `${m.shortName}: ${dayMonth(d.date)}, ${h.name.toLowerCase()} — нет смены`;
                    return (
                      <td
                        key={`${d.date}${h.id}`}
                        role="gridcell"
                        tabIndex={focus ? 0 : -1}
                        data-r={r} data-d={di} data-h={hi}
                        data-testid={`cell-${d.date}-${m.userId}-${h.code}`}
                        className={[
                          'dg-half', night ? 'n' : 'd', d.working ? '' : 'off', on ? 'on' : '', absent ? 'abs' : '',
                          out ? 'sub-out' : '', into ? 'sub-in' : '', on && !into && c?.source === 'manual' ? 'manual' : '', hi === 0 ? 'first' : '', edge(d.date, hi).trim(),
                        ].filter(Boolean).join(' ')}
                        title={label}
                        aria-label={label}
                        aria-selected={on}
                        onFocus={() => setPos({ row: r, day: di, half: hi })}
                        onClick={() => act({ row: r, day: di, half: hi }, 'toggle')}
                      >
                        {into || out ? h.letter : absent ? 'О' : on ? h.letter : ''}
                      </td>
                    );
                  });
                })}
                <Total plan={t?.shifts ?? 0} fact={f?.shifts} />
                <Total plan={t?.hours ?? 0} fact={f?.hours} />
                <Total plan={t?.nightHours ?? 0} fact={f?.nightHours} />
              </tr>
            );
          })}
        </tbody>
        <tfoot>
          <tr>
            <th scope="row" className="dg-name">Покрытие</th>
            {s.days.flatMap((d) => hs.map((h, hi) => {
              const cov = coverage.get(d.date)?.shifts.find((x) => x.shiftId === h.id);
              const bad = issuesAt(d.date, h.id);
              const ok = h.required ? cov?.userIds.length === 1 : true;
              const title = bad.length ? bad.map((i) => i.message).join('; ') : ok ? `${h.name} ${dayMonth(d.date)}: закрыто` : '';
              return (
                <td key={`${d.date}${h.id}`} className={`dg-cov${bad.length ? ' bad' : ''}${h.startsAt > h.endsAt ? ' n' : ' d'}${edge(d.date, hi)}`} title={title} aria-label={title}>
                  {bad.length ? '!' : h.required ? '✓' : ''}
                </td>
              );
            }))}
            <td className="dg-tot" colSpan={3} />
          </tr>
        </tfoot>
      </table>
    </div>
  );
}

/** Итог по графику; если замены его изменили — второй строкой по факту. */
function Total({ plan, fact }: { plan: number; fact: number | undefined }) {
  return (
    <td className="dg-tot num">
      {fmtHours(plan)}
      {fact !== undefined && fact !== plan && <span className="dg-fact" title="По факту, с учётом замен" aria-label={`по факту ${fmtHours(fact)}`}>→ {fmtHours(fact)}</span>}
    </td>
  );
}

/** «По дням»: дата → смены с дежурными. Для телефона и вторым видом на десктопе. */
export function DutyByDays({ s, today, onSubstitute }: { s: Schedule; today: string; onSubstitute: (slot: DutySlot) => void }) {
  const hs = halves(s.shifts);
  const subs = substitutionIndex(s.substitutions);
  const name = new Map(s.members.map((m) => [m.userId, m.shortName]));
  const cov = new Map(s.checks.coverage.map((c) => [c.date, c]));
  return (
    <ol className="duty-days" aria-label={`График ${s.label} по дням`}>
      {s.days.map((d) => {
        const row = cov.get(d.date);
        const away = s.absences.filter((a) => a.dateFrom <= d.date && d.date <= a.dateTo);
        return (
          <li key={d.date} className={[d.working ? '' : 'off', d.date === today ? 'today' : ''].filter(Boolean).join(' ')} aria-current={d.date === today ? 'date' : undefined} data-testid={`day-${d.date}`}>
            <div className="dd-date"><b>{dayMonth(d.date)}</b> <span className="hint">{WEEKDAY_SHORT[d.weekday]}{d.title ? ` · ${d.title}` : ''}</span>{d.date === today && <span className="dd-today">Сегодня</span>}</div>
            <div className="dd-shifts">
              {hs.map((h) => {
                const who = row?.shifts.find((x) => x.shiftId === h.id)?.userIds ?? [];
                const bad = h.required && who.length !== 1;
                return (
                  <div key={h.id} className={`dd-shift${bad ? ' bad' : ''}`}>
                    <span className={`dd-l ${h.startsAt > h.endsAt ? 'n' : 'd'}`} aria-hidden="true">{h.letter}</span>
                    <span className="dd-t">{h.name} <span className="hint">{h.startsAt > h.endsAt ? `с ${dayMonth(addDay(d.date, -1))} ` : ''}{h.startsAt}–{h.endsAt}</span></span>
                    <span className="dd-who">{who.length ? who.map((u) => {
                      const x = subs.out(d.date, h.id, u);
                      return (
                        <span key={u} className="dd-one">
                          {x ? <>{x.toName} <span className="hint">в графике {x.fromName}</span></> : name.get(u) ?? '—'}
                          {s.canSubstitute && <button className="btn ghost sm" type="button" aria-label={`Замена: ${h.name} ${dayMonth(d.date)}, ${name.get(u) ?? '—'}`} onClick={() => onSubstitute({ date: d.date, shiftId: h.id, fromUserId: u })}>Замена</button>}
                        </span>
                      );
                    }) : <span className="dd-gap">нет смены</span>}</span>
                  </div>
                );
              })}
              {away.length > 0 && <div className="hint">Отсутствуют: {away.map((a) => `${name.get(a.userId) ?? '—'} (${a.kind.value.toLowerCase()})`).join(', ')}</div>}
            </div>
          </li>
        );
      })}
    </ol>
  );
}

const addDay = (iso: string, n: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
