// «Дежурство SOC» → «График месяца» (1.15.0, docs/specs/duty.md, п. 7). Вкладки по сериям, карточки «Сейчас на
// смене», «Проверка графика», «Ротация», сетка с половинами дня или вид «По дням», «Что исправить» с подбором
// замены, отсутствия, «Мои дежурства», плашка ознакомления. Открытая версия — в адресе (?s=).
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Link, useOutletContext, useSearchParams } from 'react-router-dom';
import { ApiError, type Me } from '../../api/client';
import { dkeys, dutyApi, type DutyIssue, type Schedule, type Substitution } from '../../api/duty';
import { settingsApi } from '../../api/settings';
import { Select } from '../../components/Select';
import { useToast } from '../../components/Toast';
import { Modal } from '../vulns/Dialogs';
import { DutyByDays, DutyGrid, type DutySlot } from './DutyGrid';
import { ImportDialog } from './ImportDialog';
import { NowCard } from './NowCard';
import { StatusPanel } from './StatusPanel';
import { CancelSubstitutionDialog, SubstituteDialog, SubstitutionsPanel } from './Substitutions';
import { dayLong, dayMonth, ddmm, defaultSeries, fmtHours, plural, STATUS_LABEL } from './logic';
import '../../styles/duty.css';
import { LoadError, SkeletonBlock } from '../../components/TableState';

const narrow = () => typeof window !== 'undefined' && window.matchMedia?.('(max-width: 700px)').matches;

export function DutyPage() {
  const me = useOutletContext<Me>();
  const manage = me.permissions.includes('duty.manage');
  const [params, setParams] = useSearchParams();
  const series = useQuery({ queryKey: dkeys.series, queryFn: dutyApi.series, refetchInterval: 5 * 60_000 }); // «сегодня» в открытой вкладке меняется после полуночи
  const my = useQuery({ queryKey: dkeys.my, queryFn: dutyApi.my });
  const picked = params.get('s');
  const fallback = series.data ? defaultSeries(series.data.items, series.data.today)?.defaultId : undefined;
  const id = picked || fallback;
  const [view, setView] = useState<'grid' | 'days'>(narrow() ? 'days' : 'grid');
  const [importing, setImporting] = useState(false);

  return (
    <>
      <div className="head">
        <div>
          <h1>Дежурство SOC</h1>
          <p>График дежурств на месяц: портал сам проверяет, что каждые сутки закрыты, и считает часы. Для подписи выгружается утверждённая форма.</p>
        </div>
        {manage && (
          <div className="row">
            <button className="btn" type="button" onClick={() => setImporting(true)}>Импортировать утверждённый</button>
            <Link className="btn" to="/duty/settings">Настройки раздела</Link>
          </div>
        )}
      </div>
      <AckBanners items={my.data?.pendingAck ?? []} />
      <MyDuties data={my.data} />
      {series.isError && <LoadError message={series.error.message} onRetry={() => void series.refetch()} />}
      {series.data && (manage || series.data.items.length > 0) && (
        <div className="tabs page-tabs duty-tabs" role="tablist" aria-label="Графики">
          {series.data.items.map((x) => {
            const sel = x.versions.some((v) => v.id === id);
            return (
              <button key={x.seriesId} type="button" role="tab" aria-selected={sel} onClick={() => setParams({ s: x.defaultId })}>
                {x.monthLabel}{x.periodStart.endsWith('-01') ? '' : ` (с ${Number(x.periodStart.slice(8))})`} · {STATUS_LABEL[x.status]}
              </button>
            );
          })}
          {manage && <Link role="tab" aria-selected={false} to="/duty/new">+ Новый график</Link>}
        </div>
      )}
      {series.data && series.data.items.length === 0 && (
        <section className="panel pad">
          <p>Графиков пока нет. {manage ? <>Создайте <Link to="/duty/new">новый график</Link> или импортируйте утверждённый файл прошлого месяца — новый график продолжит его цикл.</> : 'График создаёт сотрудник с правом «Дежурство SOC: графики».'}</p>
        </section>
      )}
      {importing && series.data && <ImportDialog today={series.data.today} onClose={() => setImporting(false)} onDone={(s) => { setImporting(false); setParams({ s: s.id }); }} />}
      {id && series.data && <ScheduleView key={id} id={id} today={series.data.today} view={view} setView={setView} onOpen={(sid) => setParams(sid ? { s: sid } : {})} />}
    </>
  );
}

