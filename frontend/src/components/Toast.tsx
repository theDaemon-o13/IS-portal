import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';

/** warn — действие выполнено, но есть на что обратить внимание (запись не создана, правило без участников). */
type Kind = 'ok' | 'error' | 'warn';
export interface ToastOptions {
  /** «Отменить» (1.16.0): сообщение живёт 8 с, при наведении и фокусе таймер стоит. */
  undo?: () => unknown;
}
interface ToastState {
  text: string;
  kind: Kind;
  id: number;
  undo?: () => unknown;
}
export interface ToastRecord {
  text: string;
  kind: Kind;
  at: string;
}

type Show = (text: string, kind?: Kind, opts?: ToastOptions) => void;
const ToastContext = createContext<Show>(() => undefined);
const HistoryContext = createContext<ToastRecord[]>([]);

const HISTORY_MAX = 20;
export const TOAST_UNDO_MS = 8000;
export function toastDuration(kind: Kind, undo: boolean): number {
  if (undo) return TOAST_UNDO_MS;
  return kind === 'ok' ? 4000 : kind === 'warn' ? 9000 : 6000;
}

/**
 * Всплывающее сообщение (1.16.0, задание, раздел 3): одно за раз, внизу слева; подтверждает результат действия.
 * С «Отменить» — 8 с; наведение и фокус останавливают таймер. Все сообщения сессии — в истории колокольчика.
 */
export function ToastProvider({ children }: { children: ReactNode }) {
  const [toast, setToast] = useState<ToastState | null>(null);
  const [history, setHistory] = useState<ToastRecord[]>([]);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const left = useRef(0);
  const started = useRef(0);
  const clear = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  }, []);
  const arm = useCallback((ms: number) => {
    clear();
    left.current = ms;
    started.current = Date.now();
    timer.current = setTimeout(() => setToast(null), ms);
  }, [clear]);
  const show = useCallback<Show>((text, kind = 'ok', opts) => {
    setToast({ text, kind, id: Date.now(), undo: opts?.undo });
    setHistory((h) => [{ text, kind, at: new Date().toISOString() }, ...h].slice(0, HISTORY_MAX));
    arm(toastDuration(kind, !!opts?.undo));
  }, [arm]);
  useEffect(() => clear, [clear]);
  const pause = () => {
    if (!timer.current) return;
    clear();
    left.current = Math.max(1000, left.current - (Date.now() - started.current));
  };
  const resume = () => {
    if (toast && !timer.current) arm(left.current);
  };
  const undo = async () => {
    const fn = toast?.undo;
    clear();
    setToast(null);
    if (fn) await fn();
  };
  return (
    <ToastContext.Provider value={show}>
      <HistoryContext.Provider value={history}>
        {children}
        <div className={`toast${toast ? ' on' : ''}${toast?.kind === 'error' ? ' err' : ''}${toast?.kind === 'warn' ? ' warn' : ''}`} role="status" aria-live="polite"
          onMouseEnter={pause} onMouseLeave={resume} onFocus={pause} onBlur={resume}>
          {toast && <span className="toast-t">{toast.text}</span>}
          {toast?.undo && <button type="button" className="toast-undo" onClick={() => void undo()}>Отменить</button>}
          {toast && (
            <button type="button" className="toast-x" aria-label="Закрыть сообщение" onClick={() => { clear(); setToast(null); }}>
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
            </button>
          )}
        </div>
      </HistoryContext.Provider>
    </ToastContext.Provider>
  );
}

export function useToast() {
  return useContext(ToastContext);
}

/** Сообщения этой вкладки, новые сверху — для истории в колокольчике. */
export function useToastHistory() {
  return useContext(HistoryContext);
}
