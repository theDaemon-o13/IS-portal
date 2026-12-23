// Мастер «Новый график» (/duty/new, docs/specs/duty.md, п. 3; задание, п. 6): период → ротация → дежурные и порядок
// (перетаскивание и «выше / ниже», фаза — «в первый день») → отсутствия → подписи → предпросмотр 8 дней и итог проверок.
// Генератор и проверки — на backend (POST /duty/wizard/preview), здесь только форма.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useState } from 'react';
import { Link, Navigate, useNavigate, useOutletContext } from 'react-router-dom';
import type { Me } from '../../api/client';
import { dkeys, dutyApi, type Wizard, type WizardPreview } from '../../api/duty';
import { settingsApi } from '../../api/settings';
import { Select } from '../../components/Select';
import { useToast } from '../../components/Toast';
import { dayMonth, ddmm, fmtHours, halves, plural, WEEKDAY_SHORT } from './logic';
import { monthEnd, move, phaseForStep, sameSteps, stepOnStart } from './wizard-logic';
import '../../styles/duty.css';
import { LoadError, SkeletonBlock } from '../../components/TableState';

type Step = string | null;
interface MemberRow { userId: string; formName: string; formPosition: string; phase: number | null }
interface AbsenceRow { key: number; userId: string; dateFrom: string; dateTo: string; kindId: string; comment: string }

export function DutyNewPage() {
  const me = useOutletContext<Me>();
  if (!me.permissions.includes('duty.manage')) return <Navigate to="/duty" replace />;
  return <Wizardy />;
}

function Wizardy() {
  const [start, setStart] = useState<string | undefined>(undefined);
  const q = useQuery({ queryKey: dkeys.wizard(start ?? ''), queryFn: () => dutyApi.wizard(start) });
  if (q.isPending) return <SkeletonBlock />;
  if (q.isError) return <LoadError message={q.error.message} onRetry={() => void q.refetch()} />;
  return <WizardForm key={q.data.periodStart} w={q.data} onPeriodStart={setStart} />;
}

