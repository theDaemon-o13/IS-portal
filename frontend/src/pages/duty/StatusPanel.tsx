// Статус графика и действия (docs/specs/duty.md, п. 5–6): черновик → «Отправить на утверждение» → на утверждении →
// «Отметить утверждённым» (дата, скан — желательно) → утверждён → «Изменить график» (версия N+1) → прежняя «Заменён».
// Изменение можно и «Применить без новой подписи» — сразу, с причиной (1.20.0, ADR-0063).
// Ниже — файлы, версии, «Что изменилось» и ознакомление дежурных.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { ApiError } from '../../api/client';
import { dkeys, dutyApi, type Schedule } from '../../api/duty';
import { filesApi, type FileInfo } from '../../api/files';
import { FileUpload } from '../../components/files/FileUpload';
import { useToast } from '../../components/Toast';
import { Modal } from '../vulns/Dialogs';
import { ddmm, ddmmyyyy, plural } from './logic';
import { LoadError } from '../../components/TableState';

const SCAN_EXT = ['pdf', 'png', 'jpg', 'jpeg'];
const when = (iso: string) => new Date(iso).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });

type Dialog = 'submit' | 'return' | 'approve' | 'scan' | 'archive' | 'revise' | 'amend' | null;

export function StatusPanel({ s, today, onApplied, onOpen, onConflict }: {
  s: Schedule; today: string; onApplied: (s: Schedule) => void; onOpen: (id: string) => void; onConflict: () => void;
}) {
  const qc = useQueryClient();
  const toast = useToast();
  const [dialog, setDialog] = useState<Dialog>(null);
  const [showDiff, setShowDiff] = useState(false);
  const onError = (e: Error) => {
    if (e instanceof ApiError && e.code === 'VERSION_CONFLICT') { setDialog(null); onConflict(); }
  };
  const done = (x: Schedule, text: string) => { setDialog(null); onApplied(x); void qc.invalidateQueries({ queryKey: dkeys.all }); toast(text); };
  const revise = useMutation({ mutationFn: () => dutyApi.revise(s.id, s.version), onSuccess: (x) => { done(x, `Создан черновик версии ${x.versionNo}`); onOpen(x.id); }, onError });
  const archive = useMutation({
    mutationFn: () => dutyApi.archive(s.id, s.version),
    onSuccess: async () => { setDialog(null); await qc.invalidateQueries({ queryKey: dkeys.all }); toast('Черновик удалён'); onOpen(s.effective?.id ?? ''); },
    onError,
  });
  const acked = s.members.filter((m) => m.acknowledgedAt).length;
  const showAcks = s.status === 'approved' || s.status === 'superseded';

  return (
    <section className="panel duty-status" aria-label="Статус графика">
      <div className="ds-top">
        <div className="ds-info">
          <span className={`chip duty-st ${s.status}`}>{s.statusLabel}</span>
          <span>Версия {s.versionNo}</span>
          {s.amended && <span className="chip med">Изменён без новой подписи</span>}
          {s.imported && <span className="hint">импортирован из файла</span>}
          {s.submittedAt && s.status !== 'draft' && <span className="hint">отправлен {when(s.submittedAt)}{s.submittedBy ? `, ${s.submittedBy.fullName}` : ''}</span>}
          {s.approvedOn && s.amended && <span className="hint">применён {ddmmyyyy(s.approvedOn)}{s.approvedMarkedBy ? ` (${s.approvedMarkedBy.fullName})` : ''}</span>}
          {s.approvedOn && !s.amended && <span className="hint">утверждён {ddmmyyyy(s.approvedOn)}{s.approvedMarkedBy ? ` (отметил ${s.approvedMarkedBy.fullName})` : ''}</span>}
        </div>
        {s.canManage && (
          <div className="row ds-actions">
            {s.status === 'draft' && (
              <>
                <button className="btn ghost sm" type="button" onClick={() => setDialog('archive')}>Удалить черновик</button>
                {s.canAmend && <button className="btn sm" type="button" disabled={s.checks.blocking > 0} title={s.checks.blocking ? 'Сначала закройте пробелы в «Что исправить»' : undefined} onClick={() => setDialog('amend')}>Применить без новой подписи</button>}
                <button className="btn primary sm" type="button" disabled={s.checks.blocking > 0} title={s.checks.blocking ? 'Сначала закройте пробелы в «Что исправить»' : undefined} onClick={() => setDialog('submit')}>Отправить на утверждение</button>
              </>
            )}
            {s.status === 'pending' && (
              <>
                <button className="btn sm" type="button" onClick={() => setDialog('return')}>Вернуть в черновик</button>
                <button className="btn primary sm" type="button" onClick={() => setDialog('approve')}>Отметить утверждённым</button>
              </>
            )}
            {s.status === 'approved' && !s.scanFile && <button className="btn sm" type="button" onClick={() => setDialog('scan')}>Приложить скан</button>}
            {s.status === 'approved' && !s.newer && <button className="btn sm" type="button" onClick={() => setDialog('revise')}>Изменить график</button>}
          </div>
        )}
      </div>
      {s.status === 'draft' && s.checks.blocking > 0 && <p className="hint">{s.canAmend ? 'Применить или отправить на утверждение' : 'Отправить на утверждение'} можно, когда все сутки закрыты.</p>}
      {s.amended && (
        <p className="note">Причина: {s.amended.reason.replace(/\.$/, '')}.{s.amended.signedVersion && <> Утверждённая форма — у версии {s.amended.signedVersion.versionNo}. <button className="btn ghost sm" type="button" onClick={() => onOpen(s.amended?.signedVersion?.id ?? '')}>Открыть</button></>}</p>
      )}
      {s.status === 'pending' && <p className="hint">Правка закрыта. Выгрузите форму, подпишите и отметьте утверждённым.</p>}
      {s.status === 'draft' && s.comment && <p className="note">Комментарий при возврате: {s.comment}</p>}
      {s.status === 'pending' && s.comment && <p className="note">Комментарий при отправке: {s.comment}</p>}
      {s.newer && <p className="note">Есть версия {s.newer.versionNo} ({s.newer.status === 'approved' ? 'утверждена' : s.newer.status === 'pending' ? 'на утверждении' : 'черновик'}). <button className="btn ghost sm" type="button" onClick={() => onOpen(s.newer?.id ?? '')}>Открыть</button></p>}
      {s.status === 'superseded' && s.effective && s.effective.id !== s.id && !s.newer && <p className="note">Действует версия {s.effective.versionNo}. <button className="btn ghost sm" type="button" onClick={() => onOpen(s.effective?.id ?? '')}>Открыть</button></p>}

      <div className="ds-files">
        {(s.canManage || s.status === 'approved' || s.status === 'superseded') && (
          <span className="ds-export">
            <a className="btn sm" href={dutyApi.formUrl(s.id)} download data-testid="export-form">Выгрузить по форме</a>
            <a className="btn ghost sm" href={dutyApi.analysisUrl(s.id)} download data-testid="export-analysis">Для анализа</a>
          </span>
        )}
        {s.scanFile && <FileRow label="Скан подписанного" f={s.scanFile} />}
        {s.sourceFile && <FileRow label="Файл формы" f={s.sourceFile} />}
        {s.status === 'approved' && !s.scanFile && !s.amended && <span className="hint">Скан подписанного графика не приложен.</span>}
        {/* Прошлая версия этого графика (previousId); s.previous — график прошлого месяца, он для ротации. */}
        {s.previousId && (
          <span className="ds-prev">
            <button className="btn ghost sm" type="button" onClick={() => onOpen(s.previousId ?? '')}>Версия {s.versionNo - 1}</button>
            <button className="btn ghost sm" type="button" aria-expanded={showDiff} onClick={() => setShowDiff((v) => !v)}>Что изменилось</button>
          </span>
        )}
      </div>
      {showDiff && <DiffView id={s.id} today={today} />}

      {showAcks && (
        <div className="ds-acks" aria-label="Ознакомление">
          <h3>Ознакомление: {acked} из {s.members.length}</h3>
          <ul>
            {s.members.map((m) => (
              <li key={m.userId} className={m.acknowledgedAt ? 'ok' : ''}>
                <b>{m.shortName}</b> — {m.acknowledgedAt ? `ознакомлен ${when(m.acknowledgedAt)}` : 'ждём'}
              </li>
            ))}
          </ul>
        </div>
      )}

      {dialog === 'submit' && <SubmitDialog s={s} onClose={() => setDialog(null)} onDone={(x) => done(x, 'График отправлен на утверждение')} onError={onError} />}
      {dialog === 'return' && <ReturnDialog s={s} onClose={() => setDialog(null)} onDone={(x) => done(x, 'График возвращён в черновик')} onError={onError} />}
      {dialog === 'approve' && <ApproveDialog s={s} today={today} onClose={() => setDialog(null)} onDone={(x, w) => done(x, w.length ? `Утверждён. ${w.join(' ')}` : 'График утверждён')} onError={onError} />}
      {dialog === 'amend' && <AmendDialog s={s} today={today} onClose={() => setDialog(null)} onDone={(x, w) => done(x, w.length ? `График изменён. ${w.join(' ')}` : 'График изменён')} onError={onError} />}
      {dialog === 'scan' && <ScanDialog s={s} onClose={() => setDialog(null)} onDone={(x) => done(x, 'Скан приложен')} onError={onError} />}
      {dialog === 'revise' && (
        <Modal title="Изменить график" sub={`Правка — в черновике версии ${s.versionNo + 1}. Версия ${s.versionNo} действует, пока вы не примените или не утвердите новую.`} onClose={() => setDialog(null)}
          footer={<>
            <button className="btn" type="button" onClick={() => setDialog(null)}>Отмена</button>
            <button className="btn primary" type="button" disabled={revise.isPending} onClick={() => revise.mutate()}>Создать черновик</button>
          </>}>
          {revise.isError && <p className="form-error">{revise.error.message}</p>}
        </Modal>
      )}
      {dialog === 'archive' && (
        <Modal title="Удалить черновик?" sub={`Черновик ${s.label}, версия ${s.versionNo}, уйдёт в архив; период освободится.`} onClose={() => setDialog(null)}
          footer={<>
            <button className="btn" type="button" onClick={() => setDialog(null)}>Отмена</button>
            <button className="btn primary" type="button" disabled={archive.isPending} onClick={() => archive.mutate()}>Удалить</button>
          </>}>
          {archive.isError && <p className="form-error">{archive.error.message}</p>}
        </Modal>
      )}
    </section>
  );
}

