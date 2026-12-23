// «Дежурство SOC» → «Настройки раздела» (1.15.0, docs/specs/duty.md, п. 10). Правила (порог отдыха, ночные часы,
// полоса на мониторе) и тексты утверждённой формы — duty.manage; шаблоны ротации — duty.manage; справочник
// «Смены SOC» — settings.manage (тот же блок, что в «Справочниках»). Видят все с ib.work, правят — по праву.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Link, useOutletContext } from 'react-router-dom';
import { ApiError, type Me } from '../../api/client';
import { dkeys, dutyApi, type DutySettings, type ShiftTypes } from '../../api/duty';
import { useToast } from '../../components/Toast';
import { fmtHours } from './logic';
import '../../styles/duty.css';
import { LoadError } from '../../components/TableState';

type Form = DutySettings['form'];
type Rules = DutySettings['rules'];
type Shift = ShiftTypes['items'][number];

const FORM_FIELDS: [keyof Omit<Form, 'months'>, string][] = [
  ['title', 'Заголовок графика'],
  ['approveCaption', 'Гриф утверждения'],
  ['approverTitle', 'Должность утверждающего (по умолчанию)'],
  ['colNumber', 'Колонка «№»'],
  ['colName', 'Колонка «ФИО»'],
  ['colPosition', 'Колонка «Должность»'],
  ['colShift', 'Колонка «Смена»'],
  ['colDays', 'Шапка дней'],
  ['preparedCaption', 'Подпись «Подготовил»'],
  ['acquaintedCaption', 'Подпись «Ознакомлены»'],
  ['defaultPosition', 'Должность дежурного (по умолчанию)'],
];

const errText = (e: unknown) => (e instanceof ApiError && e.status === 409 ? 'Настройки уже изменил другой пользователь — страница обновлена, повторите' : e instanceof Error ? e.message : String(e));

export function DutySettingsPage() {
  const me = useOutletContext<Me>();
  const manage = me.permissions.includes('duty.manage');
  const catalogs = me.permissions.includes('settings.manage');
  const q = useQuery({ queryKey: dkeys.settings, queryFn: dutyApi.settings });

  return (
    <>
      <div className="head">
        <div>
          <h1>Настройки раздела</h1>
          <p>Правила проверки графика, тексты утверждённой формы и шаблоны ротации.{manage ? '' : ' Изменять их может начальник ИБ (право «Дежурство SOC: графики»).'}</p>
        </div>
        <div className="row"><Link className="btn" to="/duty">К графику</Link></div>
      </div>
      {q.isError && <LoadError message={q.error.message} onRetry={() => void q.refetch()} />}
      {q.data && <RulesSection s={q.data} edit={manage} />}
      {q.data && <FormSection s={q.data} edit={manage} />}
      <TemplatesSection edit={manage} />
      {catalogs && <ShiftsSection />}
    </>
  );
}

function useSaved() {
  const qc = useQueryClient();
  const toast = useToast();
  return {
    ok: (s: DutySettings, msg: string) => { qc.setQueryData(dkeys.settings, s); void qc.invalidateQueries({ queryKey: dkeys.all }); toast(msg); },
    fail: (e: unknown) => { toast(errText(e)); void qc.invalidateQueries({ queryKey: dkeys.settings }); },
  };
}

function RulesSection({ s, edit }: { s: DutySettings; edit: boolean }) {
  const [d, setD] = useState<Rules>(s.rules);
  useEffect(() => setD(s.rules), [s.rules]);
  const saved = useSaved();
  const save = useMutation({ mutationFn: () => dutyApi.setRules({ rules: d, version: s.rulesVersion }), onSuccess: (r) => saved.ok(r, 'Правила сохранены'), onError: saved.fail });
  const dirty = JSON.stringify(d) !== JSON.stringify(s.rules);
  return (
    <section className="panel dw-sec" aria-label="Правила">
      <h2>Правила</h2>
      <div className="row ds-set-row">
        <label className="fd-label">Отдых между сменами не меньше, ч
          <input className="inp" type="number" min={0} max={96} value={d.minRestHours} disabled={!edit} aria-label="Порог отдыха, часов"
            onChange={(e) => setD({ ...d, minRestHours: Math.max(0, Math.min(96, Number(e.target.value) || 0)) })} />
        </label>
        <label className="fd-label">Ночные часы с
          <input className="inp" type="time" value={d.nightFrom} disabled={!edit} aria-label="Ночные часы с" onChange={(e) => e.target.value && setD({ ...d, nightFrom: e.target.value })} />
        </label>
        <label className="fd-label">до
          <input className="inp" type="time" value={d.nightTo} disabled={!edit} aria-label="Ночные часы до" onChange={(e) => e.target.value && setD({ ...d, nightTo: e.target.value })} />
        </label>
      </div>
      <label className="chk"><input type="checkbox" checked={d.monitor} disabled={!edit} onChange={(e) => setD({ ...d, monitor: e.target.checked })} /> Полоса «Дежурный SOC» на экране мониторинга</label>
      <p className="hint">Короткий отдых — предупреждение в «Проверке графика», не запрет. Ночные часы считаются в выгрузке для анализа.</p>
      {edit && <button className="btn primary" type="button" disabled={!dirty || save.isPending} onClick={() => save.mutate()}>Сохранить правила</button>}
    </section>
  );
}

