import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { ACCEPT, formatSize, type FileInfo } from '../../api/files';
import { clipboardFiles, useUploads, type UploadItem } from './uploads';

const CAMERA = ',image/jpeg,image/png';
export const FILE_LIMITS = 'PDF, PNG, JPG, TXT, CSV, XLSX, DOCX — до 25 МБ';
const many = (n: number) => (n % 10 === 1 && n % 100 !== 11 ? 'файл' : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14) ? 'файла' : 'файлов');

/** Пока зона на экране, файл, отпущенный мимо неё, не открывается вместо портала. */
function useNoStrayDrop() {
  useEffect(() => {
    const stop = (e: DragEvent) => { if (e.dataTransfer?.types.includes('Files')) e.preventDefault(); };
    window.addEventListener('dragover', stop);
    window.addEventListener('drop', stop);
    return () => { window.removeEventListener('dragover', stop); window.removeEventListener('drop', stop); };
  }, []);
}

/** Зона перетаскивания с кнопкой выбора (1.17.0). На телефоне кнопка предлагает камеру или файл. */
export function FileDrop({ onFiles, label = 'Прикрепить файлы', disabled, hint, children }: {
  onFiles: (files: File[]) => void; label?: string; disabled?: boolean; hint?: ReactNode; children?: ReactNode;
}) {
  useNoStrayDrop();
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState<number | null>(null);
  return (
    <div className={`fdrop${over !== null ? ' over' : ''}`} data-testid="file-drop"
      onDragOver={(e) => {
        if (disabled || !e.dataTransfer.types.includes('Files')) return;
        e.preventDefault();
        setOver(e.dataTransfer.items.length);
      }}
      onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(null); }}
      onDrop={(e) => {
        setOver(null);
        if (disabled || !e.dataTransfer.files.length) return;
        e.preventDefault();
        onFiles([...e.dataTransfer.files]);
      }}>
      {children}
      <div className="fdrop-row">
        <button type="button" className="btn sm" disabled={disabled} aria-describedby={`${id}-h`} onClick={() => input.current?.click()}>
          <span className="fine-only">{label}</span><span className="coarse-only">Сфотографировать или прикрепить</span>
        </button>
        <span className="hint" id={`${id}-h`}>{over !== null ? <b>Отпустите, чтобы прикрепить {over} {many(over)}</b> : hint ?? FILE_LIMITS}</span>
        <input ref={input} type="file" multiple hidden accept={ACCEPT + CAMERA} aria-label={label} disabled={disabled}
          onChange={(e) => { if (e.target.files?.length) onFiles([...e.target.files]); e.target.value = ''; }} />
      </div>
    </div>
  );
}

/** Строки загрузки: ход, отмена, ошибка по каждому файлу. */
export function UploadRows({ items, onCancel }: { items: UploadItem[]; onCancel: (key: number) => void }) {
  if (!items.length) return null;
  return (
    <ul className="fup" aria-label="Загрузка файлов">
      {items.map((i) => (
        <li key={i.key} data-upload={i.name}>
          <span className="fn" title={i.name}>{i.name}</span>
          <span className="hint">{formatSize(i.size)}</span>
          {!i.error && <progress max={100} value={i.progress ?? 0} aria-label={`Загрузка «${i.name}»`} />}
          <button type="button" className="btn ghost sm" aria-label={i.error ? `Скрыть «${i.name}»` : `Отменить загрузку «${i.name}»`} onClick={() => onCancel(i.key)}>×</button>
          {i.error && <span className="form-error" role="alert">{i.error}</span>}
        </li>
      ))}
    </ul>
  );
}

/** Вставка файла из буфера (Ctrl+V) в форму: текст вставляется как обычно. */
export const pasteTo = (add: (files: File[]) => void) => (e: { clipboardData: DataTransfer; preventDefault: () => void; stopPropagation: () => void }) => {
  const files = clipboardFiles(e.clipboardData);
  if (!files.length) return;
  e.preventDefault();
  e.stopPropagation();
  add(files);
};

/**
 * Файлы, которые уйдут вместе с формой (новая задача, комментарий): загружаются сразу, привязываются при отправке.
 * Не отправленные форма не хранит — их уберёт часовая очистка портала.
 */
export function useDraftFiles() {
  const [files, setFiles] = useState<FileInfo[]>([]);
  const up = useUploads((f) => setFiles((s) => [...s, f]));
  const reset = () => setFiles([]);
  const element = (label: string) => (
    <FileDrop onFiles={up.add} label={label}>
      {files.length > 0 && (
        <div className="file-list">
          {files.map((f) => (
            <span key={f.id} className="file" data-file={f.name}>
              <span className="fn">{f.name}</span><span className="hint">{formatSize(f.size)}</span>
              <button type="button" className="btn ghost sm" aria-label={`Убрать «${f.name}»`} onClick={() => setFiles((s) => s.filter((x) => x.id !== f.id))}>×</button>
            </span>
          ))}
        </div>
      )}
      <UploadRows items={up.items} onCancel={up.cancel} />
    </FileDrop>
  );
  return { ids: files.map((f) => f.id), count: files.length, tooMany: files.length > 10, busy: up.busy, reset, onPaste: pasteTo(up.add), element };
}