function FileRow({ label, f }: { label: string; f: NonNullable<Schedule['scanFile']> }) {
  const toast = useToast();
  return (
    <span className="ds-file">
      {label}: <button className="btn ghost sm" type="button" onClick={() => { filesApi.save(f.id, f.name).catch((e: Error) => toast(e.message)); }}>{f.name}</button>
    </span>
  );
}

function SubmitDialog({ s, onClose, onDone, onError }: { s: Schedule; onClose: () => void; onDone: (s: Schedule) => void; onError: (e: Error) => void }) {
  const [comment, setComment] = useState('');
  const need = s.checks.warnings > 0;
  const go = useMutation({ mutationFn: () => dutyApi.submit(s.id, s.version, comment), onSuccess: onDone, onError });
  return (
    <Modal title="Отправить на утверждение" sub="После отправки правка закрыта: вернуть в черновик можно с комментарием." onClose={onClose}
      footer={<>
        <button className="btn" type="button" onClick={onClose}>Отмена</button>
        <button className="btn primary" type="button" disabled={(need && !comment.trim()) || go.isPending} onClick={() => go.mutate()}>Отправить</button>
      </>}>
      {need && <p className="note">Отдых меньше нормы: {s.checks.warnings} {plural(s.checks.warnings, 'случай', 'случая', 'случаев')}. Напишите, почему так.</p>}
      <label className="fd-label">Комментарий{need ? '' : ' (по желанию)'}
        <textarea className="inp" rows={3} maxLength={1000} value={comment} onChange={(e) => setComment(e.target.value)} aria-label="Комментарий к отправке" autoFocus />
      </label>
      {go.isError && <p className="form-error">{go.error.message}</p>}
    </Modal>
  );
}

