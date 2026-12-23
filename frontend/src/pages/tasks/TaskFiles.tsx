import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { filesApi, formatSize, previewKind } from '../../api/files';
import { tasksApi, tkeys, type TaskComment, type TaskFile } from '../../api/tasks';
import { FILE_LIMITS, FileDrop, UploadRows } from '../../components/files/FileDrop';
import type { ViewerFile } from '../../components/files/FileViewer';
import { clipboardFiles, useUploads } from '../../components/files/uploads';
import { useToast } from '../../components/Toast';
import { formatDateTime } from '../settings/logic';

type Open = (f: ViewerFile) => void;

/** Имя файла — кнопка: PDF, картинка и текст открываются в портале, остальное сохраняется. */
export function FileName({ file, onOpen }: { file: ViewerFile; onOpen: Open }) {
  const toast = useToast();
  const view = previewKind(file.mime) !== 'none';
  const save = () => filesApi.save(file.id, file.name).catch((e: unknown) => toast(e instanceof Error ? e.message : 'Не удалось сохранить файл', 'error'));
  return (
    <button type="button" className="tf-name" title={`${view ? 'Открыть' : 'Сохранить'} «${file.name}»`} onClick={() => (view ? onOpen(file) : void save())}>{file.name}</button>
  );
}

/**
 * «Файлы» в карточке задачи (1.17.0, ADR-0057): перетащить, выбрать или вставить снимок Ctrl+V. Файл привязывается
 * сразу после загрузки. Убирают приложивший, исполнитель, автор задачи и tasks.assign (canRemove с сервера).
 */
export function TaskFiles({ taskId, readOnly, onOpen }: { taskId: string; readOnly: boolean; onOpen: Open }) {
  const qc = useQueryClient();
  const toast = useToast();
  const box = useRef<HTMLElement>(null);
  const list = useQuery({ queryKey: tkeys.files(taskId), queryFn: () => tasksApi.files(taskId) });
  const [asking, setAsking] = useState<string | null>(null);
  const changed = async (items: TaskFile[]) => {
    qc.setQueryData(tkeys.files(taskId), { items });
    await qc.invalidateQueries({ queryKey: tkeys.all });
  };
  const up = useUploads(async (f) => changed((await tasksApi.addFiles(taskId, [f.id])).items));
  const remove = useMutation({
    mutationFn: (l: TaskFile) => tasksApi.removeFile(taskId, l.id),
    onSuccess: async (r, l) => {
      setAsking(null);
      await changed(r.items);
      toast(`Файл «${l.file.name}» убран из задачи`);
    },
    onError: async (e) => {
      setAsking(null);
      await list.refetch();
      toast(e instanceof Error ? e.message : 'Не удалось убрать файл', 'error');
    },
  });

  // Ctrl+V в карточке — снимок экрана в «Файлы»; в поле комментария вставку забирает сам комментарий.
  const { add } = up;
  useEffect(() => {
    if (readOnly) return undefined;
    const onPaste = (e: ClipboardEvent) => {
      const card = box.current?.closest('.dp');
      const target = e.target as Node | null;
      if (e.defaultPrevented || !card || (target !== document.body && !card.contains(target))) return;
      const files = clipboardFiles(e.clipboardData);
      if (!files.length) return;
      e.preventDefault();
      add(files);
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [readOnly, add]);

  const items = list.data?.items ?? [];
  if (readOnly && list.isSuccess && !items.length) return null;
  return (
    <section ref={box} className="tfiles" aria-label="Файлы задачи" data-testid="task-files">
      <div className="eyebrow">Файлы{items.length > 0 && <> <span className="count">{items.length}</span></>}</div>
      {list.isError && <div className="form-error">{list.error.message}</div>}
      {items.length > 0 && (
        <ul className="tf-list">
          {items.map((l) => (
            <li key={l.id} data-file={l.file.name}>
              <div className="min0">
                <FileName file={l.file} onOpen={onOpen} />
                <div className="hint">{formatSize(l.file.size)} · {l.addedBy.fullName}, {formatDateTime(l.addedAt)}{l.commentId ? ' · в комментарии' : ''}</div>
              </div>
              {asking === l.id
                ? (
                  <span className="row nowrap" role="group" aria-label={`Убрать «${l.file.name}»?`}>
                    <button type="button" className="btn sm danger" autoFocus disabled={remove.isPending} onClick={() => remove.mutate(l)}>Убрать</button>
                    <button type="button" className="btn sm" onClick={() => setAsking(null)}>Отмена</button>
                  </span>
                )
                : (
                  <span className="row nowrap">
                    <button type="button" className="btn ghost sm" aria-label={`Скачать «${l.file.name}»`} onClick={() => void filesApi.save(l.file.id, l.file.name).catch((e: unknown) => toast(e instanceof Error ? e.message : 'Не удалось сохранить файл', 'error'))}>Скачать</button>
                    {l.canRemove && <button type="button" className="btn ghost sm" aria-label={`Убрать «${l.file.name}» из задачи`} title="Убрать из задачи" onClick={() => setAsking(l.id)}>×</button>}
                  </span>
                )}
            </li>
          ))}
        </ul>
      )}
      {!readOnly && (
        <FileDrop onFiles={up.add} hint={<>{FILE_LIMITS}<span className="fine-only"> · можно перетащить или вставить снимок Ctrl+V</span></>}>
          <UploadRows items={up.items} onCancel={up.cancel} />
        </FileDrop>
      )}
    </section>
  );
}

/** Файлы под комментарием — те же, что в «Файлах». */
export function CommentFiles({ files, onOpen }: { files: TaskComment['files']; onOpen: Open }) {
  if (!files.length) return null;
  return (
    <div className="file-list mt6">
      {files.map((f) => <span key={f.linkId} className="file"><FileName file={f.file} onOpen={onOpen} /><span className="hint">{formatSize(f.file.size)}</span></span>)}
    </div>
  );
}

/** Скрепка с числом файлов — карточка доски и строка списка. */
export function FileCount({ n }: { n: number }) {
  if (!n) return null;
  return (
    <span className="clip card-cmt fclip" title={`Файлов: ${n}`} aria-label={`Файлов: ${n}`} role="img" data-testid="card-files">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M20.5 11.5 12 20a5.5 5.5 0 0 1-7.8-7.8l8.6-8.5a3.7 3.7 0 0 1 5.2 5.2l-8.5 8.5a1.8 1.8 0 0 1-2.6-2.6l7.8-7.8" />
      </svg>{n}
    </span>
  );
}