function FormSection({ s, edit }: { s: DutySettings; edit: boolean }) {
  const [d, setD] = useState<Form>(s.form);
  useEffect(() => setD(s.form), [s.form]);
  const saved = useSaved();
  const save = useMutation({ mutationFn: () => dutyApi.setForm({ form: d, version: s.formVersion }), onSuccess: (r) => saved.ok(r, 'Тексты формы сохранены'), onError: saved.fail });
  const dirty = JSON.stringify(d) !== JSON.stringify(s.form);
  return (
    <section className="panel dw-sec" aria-label="Тексты формы">
      <h2>Тексты утверждённой формы</h2>
      <p className="hint">Так выглядит шапка и подписи в выгрузке «По форме». По этим же текстам (и по прежнему написанию) импорт находит таблицу в утверждённом файле.</p>
      <div className="ds-form-grid">
        {FORM_FIELDS.map(([k, label]) => (
          <label key={k} className="fd-label">{label}
            <input className="inp" value={d[k]} disabled={!edit} aria-label={label} onChange={(e) => setD({ ...d, [k]: e.target.value })} />
          </label>
        ))}
      </div>
      <fieldset className="ds-months" disabled={!edit}>
        <legend>Названия месяцев в заголовке</legend>
        {d.months.map((m, i) => (
          <input key={i} className="inp" value={m} aria-label={`Месяц ${i + 1}`} onChange={(e) => setD({ ...d, months: d.months.map((x, j) => (j === i ? e.target.value : x)) })} />
        ))}
      </fieldset>
      {edit && <button className="btn primary" type="button" disabled={!dirty || save.isPending} onClick={() => save.mutate()}>Сохранить тексты</button>}
    </section>
  );
}