function ReturnDialog({ s, onClose, onDone, onError }: { s: Schedule; onClose: () => void; onDone: (s: Schedule) => void; onError: (e: Error) => void }) {
  const [comment, setComment] = useState('');
  const go = useMutation({ mutationFn: () => dutyApi.returnToDraft(s.id, s.version, comment), onSuccess: onDone, onError });
  return (
    <Modal title="Вернуть в черновик" sub="Что поправить? Комментарий увидит тот, кто будет править график." onClose={onClose}
      footer={<>
        <button className="btn" type="button" onClick={onClose}>Отмена</button>
        <button className="btn primary" type="button" disabled={!comment.trim() || go.isPending} onClick={() => go.mutate()}>Вернуть</button>
      </>}>
      <label className="fd-label">Комментарий <textarea className="inp" rows={3} maxLength={1000} value={comment} onChange={(e) => setComment(e.target.value)} aria-label="Комментарий к возврату" autoFocus /></label>
      {go.isError && <p className="form-error">{go.error.message}</p>}
    </Modal>
  );
}

function ApproveDialog({ s, today, onClose, onDone, onError }: {
  s: Schedule; today: string; onClose: () => void; onDone: (s: Schedule, warnings: string[]) => void; onError: (e: Error) => void;
}) {
  const sent = s.submittedAt ? s.submittedAt.slice(0, 10) : undefined;
  const [date, setDate] = useState(today);
  const [scan, setScan] = useState<FileInfo[]>([]);
  const go = useMutation({
    mutationFn: () => dutyApi.approve(s.id, { version: s.version, approvedOn: date, scanFileId: scan[0]?.id ?? null }),
    onSuccess: (r) => onDone(r.schedule, r.warnings),
    onError,
  });
  return (
    <Modal title="Отметить утверждённым" sub={`${s.label}, версия ${s.versionNo}.${s.previousId ? ` Версия ${s.versionNo - 1} станет «Заменён».` : ''}`} onClose={onClose}
      footer={<>
        <button className="btn" type="button" onClick={onClose}>Отмена</button>
        <button className="btn primary" type="button" disabled={!date || go.isPending} onClick={() => go.mutate()}>Утвердить</button>
      </>}>
      <label className="fd-label">Дата утверждения <input className="inp" type="date" min={sent} max={today} value={date} onChange={(e) => setDate(e.target.value)} aria-label="Дата утверждения" /></label>
      <FileUpload label="Скан подписанного (PDF, PNG, JPG)" accept=".pdf,.png,.jpg,.jpeg" allowed={SCAN_EXT} multiple={false} value={scan} onChange={setScan} />
      {!scan.length && <p className="hint">Без скана тоже можно — его приложат позже, один раз.</p>}
      {go.isError && <p className="form-error">{go.error.message}</p>}
    </Modal>
  );
}

