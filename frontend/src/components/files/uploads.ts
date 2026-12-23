// Очередь загрузки файлов (1.17.0): по одному, у каждого — ход, отмена и своя ошибка; сбой одного не мешает остальным.
import { useCallback, useEffect, useRef, useState } from 'react';
import { filesApi, precheck, type FileInfo } from '../../api/files';

export interface UploadItem {
  key: number;
  name: string;
  size: number;
  /** 0–100; null — ждёт очереди. */
  progress: number | null;
  error: string | null;
}

/** За один раз — не больше 10 файлов: лишние получают ошибку, остальные загружаются. */
export const FILES_AT_ONCE = 10;

/** Снимок из буфера всегда называется image.png — имя с датой и временем, чтобы файлы отличались в списке. */
export function pastedName(name: string, at: Date): string {
  const m = /^image\.(png|jpe?g)$/i.exec(name);
  if (!m) return name;
  const p = (n: number) => String(n).padStart(2, '0');
  return `Снимок ${at.getFullYear()}-${p(at.getMonth() + 1)}-${p(at.getDate())} ${p(at.getHours())}-${p(at.getMinutes())}-${p(at.getSeconds())}.${(m[1] ?? 'png').toLowerCase()}`;
}

/** Файлы из буфера обмена; пусто — вставляется обычный текст. */
export function clipboardFiles(data: DataTransfer | null): File[] {
  // Excel и Word кладут рядом с текстом картинку: тогда это вставка текста, а не файла.
  if (!data || [...data.types].includes('text/plain')) return [];
  return [...data.files].map((f, i) => {
    const name = pastedName(f.name, new Date());
    return name === f.name ? f : new File([f], i ? name.replace(/(\.\w+)$/, ` (${i + 1})$1`) : name, { type: f.type });
  });
}

export interface UploadHow<T> {
  /** Куда загружать; по умолчанию — /files. */
  send: (file: File, onProgress: (percent: number) => void, signal: AbortSignal) => Promise<T>;
  /** Проверка до отправки. */
  check: (file: File) => string | null;
}

export function useUploads<T = FileInfo>(onUploaded: (file: T) => Promise<void> | void, how?: UploadHow<T>) {
  const [items, setItems] = useState<UploadItem[]>([]);
  const queue = useRef<{ key: number; file: File }[]>([]);
  const active = useRef<{ key: number; abort: AbortController } | null>(null);
  const seq = useRef(0);
  const done = useRef(onUploaded);
  done.current = onUploaded;
  const opts = useRef(how);
  opts.current = how;

  const patch = useCallback((key: number, p: Partial<UploadItem>) => setItems((s) => s.map((i) => (i.key === key ? { ...i, ...p } : i))), []);
  const drop = useCallback((key: number) => setItems((s) => s.filter((i) => i.key !== key)), []);

  const run = useCallback(async () => {
    if (active.current) return;
    for (let next = queue.current.shift(); next; next = queue.current.shift()) {
      const { key, file } = next;
      const abort = new AbortController();
      active.current = { key, abort };
      patch(key, { progress: 0 });
      try {
        const onProgress = (pct: number) => patch(key, { progress: pct });
        const up = await (opts.current ? opts.current.send(file, onProgress, abort.signal) : filesApi.uploadTracked(file, onProgress, abort.signal) as Promise<T>);
        await done.current(up);
        drop(key);
      } catch (e) {
        if (abort.signal.aborted) drop(key);
        else patch(key, { progress: null, error: e instanceof Error ? e.message : 'Не загружен' });
      }
      active.current = null;
    }
  }, [drop, patch]);

  const add = useCallback((files: readonly File[]) => {
    const fresh = files.map((file, i) => {
      const error = i >= FILES_AT_ONCE ? `За один раз — не больше ${FILES_AT_ONCE} файлов` : (opts.current?.check ?? precheck)(file);
      return { file, item: { key: ++seq.current, name: file.name, size: file.size, progress: null, error } };
    });
    setItems((s) => [...s.filter((i) => !i.error), ...fresh.map((f) => f.item)]);
    queue.current.push(...fresh.filter((f) => !f.item.error).map((f) => ({ key: f.item.key, file: f.file })));
    void run();
  }, [run]);

  /** «×»: загружается — отменить, ждёт — убрать из очереди, с ошибкой — скрыть строку. */
  const cancel = useCallback((key: number) => {
    if (active.current?.key === key) active.current.abort.abort();
    else {
      queue.current = queue.current.filter((q) => q.key !== key);
      drop(key);
    }
  }, [drop]);

  useEffect(() => () => {
    queue.current = [];
    active.current?.abort.abort();
  }, []);

  return { items, add, cancel, busy: items.some((i) => !i.error) };
}