function TemplatesSection({ edit }: { edit: boolean }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [archived, setArchived] = useState(false);
  const list = useQuery({ queryKey: dkeys.templates(archived), queryFn: () => dutyApi.templates(archived) });
  // Коды смен — из мастера (он доступен с duty.manage, справочник смен — только settings.manage).
  const wiz = useQuery({ queryKey: dkeys.wizard(''), queryFn: () => dutyApi.wizard(), enabled: edit });
  const shifts = wiz.data?.shifts ?? [];
  const [name, setName] = useState('');
  const [steps, setSteps] = useState<(string | null)[]>([]);
  const done = (msg: string) => { void qc.invalidateQueries({ queryKey: ['duty', 'templates'] }); void qc.invalidateQueries({ queryKey: ['duty', 'wizard'] }); toast(msg); };
  const create = useMutation({
    mutationFn: () => dutyApi.createTemplate({ name, steps }),
    onSuccess: () => { done(`Шаблон «${name.trim()}» добавлен`); setName(''); setSteps([]); },
    onError: (e: Error) => toast(e.message),
  });
  const update = useMutation({
    mutationFn: (v: { id: string; archived: boolean; version: number }) => dutyApi.updateTemplate(v.id, v),
    onSuccess: (_r, v) => done(v.archived ? 'Шаблон в архиве' : 'Шаблон возвращён из архива'),
    onError: (e: Error) => toast(errText(e)),
  });
  const letter = (code: string | null) => (code ? shifts.find((x) => x.code === code)?.letter ?? code : '—');
  const cycle = (code: string | null) => { const order = [...shifts.map((x) => x.code), null]; return order[(order.indexOf(code) + 1) % order.length] ?? null; };
  return (
    <section className="panel dw-sec" aria-label="Шаблоны ротации">
      <h2>Шаблоны ротации</h2>
      <label className="chk"><input type="checkbox" checked={archived} onChange={(e) => setArchived(e.target.checked)} /> Показать архив</label>
      <ul className="ds-templates">
        {list.data?.items.map((t) => (
          <li key={t.id} className={t.archived ? 'archived' : ''}>
            <div className="min0">
              <b>{t.name}</b>{t.system && <span className="m"> · системный</span>}{t.archived && <span className="m"> · в архиве</span>}
              <div className="m">Цикл {t.steps.length} {t.steps.length === 1 ? 'день' : t.steps.length < 5 ? 'дня' : 'дней'}: {t.steps.map((x) => (x ? x : '—')).join(' · ')} · отдых {t.rests.map((h) => `${fmtHours(h)} ч`).join(', ') || '—'}</div>
            </div>
            {edit && !t.system && (
              <button className="btn sm" type="button" disabled={update.isPending} onClick={() => update.mutate({ id: t.id, archived: !t.archived, version: t.version })}>{t.archived ? 'Вернуть' : 'В архив'}</button>
            )}
          </li>
        ))}
      </ul>
      {edit && shifts.length > 0 && (
        <div className="ds-new-template">
          <h3>Новый шаблон</h3>
          <label className="fd-label">Название
            <input className="inp" value={name} maxLength={200} aria-label="Название шаблона" onChange={(e) => setName(e.target.value)} />
          </label>
          <div className="row" role="group" aria-label="Цикл шаблона">
            {steps.map((x, i) => (
              <button key={i} type="button" className={`dw-step${x === 'night' ? ' n' : x === 'day' ? ' d' : ''}`} aria-label={`День ${i + 1}: ${x ? shifts.find((s) => s.code === x)?.name ?? x : 'отдых'}`}
                onClick={() => setSteps(steps.map((y, j) => (j === i ? cycle(y) : y)))}>
                <span className="dw-step-n">{i + 1}</span>{letter(x)}
              </button>
            ))}
            <button className="btn sm" type="button" disabled={steps.length >= 31} onClick={() => setSteps([...steps, null])}>+ день</button>
            {steps.length > 0 && <button className="btn ghost sm" type="button" onClick={() => setSteps(steps.slice(0, -1))}>− день</button>}
          </div>
          <p className="hint">Щелчок по дню меняет смену по кругу: {shifts.map((x) => `${x.letter} — ${x.name.toLowerCase()}`).join(', ')}, «—» — отдых.</p>
          <button className="btn primary" type="button" disabled={!name.trim() || !steps.length || create.isPending} onClick={() => create.mutate()}>Добавить шаблон</button>
        </div>
      )}
    </section>
  );
}

const EMPTY_SHIFT = { code: '', letter: '', name: '', formName: '', formCaption: '', startsAt: '08:00', endsAt: '20:00', required: false };