/** «Применить без новой подписи»: что изменится, причина — обязательно; версия сразу становится действующей. */
function AmendDialog({ s, today, onClose, onDone, onError }: {
  s: Schedule; today: string; onClose: () => void; onDone: (s: Schedule, warnings: string[]) => void; onError: (e: Error) => void;
}) {
  const [reason, setReason] = useState('');
  const go = useMutation({ mutationFn: () => dutyApi.amend(s.id, s.version, reason), onSuccess: (r) => onDone(r.schedule, r.warnings), onError });
  return (
    <Modal title="Применить без новой подписи" sub={`Версия ${s.versionNo} начнёт действовать сразу. Утверждённая форма и скан останутся у прежней версии.`} onClose={onClose}
      footer={<>
        <button className="btn" type="button" onClick={onClose}>Отмена</button>
        <button className="btn primary" type="button" disabled={!reason.trim() || go.isPending} onClick={() => go.mutate()}>Применить</button>
      </>}>
      <DiffView id={s.id} today={today} fresh />
      {s.checks.warnings > 0 && <p className="note">Отдых меньше нормы: {s.checks.warnings} {plural(s.checks.warnings, 'случай', 'случая', 'случаев')}. Укажите в причине, почему так.</p>}
      <label className="fd-label">Причина
        <textarea className="inp" rows={3} maxLength={1000} value={reason} onChange={(e) => setReason(e.target.value)} aria-label="Причина изменения" autoFocus />
      </label>
      <p className="hint">Ознакомиться заново попросим только тех, у кого изменились смены или отсутствия.</p>
      {go.isError && <p className="form-error">{go.error.message}</p>}
    </Modal>
  );
}

