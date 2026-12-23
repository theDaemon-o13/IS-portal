// Состояния таблиц (1.18.1, «Дизайн v2», общие правила страниц): скелет вместо «Загрузка…», понятная пустота,
// ошибка на месте таблицы с «Повторить». Строки таблицы — для <tbody>, блоки — для списков и карточек.
import type { ReactNode } from 'react';

/** Скелет строк: первая загрузка и догрузка следующей порции. */
export function SkeletonRows({ span, rows = 5 }: { span: number; rows?: number }) {
  return (
    <>
      {Array.from({ length: rows }, (_, i) => (
        <tr key={i} className="skel-row" aria-hidden={i > 0 || undefined}>
          <td colSpan={span}><span className="skel" />{i === 0 && <span className="sr-only">Загрузка…</span>}</td>
        </tr>
      ))}
    </>
  );
}

export function EmptyRow({ span, children }: { span: number; children: ReactNode }) {
  return <tr className="state-row"><td colSpan={span}><div className="empty">{children}</div></td></tr>;
}

export function LoadError({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div className="banner red" role="alert">
      <span className="min0">{message}</span>
      {onRetry && <button type="button" className="btn sm" onClick={onRetry}>Повторить</button>}
    </div>
  );
}

export function ErrorRow({ span, message, onRetry }: { span: number; message: string; onRetry?: () => void }) {
  return <tr className="state-row"><td colSpan={span}><LoadError message={message} onRetry={onRetry} /></td></tr>;
}

/** Скелет блока (карточка, панель), пока данных нет. */
export function SkeletonBlock({ rows = 4 }: { rows?: number }) {
  return (
    <div className="skel-block" role="status">
      <span className="sr-only">Загрузка…</span>
      {Array.from({ length: rows }, (_, i) => <span key={i} className="skel" />)}
    </div>
  );
}
