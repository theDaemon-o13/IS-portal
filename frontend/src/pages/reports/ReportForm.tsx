import { useMutation, useQuery } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { reportsApi, repKeys, type NewReport, type Report, type ReportType } from '../../api/reports';
import { Overlay } from '../../components/Overlay';
import { Select } from '../../components/Select';
import { defaultTitle, lastQuarter, quarterOf, quarterRange } from './logic';

const localToday = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

/**
 * Новый отчёт или правка черновика. Тип после создания не меняется; у исправления смены (версия 2 и дальше) дата и смена
 * тоже. Версия карточки берётся при открытии формы: чужая правка за это время — 409, введённое остаётся в форме.
 */
export function ReportForm({ report, initialType, onDone, onClose }: { report?: Report; initialType?: ReportType; onDone: (r: Report) => void; onClose: () => void }) {
  const today = localToday();
  const options = useQuery({ queryKey: repKeys.options, queryFn: reportsApi.options });
  const types = options.data?.types ?? [];
  const [picked, setPicked] = useState<ReportType | undefined>(initialType);
  const type = report?.type ?? types.find((t) => t.type === picked)?.type ?? types[0]?.type;
  const [start, setStart] = useState(report?.periodStart ?? today);
  const [end, setEnd] = useState(report?.periodEnd ?? today);
  const [quarter, setQuarter] = useState(() => (report?.type === 'quarterly' ? quarterOf(report.periodStart) : lastQuarter(today)));
  const [shiftId, setShiftId] = useState(report?.shiftTypeId ?? '');
  const [dutyId, setDutyId] = useState<string | null>(report?.dutyUser?.id ?? null);
  const [dutyTouched, setDutyTouched] = useState(!!report);
  const [title, setTitle] = useState<string | null>(report?.title ?? null);
  const [f, setF] = useState({
    summary: report?.summary ?? '', url: report?.onlyofficeUrl ?? '',
    subject: report?.letter.subject ?? '', to: report?.letter.to ?? '', number: report?.letter.number ?? '', on: report?.letter.on ?? '', body: report?.letter.body ?? '',
  });
  const set = (p: Partial<typeof f>) => setF((s) => ({ ...s, ...p }));

  const shifts = options.data?.shifts ?? [];
  // Смена в архиве: у прежнего черновика остаётся в списке, чтобы правка не сменила её молча.
  const shiftOptions = report?.shiftTypeId && !shifts.some((s) => s.id === report.shiftTypeId) ? [{ id: report.shiftTypeId, name: report.shiftName ?? 'Смена в архиве' }, ...shifts] : shifts;
  const shift = shiftId || shiftOptions[0]?.id || '';
  const fixed = !!report && report.versionNo > 1;
  // Дежурный — из действующего графика, пока его не выбрали вручную.
  const duty = useQuery({ queryKey: ['reports', 'duty', start, shift], queryFn: () => reportsApi.duty(start, shift), enabled: type === 'soc_shift' && !dutyTouched && !!start && !!shift });
  const dutyUser = dutyTouched ? dutyId : duty.data?.user?.id ?? null;
  const people = options.data?.people ?? [];
  const dutyPeople = report?.dutyUser && !people.some((p) => p.id === report.dutyUser?.id) ? [report.dutyUser, ...people] : people;

  const period = type === 'quarterly' ? quarterRange(quarter.year, quarter.quarter) : { periodStart: start, periodEnd: type === 'soc_shift' ? start : end };
  const auto = type ? defaultTitle({ type, ...period, shiftName: shiftOptions.find((s) => s.id === shift)?.name ?? null }) : '';
  const shownTitle = title ?? auto;

  const save = useMutation({
    mutationFn: () => {
      const common = {
        title: shownTitle, summary: f.summary, onlyofficeUrl: f.url.trim(),
        letter: { subject: f.subject, to: f.to, number: f.number, on: f.on || null, body: f.body },
        ...(fixed ? {} : period),
        ...(type === 'soc_shift' ? { ...(fixed ? {} : { shiftTypeId: shift }), dutyUserId: dutyUser } : {}),
      };
      return report ? reportsApi.update(report.id, { version: report.version, ...common }) : reportsApi.create({ type, ...common, ...period } as NewReport);
    },
    onSuccess: onDone,
  });
  const submit = (e: FormEvent) => { e.preventDefault(); save.mutate(); };
  const years = Array.from({ length: 6 }, (_, i) => Number(today.slice(0, 4)) - i);
  if (!years.includes(quarter.year)) years.push(quarter.year);

  return (
    <Overlay>
      <div className="backdrop" role="presentation">
        <form className="modal wide panel task-form rep-form" role="dialog" aria-modal="true" aria-labelledby="rf-title" onSubmit={submit}
          onKeyDown={(e) => { if (e.key === 'Escape' && !e.defaultPrevented && !save.isPending) onClose(); }}>
          <h2 id="rf-title">{report ? `Правка: ${report.typeLabel.toLowerCase()} № ${report.number}` : 'Новый отчёт'}</h2>
          {options.isError && <div className="form-error" role="alert">{options.error.message}</div>}
          <div className="rep-grid">
            {!report && (
              <label>Тип
                <Select className="inp" value={type ?? ''} onChange={(e) => { setPicked(e.target.value as ReportType); setTitle(null); }}>
                  {types.map((t) => <option key={t.type} value={t.type}>{t.label}</option>)}
                </Select>
              </label>
            )}
            {type === 'soc_shift' && (
              <>
                <label>Дата смены<input className="inp" type="date" required disabled={fixed} value={start} onChange={(e) => setStart(e.target.value)} /></label>
                <label>Смена
                  <Select className="inp" value={shift} disabled={fixed} onChange={(e) => setShiftId(e.target.value)}>
                    {shiftOptions.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                  </Select>
                </label>
                <label>Дежурный
                  <Select className="inp" value={dutyUser ?? ''} onChange={(e) => { setDutyTouched(true); setDutyId(e.target.value || null); }}>
                    <option value="">Не указан</option>
                    {dutyPeople.map((p) => <option key={p.id} value={p.id}>{p.fullName}</option>)}
                  </Select>
                </label>
              </>
            )}
            {type === 'quarterly' && (
              <>
                <label>Квартал
                  <Select className="inp" value={String(quarter.quarter)} onChange={(e) => setQuarter({ ...quarter, quarter: Number(e.target.value) })}>
                    {[1, 2, 3, 4].map((n) => <option key={n} value={n}>{n} квартал</option>)}
                  </Select>
                </label>
                <label>Год
                  <Select className="inp" value={String(quarter.year)} onChange={(e) => setQuarter({ ...quarter, year: Number(e.target.value) })}>
                    {years.map((y) => <option key={y} value={y}>{y}</option>)}
                  </Select>
                </label>
              </>
            )}
            {type && type !== 'soc_shift' && type !== 'quarterly' && (
              <>
                <label>Период с<input className="inp" type="date" required value={start} onChange={(e) => setStart(e.target.value)} /></label>
                <label>по<input className="inp" type="date" required min={start} value={end} onChange={(e) => setEnd(e.target.value)} /></label>
              </>
            )}
          </div>
          {type === 'soc_shift' && <p className="hint">Ночная смена относится к дате, в которую заканчивается. Дежурный подставляется из действующего графика.</p>}
          {!report && types.find((t) => t.type === type)?.restricted && <p className="note">Этот отчёт увидят только вы, другие сотрудники с правом «Отчёты: ведение» и те, кому вы откроете доступ.</p>}
          <label>Название<input className="inp" required maxLength={1000} value={shownTitle} onChange={(e) => setTitle(e.target.value)} /></label>
          <label>Краткое содержание<textarea className="inp" rows={4} maxLength={10_000} value={f.summary} onChange={(e) => set({ summary: e.target.value })} /></label>
          <label>Ссылка OnlyOffice<input className="inp" type="url" maxLength={2000} value={f.url} onChange={(e) => set({ url: e.target.value })} /></label>
          <fieldset className="rep-letter">
            <legend>Письмо</legend>
            <label>Тема<input className="inp" maxLength={1000} value={f.subject} onChange={(e) => set({ subject: e.target.value })} /></label>
            <label>Кому<input className="inp" maxLength={2000} value={f.to} onChange={(e) => set({ to: e.target.value })} /></label>
            <div className="rep-grid">
              <label>Номер<input className="inp" maxLength={200} value={f.number} onChange={(e) => set({ number: e.target.value })} /></label>
              <label>Дата<input className="inp" type="date" value={f.on} onChange={(e) => set({ on: e.target.value })} /></label>
            </div>
            <label>Текст<textarea className="inp" rows={6} maxLength={40_000} value={f.body} onChange={(e) => set({ body: e.target.value })} /></label>
            <p className="hint">Портал письмо не отправляет: поля можно скопировать из карточки.</p>
          </fieldset>
          {save.isError && <div className="form-error" role="alert">{save.error.message}</div>}
          <div className="row end">
            <button className="btn" type="button" disabled={save.isPending} onClick={onClose}>Отмена</button>
            <button className="btn primary" type="submit" disabled={save.isPending || !type || !shownTitle.trim() || (type === 'soc_shift' && !shift)}>{report ? 'Сохранить' : 'Создать черновик'}</button>
          </div>
        </form>
      </div>
    </Overlay>
  );
}
