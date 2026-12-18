// «Импортировать утверждённый»: файл .xlsx формы → предпросмотр (что прочитано, сопоставление ФИО с подсказкой по
// фамилии, месяц, если его нет в заголовке, дата утверждения и подписи) → график сразу «Утверждён», файл — вложением.
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { dkeys, dutyApi, type ImportPreview, type Schedule } from '../../api/duty';
import type { FileInfo } from '../../api/files';
import { FileUpload } from '../../components/files/FileUpload';
import { Select } from '../../components/Select';
import { useToast } from '../../components/Toast';
import { Modal } from '../vulns/Dialogs';
import { ddmmyyyy, plural } from './logic';

const MONTHS = ['январь', 'февраль', 'март', 'апрель', 'май', 'июнь', 'июль', 'август', 'сентябрь', 'октябрь', 'ноябрь', 'декабрь'];

export function ImportDialog({ today, onClose, onDone }: { today: string; onClose: () => void; onDone: (s: Schedule) => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [files, setFiles] = useState<FileInfo[]>([]);
  const [p, setP] = useState<ImportPreview | null>(null);
  const [match, setMatch] = useState<Record<number, string>>({});
  const [year, setYear] = useState(Number(today.slice(0, 4)));
  const [month, setMonth] = useState(Number(today.slice(5, 7)) - 1);
  const [approvedOn, setApprovedOn] = useState(today);
  const [sig, setSig] = useState({ approverTitle: '', approverName: '', preparedByName: '' });

  const preview = useMutation({
    mutationFn: (fileId: string) => dutyApi.importPreview(fileId),
    onSuccess: (r) => {
      setP(r);
      setMatch(Object.fromEntries(r.rows.filter((x) => x.match).map((x) => [x.line, x.match ?? ''])));
      setSig({ approverTitle: r.approverTitle, approverName: r.approverName, preparedByName: r.preparedByName });
    },
  });
  const apply = useMutation({
    mutationFn: () => {
      if (!p) throw new Error('Нет предпросмотра');
      return dutyApi.importApply({
        fileId: p.fileId, year: p.period ? null : year, month: p.period ? null : month, approvedOn, ...sig,
        members: p.rows.map((r) => ({ line: r.line, userId: match[r.line] || null })),
      });
    },
    onSuccess: async (s) => {
      await qc.invalidateQueries({ queryKey: dkeys.all });
      toast(`График ${s.label} импортирован и утверждён`);
      onDone(s);
    },
  });
  const unmatched = p ? p.rows.filter((r) => !match[r.line]).length : 0;
  const picked = Object.values(match).filter(Boolean);
  const dup = picked.length !== new Set(picked).size;

  return (
    <Modal wide title="Импорт утверждённого графика" sub="Файл .xlsx по утверждённой форме. Смены читаются по тексту ячеек в строках «Шаб» и «Рӯз», заливка не важна." onClose={onClose}
      footer={<>
        <button className="btn" type="button" onClick={onClose}>Отмена</button>
        <button className="btn primary" type="button" disabled={!p || !!p.overlap || unmatched > 0 || dup || !approvedOn || apply.isPending} onClick={() => apply.mutate()}>Импортировать</button>
      </>}>
      <FileUpload label="Файл графика" accept=".xlsx" allowed={['xlsx']} multiple={false} value={files} required
        onChange={(f) => { setFiles(f); setP(null); const first = f[0]; if (first) preview.mutate(first.id); }} />
      {preview.isPending && <p className="hint">Читаем файл…</p>}
      {preview.isError && <p className="form-error">{preview.error.message}</p>}
      {p && (
        <div className="di-body" data-testid="import-preview">
          <p>
            Лист «{p.sheet}»: {p.rows.length} {plural(p.rows.length, 'дежурный', 'дежурных', 'дежурных')}, дни {p.dayNumbers[0]}–{p.dayNumbers[p.dayNumbers.length - 1]}
            {p.period ? `, период ${ddmmyyyy(p.period.periodStart)}–${ddmmyyyy(p.period.periodEnd)}.` : '.'}
          </p>
          {p.overlap && <p className="form-error">{p.overlap}. Импорт невозможен.</p>}
          {p.warnings.map((w) => <p key={w} className="note">{w}</p>)}
          {!p.period && (
            <div className="row">
              <label className="fd-label">Месяц
                <Select className="inp" value={String(month)} onChange={(e) => setMonth(Number(e.target.value))} aria-label="Месяц графика">
                  {MONTHS.map((m, i) => <option key={m} value={String(i)}>{m}</option>)}
                </Select>
              </label>
              <label className="fd-label">Год <input className="inp" type="number" min={2000} max={2100} value={year} onChange={(e) => setYear(Number(e.target.value))} aria-label="Год графика" /></label>
            </div>
          )}
          <table className="cat-tbl di-rows">
            <thead><tr><th scope="col">В форме</th><th scope="col">Смен</th><th scope="col">Сотрудник портала</th></tr></thead>
            <tbody>
              {p.rows.map((r) => (
                <tr key={r.line}>
                  <td><b>{r.formName}</b><div className="hint">{r.formPosition}</div></td>
                  <td className="num">ночей {r.nights.length}, дней {r.days.length}</td>
                  <td>
                    <Select className="inp" value={match[r.line] ?? ''} onChange={(e) => setMatch((m) => ({ ...m, [r.line]: e.target.value }))} aria-label={`Сотрудник для «${r.formName}»`}>
                      <option value="">Не сопоставлен</option>
                      {r.suggestions.length > 0 && r.suggestions.map((u) => <option key={`s${u.userId}`} value={u.userId}>{u.fullName} — подсказка</option>)}
                      {p.users.filter((u) => !r.suggestions.some((x) => x.userId === u.id)).map((u) => <option key={u.id} value={u.id}>{u.fullName}</option>)}
                    </Select>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {unmatched > 0 && <p className="hint">Без сопоставления всех строк импорт не применяется: осталось {unmatched}.</p>}
          {dup && <p className="form-error">Один сотрудник выбран для двух строк.</p>}
          <div className="dw-sig">
            <label className="fd-label">Дата утверждения <input className="inp" type="date" max={today} value={approvedOn} onChange={(e) => setApprovedOn(e.target.value)} aria-label="Дата утверждения" /></label>
            <label className="fd-label">Утверждающий <input className="inp" value={sig.approverName} maxLength={200} onChange={(e) => setSig({ ...sig, approverName: e.target.value })} /></label>
            <label className="fd-label">Составил <input className="inp" value={sig.preparedByName} maxLength={200} onChange={(e) => setSig({ ...sig, preparedByName: e.target.value })} /></label>
          </div>
          <label className="fd-label">Должность утверждающего <input className="inp" value={sig.approverTitle} maxLength={300} onChange={(e) => setSig({ ...sig, approverTitle: e.target.value })} /></label>
        </div>
      )}
      {apply.isError && <p className="form-error">{apply.error.message}</p>}
    </Modal>
  );
}
