import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { ApiError } from '../../api/client';
import { formatSize } from '../../api/files';
import { reportsApi, repKeys, type Report } from '../../api/reports';
import { CopyButton } from '../../components/CopyButton';
import { DetailPanel } from '../../components/DetailPanel';
import { FileDrop, UploadRows } from '../../components/files/FileDrop';
import { FilePreview } from '../../components/files/FilePreview';
import { useUploads } from '../../components/files/uploads';
import { MultiSelect } from '../../components/MultiSelect';
import { useToast } from '../../components/Toast';
import { FormError } from '../../components/FormError';
import { formatDate } from '../registers/logic';
import { formatDateTime } from '../settings/logic';
import { hasLetter, periodText, reportPrecheck, STATUS_TONE } from './logic';
import { ReportForm } from './ReportForm';

type Ask = 'none' | 'final' | 'version' | 'delete' | 'archive';

function LetterField({ label, what, value, pre }: { label: string; what: string; value: string; pre?: boolean }) {
  return (
    <div className="rep-lf">
      <div className="eyebrow">{label}</div>
      <div className="rep-lv"><span className={pre ? 'rep-pre' : ''}>{value || '—'}</span><CopyButton what={what} value={value} /></div>
    </div>
  );
}

function Files({ r, onChange }: { r: Report; onChange: (r: Report) => void }) {
  const toast = useToast();
  const up = useUploads<Report>(onChange, { send: reportsApi.upload(r.id), check: reportPrecheck });
  const [openId, setOpenId] = useState<string | null>(null);
  const remove = useMutation({
    mutationFn: (linkId: string) => reportsApi.removeFile(r.id, linkId),
    onSuccess: (x) => { onChange(x); toast('Файл убран из черновика'); },
  });
  const shown = r.files.find((f) => f.id === openId) ?? r.files[0];
  return (
    <div data-testid="report-files">
      <div className="eyebrow mb6">Файлы <span className="count">{r.files.length}</span></div>
      <div className="file-list">
        {r.files.map((f) => (
          <span key={f.id} className={`file${f === shown ? ' on' : ''}`} data-file={f.file.name}>
            <button type="button" className="file-b" aria-pressed={f === shown} onClick={() => setOpenId(f.id)}>{f.file.name}</button>
            <span className="hint">{formatSize(f.file.size)}</span>
            {r.can.edit && <button type="button" className="btn ghost sm" disabled={remove.isPending} aria-label={`Убрать «${f.file.name}»`} onClick={() => remove.mutate(f.id)}>×</button>}
          </span>
        ))}
        {!r.files.length && !r.can.edit && <span className="hint">Файлов нет</span>}
      </div>
      <FormError error={remove.error} text="Не удалось убрать файл" />
      {r.can.edit && <FileDrop onFiles={up.add}><UploadRows items={up.items} onCancel={up.cancel} /></FileDrop>}
      {shown && <FilePreview key={shown.file.id} file={shown.file} />}
    </div>
  );
}

/** «Кому открыт доступ»: только у отчётов аудита и регулятору, ведёт держатель «Отчёты: ведение». Отозванные остаются в списке. */
function Viewers({ r, onChange }: { r: Report; onChange: (r: Report) => void }) {
  const toast = useToast();
  const [sel, setSel] = useState<string[]>([]);
  const people = useQuery({ queryKey: repKeys.candidates, queryFn: reportsApi.candidates });
  const grant = useMutation({ mutationFn: () => reportsApi.grant(r.id, sel), onSuccess: (x) => { setSel([]); onChange(x); toast('Доступ открыт'); } });
  const revoke = useMutation({ mutationFn: (userId: string) => reportsApi.revoke(r.id, userId), onSuccess: (x) => { onChange(x); toast('Доступ закрыт'); } });
  const list = r.viewers ?? [];
  const active = list.filter((v) => !v.revokedAt);
  return (
    <section data-testid="report-viewers">
      <div className="eyebrow mb6">Кому открыт доступ <span className="count">{active.length}</span></div>
      <p className="hint">Назначенный читает только готовые версии. Остальным отчёт не виден.</p>
      <ul className="rep-viewers">
        {list.map((v) => (
          <li key={v.id} data-viewer={v.user.fullName}>
            <span><b>{v.user.fullName}</b> <span className="hint">открыл {v.grantedBy.fullName}, {formatDateTime(v.grantedAt)}{v.revokedAt && ` · закрыл ${v.revokedBy?.fullName ?? '—'}, ${formatDateTime(v.revokedAt)}`}</span></span>
            {!v.revokedAt && <button type="button" className="btn ghost sm" disabled={revoke.isPending} aria-label={`Закрыть доступ: ${v.user.fullName}`} onClick={() => { grant.reset(); revoke.mutate(v.user.id); }}>Закрыть доступ</button>}
          </li>
        ))}
      </ul>
      <div className="row">
        <MultiSelect label="Выбрать сотрудников" listLabel="Сотрудники" selected={sel} onChange={setSel} max={50} testId="viewer-pick"
          options={(people.data?.items ?? []).map((p) => ({ value: p.id, label: p.fullName, disabled: active.some((v) => v.user.id === p.id), note: active.some((v) => v.user.id === p.id) ? 'доступ открыт' : undefined }))} />
        <button type="button" className="btn sm" disabled={!sel.length || grant.isPending} onClick={() => { revoke.reset(); grant.mutate(); }}>Открыть доступ</button>
      </div>
      {!grant.isPending && !revoke.isPending && <FormError error={grant.error ?? revoke.error} text="Не удалось изменить доступ" />}
      {people.isError && <div className="form-error">{people.error.message}</div>}
    </section>
  );
}