function ScanDialog({ s, onClose, onDone, onError }: { s: Schedule; onClose: () => void; onDone: (s: Schedule) => void; onError: (e: Error) => void }) {
  const [scan, setScan] = useState<FileInfo[]>([]);
  const go = useMutation({ mutationFn: () => dutyApi.scan(s.id, s.version, scan[0]?.id ?? ''), onSuccess: onDone, onError });
  return (
    <Modal title="Приложить скан" sub="Скан подписанного графика прикладывается один раз." onClose={onClose}
      footer={<>
        <button className="btn" type="button" onClick={onClose}>Отмена</button>
        <button className="btn primary" type="button" disabled={!scan.length || go.isPending} onClick={() => go.mutate()}>Приложить</button>
      </>}>
      <FileUpload label="Скан (PDF, PNG, JPG)" accept=".pdf,.png,.jpg,.jpeg" allowed={SCAN_EXT} multiple={false} value={scan} onChange={setScan} required />
      {go.isError && <p className="form-error">{go.error.message}</p>}
    </Modal>
  );
}

/** fresh — перед применением: черновик только что правили, прежний ответ не годится. */
function DiffView({ id, today, fresh = false }: { id: string; today: string; fresh?: boolean }) {
  const q = useQuery({ queryKey: dkeys.diff(id), queryFn: () => dutyApi.diff(id), ...(fresh ? { staleTime: 0, refetchOnMount: 'always' as const } : {}) });
  if (q.isPending || (fresh && q.isFetching)) return <p className="hint">Сравниваем…</p>;
  if (q.isError) return <LoadError message={q.error.message} onRetry={() => void q.refetch()} />;
  const d = q.data;
  const nothing = !d.cells.length && !d.members.added.length && !d.members.removed.length;
  return (
    <div className="ds-diff" data-testid="duty-diff">
      <h3>Что изменилось с версии {d.previous?.versionNo ?? '—'}</h3>
      {nothing && <p className="hint">Изменений нет.</p>}
      {d.members.added.length > 0 && <p>Добавлены: {d.members.added.map((m) => m.name).join(', ')}</p>}
      {d.members.removed.length > 0 && <p>Сняты: {d.members.removed.map((m) => m.name).join(', ')}</p>}
      {d.cells.length > 0 && (
        <table className="cat-tbl">
          <thead><tr><th scope="col">Дата</th><th scope="col">Дежурный</th><th scope="col">Было</th><th scope="col">Стало</th></tr></thead>
          <tbody>
            {d.cells.map((c) => (
              <tr key={`${c.date}${c.userId}`}><td>{ddmm(c.date)}{fresh && c.date < today && <span className="hint"> уже прошла</span>}</td><td>{c.name}</td><td>{c.before ?? '—'}</td><td>{c.after ?? '—'}</td></tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
