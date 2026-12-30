// Замены в утверждённом графике (1.20.0, ADR-0062, docs/specs/duty.md, п. 14): блок «Замены» и окна «Замена»,
// «Отменить замену». График и выгрузки не меняются. Кого можно поставить и отдых считает backend.
import { useMutation, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { dkeys, dutyApi, type Schedule, type Substitution } from '../../api/duty';
import { FormError } from '../../components/FormError';
import { Select } from '../../components/Select';
import { LoadError } from '../../components/TableState';
import { Modal } from '../vulns/Dialogs';
import type { DutySlot } from './DutyGrid';
import { fmtHours, halves, substitutionIndex } from './logic';

const when = (iso: string) => new Date(iso).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });

export function SubstitutionsPanel({ s, onAdd, onCancel }: { s: Schedule; onAdd: () => void; onCancel: (x: Substitution) => void }) {
  const active = s.substitutions.filter((x) => !x.cancelledAt);
  const cancelled = s.substitutions.filter((x) => x.cancelledAt);
  if (!s.canSubstitute && !s.substitutions.length) return null;
  return (
    <section className="panel duty-abs" aria-label="Замены">
      <div className="row between">
        <h2>Замены</h2>
        {s.canSubstitute && <button className="btn sm" type="button" onClick={onAdd}>Поставить замену</button>}
      </div>
      <p className="hint">Видны только на портале. Утверждённый график и форма для подписи не меняются.</p>
      {!active.length && <p className="hint">Действующих замен нет.</p>}
      <ul className="duty-abs-list duty-subs">
        {active.map((x) => (
          <li key={x.id}>
            <span className="ds-sub">
              <b>{x.label}</b> — дежурит {x.toName}, в графике {x.fromName}{x.comment ? ` · ${x.comment}` : ''}
              {x.restHours !== null && <span className="chip high">отдых {fmtHours(x.restHours)} ч</span>}
              {x.late && <span className="chip">внесена позже</span>}
              <span className="hint">внёс {x.createdBy}, {when(x.createdAt)}</span>
            </span>
            {s.canSubstitute && <button className="btn ghost sm" type="button" aria-label={`Отменить замену: ${x.label}`} onClick={() => onCancel(x)}>Отменить</button>}
          </li>
        ))}
      </ul>
      {cancelled.length > 0 && (
        <details className="duty-subs-old">
          <summary>Отменённые: {cancelled.length}</summary>
          <ul className="duty-abs-list">
            {cancelled.map((x) => (
              <li key={x.id} className="hint">
                {x.label} — {x.toName}, в графике {x.fromName}. Отменил {x.cancelledBy}, {when(x.cancelledAt ?? '')}{x.cancelReason ? `: ${x.cancelReason}` : ''}
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}

export function SubstituteDialog({ s, today, initial, onClose, onDone, onCancel }: {
  s: Schedule; today: string; initial: DutySlot | null; onClose: () => void; onDone: (s: Schedule, text: string) => void; onCancel: (x: Substitution) => void;
}) {
  const [date, setDate] = useState(initial?.date ?? (s.periodStart <= today && today <= s.periodEnd ? today : s.periodStart));
  const [picked, setPicked] = useState(initial ? `${initial.shiftId}|${initial.fromUserId}` : '');
  const [toUserId, setTo] = useState('');
  const [comment, setComment] = useState('');
  const [agreed, setAgreed] = useState(false);
  const subs = substitutionIndex(s.substitutions);
  const name = new Map(s.members.map((m) => [m.userId, m.shortName]));
  const slots = halves(s.shifts).flatMap((h) => s.cells.filter((c) => c.date === date && c.shiftId === h.id)
    .map((c) => ({ key: `${h.id}|${c.userId}`, shiftId: h.id, fromUserId: c.userId, text: `${h.name} ${h.startsAt}–${h.endsAt} — ${name.get(c.userId) ?? '—'}` })));
  const slot = slots.find((x) => x.key === picked) ?? slots[0];
  const current = slot && subs.out(date, slot.shiftId, slot.fromUserId);
  const q = useQuery({
    queryKey: dkeys.substitutes(s.id, date, slot?.shiftId ?? '', slot?.fromUserId ?? ''),
    queryFn: () => dutyApi.substitutes(s.id, date, slot?.shiftId ?? '', slot?.fromUserId ?? ''),
    enabled: !!slot,
    staleTime: 0,
  });
  const cand = q.data?.items.find((c) => c.userId === toUserId && !c.blocked && c.userId !== current?.toUserId);
  const save = useMutation({
    mutationFn: () => dutyApi.substitute(s.id, { date, shiftId: slot?.shiftId ?? '', fromUserId: slot?.fromUserId ?? '', toUserId, comment, confirmShortRest: agreed }),
    onSuccess: (x) => onDone(x, `Замена поставлена: ${cand?.shortName ?? ''}`),
  });
  const reset = () => { setTo(''); setAgreed(false); save.reset(); };
  return (
    <Modal title="Замена в дежурстве" sub="Видна только на портале: утверждённый график и форма для подписи не меняются." onClose={onClose}
      footer={<>
        {current && <button className="btn" type="button" onClick={() => onCancel(current)}>Отменить замену</button>}
        <button className="btn" type="button" onClick={onClose}>Закрыть</button>
        <button className="btn primary" type="button" disabled={!cand || (cand.shortRest && !agreed) || save.isPending} onClick={() => save.mutate()}>Поставить замену</button>
      </>}>
      <div className="duty-sub-slot">
        <label className="fd-label">Дата
          <input className="inp" type="date" value={date} min={s.periodStart} max={s.periodEnd} aria-label="Дата смены" onChange={(e) => { setDate(e.target.value); reset(); }} />
        </label>
        <label className="fd-label">Смена и кто в графике
          <Select className="inp" value={slot?.key ?? ''} aria-label="Смена и кто в графике" onChange={(e) => { setPicked(e.target.value); reset(); }}>
            {slots.map((x) => <option key={x.key} value={x.key}>{x.text}</option>)}
          </Select>
        </label>
      </div>
      {!slot && <p className="hint">На эту дату в графике нет смен.</p>}
      {current && <p className="note">Сейчас дежурит {current.toName}, в графике {current.fromName}. Выберите другого — прежняя замена отменится.</p>}
      {slot && q.isPending && <p className="hint">Подбираем…</p>}
      {q.isError && <LoadError message={q.error.message} onRetry={() => void q.refetch()} />}
      {q.data && (
        <fieldset className="duty-sub-who">
          <legend>Кто заменяет</legend>
          {!q.data.items.length && <p className="hint">В графике нет других дежурных.</p>}
          {q.data.items.map((c) => {
            const same = c.userId === current?.toUserId;
            return (
              <label key={c.userId} className={`chk${c.blocked || same ? ' off' : ''}`}>
                <input type="radio" name="duty-substitute" value={c.userId} checked={toUserId === c.userId} disabled={!!c.blocked || same} onChange={() => { setTo(c.userId); setAgreed(false); save.reset(); }} />
                <span><b>{c.shortName}</b> <span className="hint">{same ? 'уже заменяет' : c.blocked ?? (c.restHours === null ? 'других смен рядом нет' : `отдых ${fmtHours(c.restHours)} ч`)}</span>
                  {c.shortRest && !same && <span className="chip high">меньше {q.data.minRestHours} ч</span>}</span>
              </label>
            );
          })}
        </fieldset>
      )}
      {cand?.shortRest && (
        <label className="chk note">
          <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} />
          <span>Отдых {fmtHours(cand.restHours ?? 0)} ч при норме {q.data?.minRestHours} ч согласован</span>
        </label>
      )}
      <label className="fd-label">Комментарий
        <input className="inp" value={comment} maxLength={500} onChange={(e) => setComment(e.target.value)} aria-label="Комментарий к замене" placeholder="По желанию" />
      </label>
      <FormError error={save.error} />
    </Modal>
  );
}

export function CancelSubstitutionDialog({ x, onClose, onDone }: { x: Substitution; onClose: () => void; onDone: (s: Schedule) => void }) {
  const [reason, setReason] = useState('');
  const go = useMutation({ mutationFn: () => dutyApi.cancelSubstitution(x.id, reason), onSuccess: onDone });
  return (
    <Modal title="Отменить замену?" sub={`${x.label}: снова дежурит ${x.fromName}, а не ${x.toName}. Запись останется в отменённых.`} onClose={onClose}
      footer={<>
        <button className="btn" type="button" onClick={onClose}>Не отменять</button>
        <button className="btn primary" type="button" disabled={go.isPending} onClick={() => go.mutate()}>Отменить замену</button>
      </>}>
      <label className="fd-label">Причина
        <input className="inp" value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} aria-label="Причина отмены" placeholder="По желанию" />
      </label>
      <FormError error={go.error} />
    </Modal>
  );
}