export function ReportDrawer({ id, onOpen, onClose }: { id: string; onOpen: (id: string) => void; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery({ queryKey: repKeys.detail(id), queryFn: () => reportsApi.get(id), retry: false });
  const [editing, setEditing] = useState<Report | null>(null);
  const [ask, setAsk] = useState<Ask>('none');
  const [comment, setComment] = useState('');
  const [stale, setStale] = useState(false);
  const r = q.data;
  const put = (x: Report) => {
    qc.setQueryData(repKeys.detail(x.id), x);
    void qc.invalidateQueries({ queryKey: ['reports', 'list'] });
  };
  const onError = (e: unknown) => {
    setAsk('none');
    if (e instanceof ApiError && e.status === 409 && ['VERSION_CONFLICT', 'REPORT_FINAL', 'REPORT_NOT_FINAL'].includes(e.code)) setStale(true);
  };
  const act = useMutation({
    mutationFn: async (a: Exclude<Ask, 'none'>): Promise<{ text: string; openId: string | null }> => {
      if (!r) throw new Error('Карточка ещё загружается');
      if (a === 'delete') {
        const res = await reportsApi.remove(r.id, r.version);
        qc.removeQueries({ queryKey: repKeys.detail(r.id) });
        return { text: 'Черновик удалён', openId: res.openId };
      }
      const x = a === 'final' ? await reportsApi.finalize(r.id, r.version)
        : a === 'version' ? await reportsApi.newVersion(r.id, r.version, comment)
          : await reportsApi.archive(r.id, r.version, !r.archived);
      qc.setQueryData(repKeys.detail(x.id), x);
      return { text: a === 'final' ? 'Отчёт готов' : a === 'version' ? `Создан черновик версии ${x.versionNo}` : x.archived ? 'Отчёт в архиве' : 'Отчёт возвращён из архива', openId: x.id };
    },
    onSuccess: async (res) => {
      setAsk('none');
      setComment('');
      toast(res.text);
      if (res.openId === null) onClose(); else if (res.openId !== id) onOpen(res.openId);
      await qc.invalidateQueries({ queryKey: repKeys.all });
    },
    onError,
  });
  const busy = act.isPending;
  const footer = r && ask === 'none' && (r.can.edit || r.can.finalize || r.can.delete || r.can.newVersion || r.can.archive) ? (
    <div className="row">
      {r.can.finalize && <button className="btn primary" type="button" disabled={busy} onClick={() => setAsk('final')}>Отчёт готов</button>}
      {r.can.edit && <button className="btn" type="button" disabled={busy} onClick={() => setEditing(r)}>Изменить</button>}
      {r.can.newVersion && <button className="btn" type="button" disabled={busy} onClick={() => setAsk('version')}>Исправить</button>}
      {r.can.archive && <button className="btn" type="button" disabled={busy} onClick={() => setAsk('archive')}>{r.archived ? 'Вернуть из архива' : 'В архив'}</button>}
      {r.can.delete && <button className="btn ghost" type="button" disabled={busy} onClick={() => setAsk('delete')}>Удалить черновик</button>}
    </div>
  ) : undefined;
  const ASK: Record<Exclude<Ask, 'none'>, { text: string; button: string }> = {
    final: { text: 'Содержимое и файлы больше не изменятся. Исправить отчёт можно будет новой версией.', button: 'Отчёт готов' },
    version: { text: 'Создаётся черновик новой версии с теми же данными и файлами. Текущая версия действует, пока черновик не готов.', button: 'Создать версию' },
    delete: { text: 'Черновик исчезнет из списка.', button: 'Удалить черновик' },
    archive: { text: r?.archived ? 'Отчёт вернётся в общий список.' : 'Отчёт уйдёт из общего списка. Открыть его можно с фильтром «Архив».', button: r?.archived ? 'Вернуть из архива' : 'В архив' },
  };
  return (
    <DetailPanel label="Отчёт" wide onClose={onClose} scrollKey={id} footer={footer} testId="report-card"
      eyebrow={r ? <>{r.typeLabel}, № {r.number}{r.versionNo > 1 && `, версия ${r.versionNo}`}</> : 'Отчёт'}
      title={r?.title ?? (q.isError ? 'Отчёт не открыт' : 'Загрузка…')}
      badges={r ? <><span className={`chip ${STATUS_TONE[r.status]}`}>{r.statusLabel}</span>{r.restricted && <span className="chip">доступ поимённо</span>}{r.archived && <span className="chip">в архиве</span>}</> : undefined}>
      {q.isError && <div className="form-error" role="alert">{q.error.message}</div>}
      {stale && (
        <div className="note conflict" role="alert">Отчёт уже изменили. Обновите карточку.
          <div className="row mt6"><button className="btn sm primary" type="button" onClick={() => { setStale(false); void q.refetch(); }}>Обновить</button></div>
        </div>
      )}
      {!stale && ask === 'none' && <FormError error={act.error} />}
      {r && ask !== 'none' && (
        <form className="note task-form" aria-label={ASK[ask].button} onSubmit={(e) => { e.preventDefault(); act.mutate(ask); }}>
          <span>{ASK[ask].text}</span>
          {ask === 'version' && <label>Что исправляется<textarea className="inp" required autoFocus maxLength={2000} value={comment} onChange={(e) => setComment(e.target.value)} /></label>}
          <div className="row">
            <button className="btn primary" type="submit" autoFocus={ask !== 'version'} disabled={busy || (ask === 'version' && !comment.trim())}>{ASK[ask].button}</button>
            <button className="btn" type="button" disabled={busy} onClick={() => setAsk('none')}>Отмена</button>
          </div>
        </form>
      )}
      {r && (
        <>
          <div className="meta-grid">
            <div><div className="eyebrow">Период</div><div>{periodText(r)}</div></div>
            {r.type === 'soc_shift' && <div><div className="eyebrow">Дежурный</div><div>{r.dutyUser?.fullName ?? '—'}</div></div>}
            <div><div className="eyebrow">Автор</div><div>{r.author.fullName}</div></div>
            <div><div className="eyebrow">Готов</div><div>{r.finalizedAt ? `${formatDateTime(r.finalizedAt)}${r.finalizedBy ? `, ${r.finalizedBy.fullName}` : ''}` : '—'}</div></div>
          </div>
          {r.changeComment && <div className="note">Что исправлено: {r.changeComment}</div>}
          <div><div className="eyebrow">Краткое содержание</div><div className="rep-pre">{r.summary || '—'}</div></div>
          {r.onlyofficeUrl && <div><div className="eyebrow">Файл в OnlyOffice</div><div className="rep-lv"><a href={r.onlyofficeUrl} target="_blank" rel="noreferrer noopener">{r.onlyofficeUrl}</a><CopyButton what="ссылку" value={r.onlyofficeUrl} /></div></div>}
          <Files key={r.id} r={r} onChange={put} />
          {hasLetter(r.letter) && (
            <section aria-label="Письмо" data-testid="report-letter">
              <LetterField label="Тема письма" what="тему" value={r.letter.subject} />
              <LetterField label="Кому" what="получателей" value={r.letter.to} />
              <LetterField label="Номер" what="номер" value={r.letter.number} />
              <LetterField label="Дата" what="дату" value={r.letter.on ? formatDate(r.letter.on) : ''} />
              <LetterField label="Текст письма" what="текст письма" value={r.letter.body} pre />
            </section>
          )}
          {r.viewers && r.can.grant && <Viewers r={r} onChange={put} />}
          {r.versions.length > 1 && (
            <div>
              <div className="eyebrow">Версии</div>
              <ul className="rep-viewers">
                {r.versions.map((v) => (
                  <li key={v.id}>
                    <span>{v.id === r.id ? <b>Версия {v.versionNo}</b> : <button type="button" className="btn sm link" onClick={() => onOpen(v.id)}>Версия {v.versionNo}</button>} <span className="hint">{v.statusLabel}{v.changeComment && ` · ${v.changeComment}`}</span></span>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {r.history.length > 0 && (
            <div>
              <div className="eyebrow">История</div>
              <div className="hist">
                {r.history.map((h) => <div key={h.id} className="hist-item"><div className="hist-meta"><b>{h.user?.fullName ?? 'Портал'}</b><time>{formatDateTime(h.at)}</time></div><div>{h.summary}</div></div>)}
              </div>
            </div>
          )}
        </>
      )}
      {editing && <ReportForm report={editing} onClose={() => setEditing(null)} onDone={(x) => { setEditing(null); put(x); void qc.invalidateQueries({ queryKey: repKeys.detail(x.id) }); toast('Черновик сохранён'); }} />}
    </DetailPanel>
  );
}