function WizardForm({ w, onPeriodStart }: { w: Wizard; onPeriodStart: (iso: string) => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const navigate = useNavigate();
  const kinds = useQuery({ queryKey: ['settings', 'items', 'duty_absence_kinds'], queryFn: () => settingsApi.items('duty_absence_kinds', false) });
  const firstTemplate = w.templates.find((t) => t.id === w.previous?.templateId) ?? w.templates[0];
  const [periodEnd, setPeriodEnd] = useState(w.periodEnd);
  const [steps, setSteps] = useState<Step[]>(firstTemplate?.steps ?? []);
  const [members, setMembers] = useState<MemberRow[]>(w.members.map((m) => ({ ...m, phase: null })));
  const [absences, setAbsences] = useState<AbsenceRow[]>([]);
  const [sig, setSig] = useState(w.signatures);
  const [drag, setDrag] = useState<number | null>(null);
  const [preview, setPreview] = useState<WizardPreview | null>(null);
  const [previewError, setPreviewError] = useState('');

  const template = w.templates.find((t) => sameSteps(t.steps, steps)) ?? null;
  const L = steps.length;
  const shiftByCode = new Map(w.shifts.map((s) => [s.code, s]));
  const shiftById = new Map(w.shifts.map((s) => [s.id, s]));
  const stepLabel = (c: Step) => (c ? shiftByCode.get(c)?.letter ?? '?' : '—');
  const names = new Map(w.users.map((u) => [u.id, u]));
  const free = w.users.filter((u) => !members.some((m) => m.userId === u.id));

  const body = useMemo(() => ({
    periodStart: w.periodStart, periodEnd, steps,
    members: members.map((m) => ({ userId: m.userId, phase: m.phase })),
    absences: absences.map((a) => ({ userId: a.userId, dateFrom: a.dateFrom, dateTo: a.dateTo })),
  }), [w.periodStart, periodEnd, steps, members, absences]);

  // Предпросмотр пересчитывается после каждой правки (с задержкой, чтобы не спрашивать на каждую букву).
  useEffect(() => {
    if (!L || !steps.some(Boolean)) { setPreview(null); return undefined; }
    let live = true;
    const t = setTimeout(() => {
      dutyApi.wizardPreview(body).then((p) => { if (live) { setPreview(p); setPreviewError(''); } }, (e: Error) => { if (live) setPreviewError(e.message); });
    }, 250);
    return () => { live = false; clearTimeout(t); };
  }, [body, L, steps]);

  const phaseOf = (userId: string) => preview?.members.find((m) => m.userId === userId);
  const create = useMutation({
    mutationFn: () => dutyApi.create({
      ...body,
      templateId: template?.id ?? null,
      members: members.map((m) => ({ userId: m.userId, formName: m.formName, formPosition: m.formPosition, phase: m.phase ?? phaseOf(m.userId)?.phase ?? null })),
      absences: absences.map(({ key: _k, ...a }) => ({ ...a, kindId: a.kindId || kinds.data?.items[0]?.id || '' })),
      ...sig,
    }),
    onSuccess: async (s) => {
      await qc.invalidateQueries({ queryKey: dkeys.all });
      toast(`Черновик графика ${s.label} создан`);
      navigate(`/duty?s=${s.id}`);
    },
  });

  const setMember = (i: number, patch: Partial<MemberRow>) => setMembers((list) => list.map((m, k) => (k === i ? { ...m, ...patch } : m)));
  const cycle = (i: number) => {
    const opts: Step[] = [...halves(w.shifts).map((s) => s.code), null];
    setSteps((list) => list.map((c, k) => (k === i ? opts[(opts.indexOf(c) + 1) % opts.length] ?? null : c)));
  };
  const originText = (userId: string) => {
    const p = phaseOf(userId);
    if (!p) return '';
    if (p.origin === 'continued') return `Цикл продолжен с графика за ${preview?.previous?.monthLabel.toLowerCase() ?? 'прошлый месяц'}`;
    if (p.origin === 'order_mismatch') return 'Прошлый график не совпал с шаблоном — по порядку строк';
    if (p.origin === 'manual') return 'Задано вручную';
    return 'По порядку строк';
  };

  return (
    <>
      <div className="head">
        <div>
          <h1>Новый график</h1>
          <p>Период, ротация и дежурные. Портал заполнит сетку по циклу; потом её можно поправить вручную.</p>
        </div>
        <div className="row"><Link className="btn" to="/duty">Отмена</Link></div>
      </div>

      <section className="panel dw-sec" aria-label="Период">
        <h2>1. Период</h2>
        <div className="row dw-period">
          <label className="fd-label">С
            <input className="inp" type="date" value={w.periodStart} onChange={(e) => e.target.value && onPeriodStart(e.target.value)} aria-label="Начало периода" />
          </label>
          <label className="fd-label">По
            <input className="inp" type="date" min={w.periodStart} max={monthEnd(w.periodStart)} value={periodEnd} onChange={(e) => setPeriodEnd(e.target.value)} aria-label="Конец периода" />
          </label>
        </div>
        <p className="hint">График — в пределах одного месяца. {w.previous ? `Предыдущий: ${w.previous.label}.` : 'Предыдущего графика нет — цикл начнётся по порядку строк.'}</p>
      </section>

      <section className="panel dw-sec" aria-label="Ротация">
        <h2>2. Ротация</h2>
        <div className="row">
          <label className="fd-label">Шаблон
            <Select className="inp" value={template?.id ?? ''} onChange={(e) => { const t = w.templates.find((x) => x.id === e.target.value); if (t) setSteps(t.steps); }} aria-label="Шаблон ротации">
              {!template && <option value="">Свой цикл</option>}
              {w.templates.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </Select>
          </label>
        </div>
        <div className="dw-steps" role="group" aria-label="Шаги цикла">
          {steps.map((c, i) => (
            <button key={i} type="button" className={`dw-step${c ? ` ${shiftByCode.get(c)?.startsAt && shiftByCode.get(c)?.endsAt && (shiftByCode.get(c)?.startsAt ?? '') > (shiftByCode.get(c)?.endsAt ?? '') ? 'n' : 'd'}` : ''}`}
              title={`Шаг ${i + 1}: ${c ? shiftByCode.get(c)?.name ?? c : 'без смены'} — щелчок меняет`} aria-label={`Шаг ${i + 1}: ${c ? shiftByCode.get(c)?.name ?? c : 'без смены'}`} onClick={() => cycle(i)}>
              <span className="dw-step-n">{i + 1}</span>{stepLabel(c)}
            </button>
          ))}
          <button type="button" className="btn ghost sm" disabled={steps.length >= 31} onClick={() => setSteps((s) => [...s, null])}>+ день</button>
          <button type="button" className="btn ghost sm" disabled={steps.length <= 1} onClick={() => setSteps((s) => s.slice(0, -1))}>− день</button>
        </div>
        <p className="hint">Столбец — день: буква смены, которая заканчивается в этот день, или «—» без смены. Щелчок по дню меняет смену.</p>
        {preview && (
          <ul className="dw-rests">
            {preview.rests.map((r) => (
              <li key={`${r.from}-${r.to}`} className={r.short ? 'warn' : ''}>
                {stepLabel(steps[r.from] ?? null)} (день {r.from + 1}) → {stepLabel(steps[r.to] ?? null)} (день {r.to + 1}): отдых {fmtHours(r.hours)} ч{r.short ? ` — меньше ${preview.minRestHours} ч` : ''}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="panel dw-sec" aria-label="Дежурные">
        <h2>3. Дежурные и порядок</h2>
        {!members.length && <p className="hint">Добавьте дежурных: порядок строк задаёт сдвиг цикла, если прошлого графика нет.</p>}
        <ol className="dw-members">
          {members.map((m, i) => {
            const p = phaseOf(m.userId);
            const cur = m.phase ?? p?.phase ?? null;
            const step = cur === null || !L ? '' : String(stepOnStart(w.periodStart, cur, L));
            return (
              <li key={m.userId} draggable onDragStart={() => setDrag(i)} onDragOver={(e) => e.preventDefault()}
                onDrop={() => { if (drag !== null) setMembers((list) => move(list, drag, i)); setDrag(null); }}
                className={drag === i ? 'dragging' : ''} data-testid={`member-${m.userId}`}>
                <span className="dw-grip" aria-hidden="true">⋮⋮</span>
                <div className="dw-m-main">
                  <b>{names.get(m.userId)?.fullName ?? m.formName}</b>
                  <span className="hint">{originText(m.userId)}</span>
                </div>
                <label className="fd-label">В форме
                  <input className="inp" value={m.formName} maxLength={120} onChange={(e) => setMember(i, { formName: e.target.value })} aria-label={`ФИО в форме: ${m.formName}`} />
                </label>
                <label className="fd-label">Должность
                  <input className="inp" value={m.formPosition} maxLength={200} placeholder={w.defaultPosition} onChange={(e) => setMember(i, { formPosition: e.target.value })} aria-label={`Должность: ${m.formName}`} />
                </label>
                <label className="fd-label">В первый день
                  <Select className="inp" value={step} onChange={(e) => setMember(i, { phase: phaseForStep(w.periodStart, Number(e.target.value), L) })} aria-label={`Шаг цикла в первый день: ${m.formName}`}>
                    {steps.map((c, k) => <option key={k} value={String(k)}>день {k + 1} цикла: {stepLabel(c)}</option>)}
                  </Select>
                </label>
                <div className="dw-m-act">
                  <button type="button" className="btn ghost sm" disabled={i === 0} onClick={() => setMembers((list) => move(list, i, i - 1))} aria-label={`Выше: ${m.formName}`}>Выше</button>
                  <button type="button" className="btn ghost sm" disabled={i === members.length - 1} onClick={() => setMembers((list) => move(list, i, i + 1))} aria-label={`Ниже: ${m.formName}`}>Ниже</button>
                  {m.phase !== null && <button type="button" className="btn ghost sm" onClick={() => setMember(i, { phase: null })}>Сбросить</button>}
                  <button type="button" className="btn ghost sm" onClick={() => setMembers((list) => list.filter((_, k) => k !== i))} aria-label={`Убрать: ${m.formName}`}>Убрать</button>
                </div>
              </li>
            );
          })}
        </ol>
        {free.length > 0 && (
          <label className="fd-label dw-add">Добавить дежурного
            <Select className="inp" value="" onChange={(e) => {
              const u = w.users.find((x) => x.id === e.target.value);
              if (u) setMembers((list) => [...list, { userId: u.id, formName: u.formName, formPosition: w.defaultPosition, phase: null }]);
            }} aria-label="Добавить дежурного">
              <option value="">Выберите сотрудника…</option>
              {free.map((u) => <option key={u.id} value={u.id}>{u.fullName}</option>)}
            </Select>
          </label>
        )}
      </section>

      <section className="panel dw-sec" aria-label="Отсутствия">
        <h2>4. Отсутствия</h2>
        <p className="hint">Отпуска и командировки на период: в эти даты смены не ставятся.</p>
        {absences.map((a) => (
          <div key={a.key} className="row dw-abs">
            <Select className="inp" value={a.userId} onChange={(e) => setAbsences((l) => l.map((x) => (x.key === a.key ? { ...x, userId: e.target.value } : x)))} aria-label="Кто отсутствует">
              {members.map((m) => <option key={m.userId} value={m.userId}>{m.formName}</option>)}
            </Select>
            <Select className="inp" value={a.kindId || kinds.data?.items[0]?.id || ''} onChange={(e) => setAbsences((l) => l.map((x) => (x.key === a.key ? { ...x, kindId: e.target.value } : x)))} aria-label="Вид отсутствия">
              {kinds.data?.items.map((k) => <option key={k.id} value={k.id}>{k.value}</option>)}
            </Select>
            <input className="inp" type="date" min={w.periodStart} max={periodEnd} value={a.dateFrom} onChange={(e) => setAbsences((l) => l.map((x) => (x.key === a.key ? { ...x, dateFrom: e.target.value } : x)))} aria-label="С даты" />
            <input className="inp" type="date" min={w.periodStart} max={periodEnd} value={a.dateTo} onChange={(e) => setAbsences((l) => l.map((x) => (x.key === a.key ? { ...x, dateTo: e.target.value } : x)))} aria-label="По дату" />
            <button type="button" className="btn ghost sm" onClick={() => setAbsences((l) => l.filter((x) => x.key !== a.key))}>Убрать</button>
          </div>
        ))}
        <button type="button" className="btn sm" disabled={!members.length} onClick={() => setAbsences((l) => [...l, { key: Date.now(), userId: members[0]?.userId ?? '', dateFrom: w.periodStart, dateTo: w.periodStart, kindId: '', comment: '' }])}>Добавить отсутствие</button>
      </section>

      <section className="panel dw-sec" aria-label="Подписи">
        <h2>5. Подписи</h2>
        <p className="hint">{w.previous ? 'Скопированы из предыдущего графика.' : 'Попадут в выгрузку по утверждённой форме.'}</p>
        <div className="dw-sig">
          <label className="fd-label">Должность утверждающего <textarea className="inp" rows={2} value={sig.approverTitle} maxLength={300} onChange={(e) => setSig({ ...sig, approverTitle: e.target.value })} /></label>
          <label className="fd-label">Утверждающий <input className="inp" value={sig.approverName} maxLength={200} onChange={(e) => setSig({ ...sig, approverName: e.target.value })} /></label>
          <label className="fd-label">Составил <input className="inp" value={sig.preparedByName} maxLength={200} onChange={(e) => setSig({ ...sig, preparedByName: e.target.value })} /></label>
        </div>
      </section>

      <section className="panel dw-sec" aria-label="Предпросмотр">
        <h2>Предпросмотр: первые 8 дней</h2>
        {previewError && <p className="form-error">{previewError}</p>}
        {!preview && !previewError && <p className="hint">Задайте цикл и дежурных.</p>}
        {preview && (
          <>
            <div className="duty-grid-wrap">
              <table className="duty-grid dw-preview">
                <thead>
                  <tr>
                    <th scope="col" className="dg-name">Дежурный</th>
                    {preview.preview.dates.map((d) => <th scope="col" key={d} className="dg-day"><span className="dg-n">{Number(d.slice(8))}</span><span className="dg-w">{WEEKDAY_SHORT[((new Date(`${d}T00:00:00Z`).getUTCDay() + 6) % 7) + 1]}</span></th>)}
                  </tr>
                </thead>
                <tbody>
                  {members.map((m) => (
                    <tr key={m.userId}>
                      <th scope="row" className="dg-name">{m.formName}</th>
                      {preview.preview.dates.map((d) => {
                        const abs = absences.some((a) => a.userId === m.userId && a.dateFrom <= d && d <= a.dateTo);
                        const c = preview.preview.cells.find((x) => x.date === d && x.userId === m.userId);
                        const s = c ? shiftById.get(c.shiftId) : undefined;
                        const night = s ? s.startsAt > s.endsAt : false;
                        return <td key={d} className={`dg-half dw-cell${s ? ` on ${night ? 'n' : 'd'}` : ''}${abs ? ' abs' : ''}`} title={s ? `${s.name} ${dayMonth(d)}` : abs ? 'Отсутствие' : ''}>{abs ? 'О' : s?.letter ?? ''}</td>;
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className={`dw-summary ${preview.checks.blocking ? 'bad' : preview.checks.warnings ? 'warn' : 'ok'}`} data-testid="wizard-checks">
              {preview.checks.blocking
                ? `Весь период: ${preview.checks.gapDays ? `${preview.checks.gapDays} ${plural(preview.checks.gapDays, 'день', 'дня', 'дней')} без смены` : `${preview.checks.blocking} ${plural(preview.checks.blocking, 'проблема', 'проблемы', 'проблем')}`} — поправьте после создания.`
                : 'Весь период: все сутки закрыты.'}
              {preview.checks.warnings ? ` Отдых меньше нормы: ${preview.checks.warnings}.` : ''}
            </p>
            {preview.checks.issues.length > 0 && (
              <ul className="duty-issue-list">
                {preview.checks.issues.slice(0, 6).map((i) => <li key={`${i.kind}${i.date}${i.shiftId}${i.userIds.join()}`} className={i.blocking ? 'bad' : 'warn'}><span>{i.message}</span></li>)}
                {preview.checks.issues.length > 6 && <li className="hint">…и ещё {preview.checks.issues.length - 6}</li>}
              </ul>
            )}
          </>
        )}
        {create.isError && <p className="form-error">{create.error.message}</p>}
        <div className="row end">
          <span className="hint">{w.periodStart === periodEnd ? ddmm(w.periodStart) : `${ddmm(w.periodStart)}–${ddmm(periodEnd)}`}, {members.length} {plural(members.length, 'дежурный', 'дежурных', 'дежурных')}</span>
          <button className="btn primary" type="button" disabled={!members.length || !steps.some(Boolean) || create.isPending || members.some((m) => !m.formName.trim())} onClick={() => create.mutate()}>Создать черновик</button>
        </div>
      </section>
    </>
  );
}