/** «Ознакомьтесь с графиком на <месяц>» — по каждому действующему графику, где вы дежурный и ещё не отметились. */
function AckBanners({ items }: { items: { id: string; monthLabel: string; versionNo: number }[] }) {
  const qc = useQueryClient();
  const toast = useToast();
  const ack = useMutation({
    mutationFn: (id: string) => dutyApi.ack(id),
    onSuccess: async (s) => { await qc.invalidateQueries({ queryKey: dkeys.all }); toast(`Отмечено: вы ознакомлены с графиком на ${s.monthLabel.toLowerCase()}`); },
    onError: (e: Error) => toast(e.message),
  });
  return (
    <>
      {items.map((x) => (
        <div key={x.id} className="note duty-ack" role="status">
          <span>Ознакомьтесь с графиком на {x.monthLabel.toLowerCase()}{x.versionNo > 1 ? ` (версия ${x.versionNo})` : ''}.</span>
          <button className="btn primary sm" type="button" disabled={ack.isPending} onClick={() => ack.mutate(x.id)}>Ознакомлен</button>
        </div>
      ))}
    </>
  );
}

function MyDuties({ data }: { data: Awaited<ReturnType<typeof dutyApi.my>> | undefined }) {
  if (!data || (!data.upcoming.length && !data.pendingAck.length)) return null;
  return (
    <section className="panel duty-my" aria-label="Мои дежурства">
      <h2>Мои дежурства</h2>
      <ul>
        {data.upcoming.slice(0, 5).map((u) => (
          <li key={`${u.scheduleId}${u.start}`}>
            <span className={`dd-l ${u.shift.letter === 'Н' ? 'n' : 'd'}`} aria-hidden="true">{u.shift.letter}</span>
            <b>{u.shift.name}</b> {dayMonth(u.startLocal.date)} {u.startLocal.time} → {dayMonth(u.endLocal.date)} {u.endLocal.time}
            {u.replaces && <span className="hint">замена, в графике {u.replaces.name}</span>}
          </li>
        ))}
      </ul>
    </section>
  );
}