function ShiftsSection() {
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery({ queryKey: dkeys.shiftTypes, queryFn: dutyApi.shiftTypes });
  const [editing, setEditing] = useState<Shift | 'new' | null>(null);
  const done = (msg: string) => { void qc.invalidateQueries({ queryKey: dkeys.all }); setEditing(null); toast(msg); };
  const archive = useMutation({
    mutationFn: (x: Shift) => dutyApi.updateShiftType(x.id, { archived: !x.archived, version: x.version }),
    onSuccess: (_r, x) => done(x.archived ? `Смена «${x.name}» возвращена` : `Смена «${x.name}» в архиве`),
    onError: (e: Error) => toast(errText(e)),
  });
  return (
    <section className="panel dw-sec" aria-label="Смены SOC">
      <h2>Смены SOC</h2>
      <p className="hint">Справочник смен (право «Справочники»). Время смены, которая уже стоит в графиках, не меняется — заведите новую и отправьте старую в архив.</p>
      <div className="tbl-wrap">
        <table className="ds-shifts">
          <thead><tr><th scope="col">Буква</th><th scope="col">Смена</th><th scope="col">Время</th><th scope="col">Часов</th><th scope="col">В форме</th><th scope="col">Каждые сутки</th><th scope="col">В графиках</th><th scope="col" /></tr></thead>
          <tbody>
            {q.data?.items.map((x) => (
              <tr key={x.id} className={x.archived ? 'archived' : ''}>
                <td className="mono">{x.letter}</td>
                <td>{x.name}{x.archived && <span className="m"> · в архиве</span>}</td>
                <td className="mono">{x.startsAt}–{x.endsAt}</td>
                <td className="mono">{fmtHours(x.hours)}{x.nightHours ? ` (ночных ${fmtHours(x.nightHours)})` : ''}</td>
                <td>{x.formName} · <span className="pre">{x.formCaption}</span></td>
                <td>{x.required ? 'да' : 'нет'}</td>
                <td className="mono">{x.used}</td>
                <td className="row">
                  <button className="btn sm" type="button" onClick={() => setEditing(x)}>Изменить</button>
                  <button className="btn ghost sm" type="button" disabled={archive.isPending} onClick={() => archive.mutate(x)}>{x.archived ? 'Вернуть' : 'В архив'}</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {editing ? <ShiftForm shift={editing === 'new' ? null : editing} onDone={done} onCancel={() => setEditing(null)} /> : (
        <button className="btn" type="button" onClick={() => setEditing('new')}>Добавить смену</button>
      )}
    </section>
  );
}

function ShiftForm({ shift, onDone, onCancel }: { shift: Shift | null; onDone: (msg: string) => void; onCancel: () => void }) {
  const toast = useToast();
  const [d, setD] = useState(shift ? { code: shift.code, letter: shift.letter, name: shift.name, formName: shift.formName, formCaption: shift.formCaption, startsAt: shift.startsAt, endsAt: shift.endsAt, required: shift.required } : EMPTY_SHIFT);
  const save = useMutation({
    mutationFn: async () => {
      const { code, ...rest } = d;
      if (shift) await dutyApi.updateShiftType(shift.id, { ...rest, version: shift.version });
      else await dutyApi.createShiftType({ ...rest, code });
    },
    onSuccess: () => onDone(shift ? `Смена «${d.name}» сохранена` : `Смена «${d.name}» добавлена`),
    onError: (e: Error) => toast(errText(e)),
  });
  const timeLocked = !!shift && shift.used > 0;
  const field = (k: 'letter' | 'name' | 'formName', label: string, max: number) => (
    <label className="fd-label">{label}<input className="inp" value={d[k]} maxLength={max} aria-label={label} onChange={(e) => setD({ ...d, [k]: e.target.value })} /></label>
  );
  return (
    <form className="ds-shift-form" aria-label={shift ? `Смена «${shift.name}»` : 'Новая смена'} onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
      <div className="ds-form-grid">
        {!shift && <label className="fd-label">Код (латиницей)<input className="inp" value={d.code} maxLength={31} aria-label="Код смены" onChange={(e) => setD({ ...d, code: e.target.value })} /></label>}
        {field('letter', 'Буква в сетке', 2)}
        {field('name', 'Название', 60)}
        <label className="fd-label">Начало<input className="inp" type="time" value={d.startsAt} disabled={timeLocked} aria-label="Начало смены" onChange={(e) => setD({ ...d, startsAt: e.target.value })} /></label>
        <label className="fd-label">Конец<input className="inp" type="time" value={d.endsAt} disabled={timeLocked} aria-label="Конец смены" onChange={(e) => setD({ ...d, endsAt: e.target.value })} /></label>
        {field('formName', 'Строка в форме', 40)}
        <label className="fd-label">Подпись ячейки в форме<textarea className="inp" rows={2} value={d.formCaption} maxLength={60} aria-label="Подпись ячейки в форме" onChange={(e) => setD({ ...d, formCaption: e.target.value })} /></label>
      </div>
      <label className="chk"><input type="checkbox" checked={d.required} onChange={(e) => setD({ ...d, required: e.target.checked })} /> Обязательна каждые сутки (без неё — «Нет смены» в проверке)</label>
      {timeLocked && <p className="hint">Смена стоит в графиках ({shift?.used}) — время не меняется.</p>}
      <div className="row">
        <button className="btn primary" type="submit" disabled={save.isPending || !d.name.trim() || !d.letter.trim() || (!shift && !d.code.trim())}>{shift ? 'Сохранить' : 'Добавить'}</button>
        <button className="btn" type="button" onClick={onCancel}>Отмена</button>
      </div>
    </form>
  );
}