function ScheduleView({ id, today, view, setView, onOpen }: { id: string; today: string; view: 'grid' | 'days'; setView: (v: 'grid' | 'days') => void; onOpen: (id: string) => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery({ queryKey: dkeys.schedule(id), queryFn: () => dutyApi.schedule(id) });
  const [conflict, setConflict] = useState(false);
  const [absenceFor, setAbsenceFor] = useState<{ date: string; userId: string } | null>(null);
  const [replace, setReplace] = useState<DutyIssue | null>(null);
  const [refill, setRefill] = useState(false);
  const [substitute, setSubstitute] = useState<{ slot: DutySlot | null } | null>(null);
  const [cancelSub, setCancelSub] = useState<Substitution | null>(null);

  const apply = (s: Schedule) => {
    qc.setQueryData(dkeys.schedule(s.id), s);
    void qc.invalidateQueries({ queryKey: dkeys.series });
  };
  const onError = (e: Error) => {
    if (e instanceof ApiError && e.status === 409 && e.code === 'VERSION_CONFLICT') setConflict(true);
    else toast(e.message);
  };
  const substituted = (s: Schedule, text: string) => {
    apply(s);
    for (const queryKey of [dkeys.now, dkeys.my, ['duty', 'substitutes']]) void qc.invalidateQueries({ queryKey });
    setSubstitute(null);
    setCancelSub(null);
    toast(text);
  };
  const cell = useMutation({
    mutationFn: (v: { date: string; userId: string; shiftId: string | null }) => dutyApi.setCell(id, { ...v, version: q.data?.version ?? 0 }),
    onSuccess: apply,
    onError,
  });
  const removeAbsence = useMutation({
    mutationFn: (absenceId: string) => dutyApi.removeAbsence(id, absenceId, q.data?.version ?? 0),
    onSuccess: (s) => { apply(s); toast('Отсутствие снято'); },
    onError,
  });

  useEffect(() => { setConflict(false); }, [q.data?.version]);

  if (q.isPending) return <SkeletonBlock />;
  if (q.isError) return <LoadError message={q.error.message} onRetry={() => void q.refetch()} />;
  const s = q.data;
  const gaps = s.checks.issues.filter((i) => i.blocking);
  const rests = s.checks.issues.filter((i) => !i.blocking);

  return (
    <>
      {conflict && (
        <div className="note duty-conflict" role="alert">
          <span>График уже изменил другой пользователь.</span>
          <button className="btn sm" type="button" onClick={() => { setConflict(false); void q.refetch(); }}>Перечитать</button>
        </div>
      )}
      <div className="kpis duty-cards">
        <NowCard />
        <div className={`kpi${s.checks.blocking ? ' bad' : s.checks.warnings ? ' warn' : ''}`} data-testid="duty-check-card">
          <span className="l">Проверка графика</span>
          <span className="v">{s.checks.blocking ? `${s.checks.gapDays || s.checks.blocking}` : '✓'}</span>
          <span className="src">
            {s.checks.blocking
              ? s.checks.gapDays ? `${plural(s.checks.gapDays, 'день', 'дня', 'дней')} без смены` : `${plural(s.checks.blocking, 'проблема', 'проблемы', 'проблем')}`
              : 'Все сутки закрыты'}
            {s.checks.warnings ? ` · отдых меньше нормы: ${s.checks.warnings}` : ''}
          </span>
        </div>
        <div className="kpi">
          <span className="l">Ротация</span>
          <span className="duty-rot">{s.template?.name ?? (s.imported ? 'Импортирован из файла' : 'Своя ротация')}</span>
          <span className="src">{s.previous ? `Предыдущий график: ${s.previous.label}` : 'Предыдущего графика нет'}</span>
        </div>
      </div>

      <StatusPanel s={s} today={today} onApplied={apply} onOpen={onOpen} onConflict={() => setConflict(true)} />

      <section className="panel duty-sheet" aria-label="График">
        <div className="panel-h duty-sheet-h">
          <div>
            <h2>{s.label}{s.versionNo > 1 ? `, версия ${s.versionNo}` : ''} <span className="duty-today" data-testid="duty-today">Сегодня: {dayLong(today)}</span></h2>
            <p className="hint duty-legend">
              Как читать день: <b>н</b> — ночь, которая заканчивается в 10:00 этого числа (началась в 22:00 накануне), <b>д</b> — день 10:00–22:00, <b>О</b> — отсутствие.
              {s.canEdit && ' Щелчок или клавиши Н, Д, О, Delete; стрелки — по половинам. Ручные правки обведены.'}
              {s.canSubstitute && ' Щелчок по смене — поставить замену.'}
              {s.substitutions.some((x) => !x.cancelledAt) && <> Зачёркнутая буква — смену отдал, буква с <span className="dg-mark" aria-hidden="true">⇄</span> — заменяет, → — итог по факту.</>}
            </p>
          </div>
          <div className="row">
            {s.canEdit && s.template && <button className="btn sm" type="button" onClick={() => setRefill(true)}>Перезаполнить по ротации</button>}
            <div className="seg" role="group" aria-label="Вид">
              <button type="button" aria-pressed={view === 'grid'} onClick={() => setView('grid')}>Сетка</button>
              <button type="button" aria-pressed={view === 'days'} onClick={() => setView('days')}>По дням</button>
            </div>
          </div>
        </div>
        {view === 'grid'
          ? <DutyGrid s={s} today={today} busy={cell.isPending} actions={{
            setCell: (date, userId, shiftId) => cell.mutate({ date, userId, shiftId }),
            absence: (date, userId) => setAbsenceFor({ date, userId }),
            substitute: (slot) => setSubstitute({ slot }),
            notice: toast,
          }} />
          : <DutyByDays s={s} today={today} onSubstitute={(slot) => setSubstitute({ slot })} />}
        <p className="hint duty-tail">22:00–24:00 {dayMonth(s.periodEnd)} закрывает ночь на {dayMonth(nextDay(s.periodEnd))} — она в следующем графике.</p>
        <div className="duty-norm hint">
          Норма периода по производственному календарю — ориентир: {fmtHours(s.checks.normHours)} ч (рабочие дни × 8 ч минус 1 ч перед праздником). Для сменного графика точная норма — при суммированном учёте.
        </div>
      </section>

      <SubstitutionsPanel s={s} onAdd={() => setSubstitute({ slot: null })} onCancel={setCancelSub} />

      <section className="panel duty-issues" aria-label="Что исправить">
        <h2>Что исправить{s.status === 'draft' ? ' перед утверждением' : ''}</h2>
        {!gaps.length && !rests.length && <p className="hint">Замечаний нет: все сутки закрыты, отдых не меньше нормы.</p>}
        {gaps.length > 0 && (
          <>
            <h3>Пробел — блокирует отправку</h3>
            <ul className="duty-issue-list">
              {gaps.map((i) => (
                <li key={`${i.kind}${i.date}${i.shiftId}${i.userIds.join()}`} className="bad">
                  <span>{i.message}</span>
                  {s.canEdit && i.kind === 'gap' && i.shiftId && <button className="btn sm" type="button" onClick={() => setReplace(i)}>Подобрать замену</button>}
                </li>
              ))}
            </ul>
          </>
        )}
        {rests.length > 0 && (
          <>
            <h3>Отдых — предупреждение</h3>
            <ul className="duty-issue-list">
              {rests.map((i) => <li key={`${i.date}${i.userIds.join()}`} className="warn"><span>{i.message}</span></li>)}
            </ul>
            {s.status === 'draft' && <p className="hint">Отправить на утверждение можно, но с комментарием — почему так.</p>}
          </>
        )}
      </section>

      <section className="panel duty-abs" aria-label="Отсутствия">
        <div className="row between">
          <h2>Отсутствия</h2>
          {s.canEdit && <button className="btn sm" type="button" onClick={() => setAbsenceFor({ date: s.periodStart, userId: s.members[0]?.userId ?? '' })}>Добавить отсутствие</button>}
        </div>
        {!s.absences.length && <p className="hint">Нет: отпуска, командировки и больничные на период не отмечены.</p>}
        <ul className="duty-abs-list">
          {s.absences.map((a) => (
            <li key={a.id}>
              <b>{s.members.find((m) => m.userId === a.userId)?.shortName ?? '—'}</b> — {a.kind.value.toLowerCase()} {ddmm(a.dateFrom)}–{ddmm(a.dateTo)}{a.comment ? ` · ${a.comment}` : ''}
              {s.canEdit && <button className="btn ghost sm" type="button" disabled={removeAbsence.isPending} onClick={() => removeAbsence.mutate(a.id)}>Снять</button>}
            </li>
          ))}
        </ul>
      </section>

      {substitute && !cancelSub && <SubstituteDialog s={s} today={today} initial={substitute.slot} onClose={() => setSubstitute(null)} onDone={substituted} onCancel={setCancelSub} />}
      {cancelSub && <CancelSubstitutionDialog x={cancelSub} onClose={() => setCancelSub(null)} onDone={(x) => substituted(x, 'Замена отменена')} />}
      {refill && <RefillDialog s={s} onClose={() => setRefill(false)} onDone={(x) => { apply(x); setRefill(false); }} onConflict={() => { setRefill(false); setConflict(true); }} />}
      {absenceFor && <AbsenceDialog s={s} initial={absenceFor} onClose={() => setAbsenceFor(null)} onDone={(x) => { apply(x); setAbsenceFor(null); }} onConflict={() => { setAbsenceFor(null); setConflict(true); }} />}
      {replace && <ReplaceDialog s={s} issue={replace} onClose={() => setReplace(null)} onPick={(userId) => {
        if (replace.shiftId) cell.mutate({ date: replace.date, userId, shiftId: replace.shiftId }, { onSuccess: () => toast('Смена поставлена') });
        setReplace(null);
      }} />}
    </>
  );
}

const nextDay = (iso: string) => new Date(Date.parse(`${iso}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);

function AbsenceDialog({ s, initial, onClose, onDone, onConflict }: {
  s: Schedule; initial: { date: string; userId: string }; onClose: () => void; onDone: (s: Schedule) => void; onConflict: () => void;
}) {
  const toast = useToast();
  const kinds = useQuery({ queryKey: ['settings', 'items', 'duty_absence_kinds'], queryFn: () => settingsApi.items('duty_absence_kinds', false) });
  const [userId, setUserId] = useState(initial.userId);
  const [from, setFrom] = useState(initial.date);
  const [to, setTo] = useState(initial.date);
  const [kindId, setKindId] = useState('');
  const [comment, setComment] = useState('');
  const kind = kindId || kinds.data?.items[0]?.id || '';
  const save = useMutation({
    mutationFn: () => dutyApi.addAbsence(s.id, { userId, dateFrom: from, dateTo: to, kindId: kind, comment, version: s.version }),
    onSuccess: (r) => { toast(r.removedShifts ? `Отсутствие отмечено, снято смен: ${r.removedShifts}` : 'Отсутствие отмечено'); onDone(r.schedule); },
    onError: (e) => (e instanceof ApiError && e.code === 'VERSION_CONFLICT' ? onConflict() : undefined),
  });
  return (
    <Modal title="Отсутствие" sub="Отпуск, командировка или больничный занимает даты целиком: смены на эти даты снимутся." onClose={onClose}
      footer={<>
        <button className="btn" type="button" onClick={onClose}>Отмена</button>
        <button className="btn primary" type="button" disabled={!userId || !kind || from > to || save.isPending} onClick={() => save.mutate()}>Отметить</button>
      </>}>
      <label className="fd-label">Дежурный
        <Select className="inp" value={userId} onChange={(e) => setUserId(e.target.value)} aria-label="Дежурный">
          {s.members.map((m) => <option key={m.userId} value={m.userId}>{m.fullName}</option>)}
        </Select>
      </label>
      <label className="fd-label">Вид
        <Select className="inp" value={kind} onChange={(e) => setKindId(e.target.value)} aria-label="Вид отсутствия">
          {kinds.data?.items.map((k) => <option key={k.id} value={k.id}>{k.value}</option>)}
        </Select>
      </label>
      <div className="row">
        <label className="fd-label grow">С <input className="inp" type="date" min={s.periodStart} max={s.periodEnd} value={from} onChange={(e) => setFrom(e.target.value)} aria-label="С даты" /></label>
        <label className="fd-label grow">По <input className="inp" type="date" min={s.periodStart} max={s.periodEnd} value={to} onChange={(e) => setTo(e.target.value)} aria-label="По дату" /></label>
      </div>
      <label className="fd-label">Комментарий <input className="inp" value={comment} maxLength={500} onChange={(e) => setComment(e.target.value)} aria-label="Комментарий" /></label>
      {save.isError && <p className="form-error">{save.error.message}</p>}
    </Modal>
  );
}

/** «Перезаполнить по ротации»: сначала счёт изменений, применение — после подтверждения; ручные ячейки не трогаются. */
function RefillDialog({ s, onClose, onDone, onConflict }: { s: Schedule; onClose: () => void; onDone: (s: Schedule) => void; onConflict: () => void }) {
  const toast = useToast();
  const plan = useQuery({ queryKey: ['duty', 'refill', s.id, s.version], queryFn: () => dutyApi.refill(s.id, false, s.version), gcTime: 0 });
  const go = useMutation({
    mutationFn: () => dutyApi.refill(s.id, true, s.version),
    onSuccess: (r) => { if (r.schedule) { toast('Сетка перезаполнена по ротации'); onDone(r.schedule); } },
    onError: (e) => (e instanceof ApiError && e.code === 'VERSION_CONFLICT' ? onConflict() : undefined),
  });
  const p = plan.data;
  const none = p && !p.add && !p.change && !p.remove;
  return (
    <Modal title="Перезаполнить по ротации" sub={`Шаблон «${s.template?.name ?? ''}». Ручные правки сохранятся.`} onClose={onClose}
      footer={<>
        <button className="btn" type="button" onClick={onClose}>Отмена</button>
        <button className="btn primary" type="button" disabled={!p || none || go.isPending} onClick={() => go.mutate()}>Перезаполнить</button>
      </>}>
      {plan.isPending && <p className="hint">Считаем изменения…</p>}
      {plan.isError && <p className="form-error">{plan.error.message}</p>}
      {p && (none
        ? <p>Сетка уже совпадает с ротацией — менять нечего.</p>
        : <ul className="duty-refill" data-testid="refill-plan">
          <li>Добавится смен: <b>{p.add}</b></li>
          <li>Изменится: <b>{p.change}</b></li>
          <li>Снимется: <b>{p.remove}</b></li>
          <li className="hint">Ручных ячеек сохранится: {p.manualKept}</li>
        </ul>)}
      {go.isError && !(go.error instanceof ApiError && go.error.code === 'VERSION_CONFLICT') && <p className="form-error">{go.error.message}</p>}
    </Modal>
  );
}

function ReplaceDialog({ s, issue, onClose, onPick }: { s: Schedule; issue: DutyIssue; onClose: () => void; onPick: (userId: string) => void }) {
  const shiftId = issue.shiftId ?? '';
  const q = useQuery({ queryKey: dkeys.candidates(s.id, issue.date, shiftId), queryFn: () => dutyApi.candidates(s.id, issue.date, shiftId) });
  return (
    <Modal title="Подобрать замену" sub={issue.message} onClose={onClose} footer={<button className="btn" type="button" onClick={onClose}>Закрыть</button>}>
      {q.isPending && <p className="hint">Подбираем…</p>}
      {q.isError && <LoadError message={q.error.message} onRetry={() => void q.refetch()} />}
      {q.data && !q.data.items.length && <p className="hint">Свободных дежурных нет: все в смене или отсутствуют в эту дату.</p>}
      {q.data && q.data.items.some((i) => i.shortRest) && <p className="note">С отдыхом не меньше {q.data.minRestHours} ч никого нет — свободные в эту дату:</p>}
      <ul className="duty-cand">
        {q.data?.items.map((c) => (
          <li key={c.userId}>
            <span><b>{c.shortName}</b> <span className="hint">{c.restHours === null ? 'других смен рядом нет' : `отдых ${fmtHours(c.restHours)} ч`}</span>
              {c.shortRest && <span className="chip high">отдых будет меньше {q.data?.minRestHours} ч</span>}</span>
            <button className="btn sm primary" type="button" onClick={() => onPick(c.userId)}>Поставить</button>
          </li>
        ))}
      </ul>
    </Modal>
  );
}
