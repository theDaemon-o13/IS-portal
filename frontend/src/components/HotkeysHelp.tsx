// Справка по горячим клавишам (1.16.0, задание, раздел 8): «?» в любом разделе, Esc закрывает, фокус возвращается.
import { useEffect, useRef } from 'react';
import { Overlay } from './Overlay';
import { shortcutLabel } from './hotkeys';

export const HOTKEYS: readonly { keys: string[]; text: string; where?: string }[] = [
  { keys: ['ctrl+k'], text: 'Поиск и команды' },
  { keys: ['c'], text: 'Создать задачу' },
  { keys: ['/'], text: 'Поиск по списку', where: 'Задачи' },
  { keys: ['j', 'k'], text: 'Следующая и предыдущая задача; при открытой карточке — листать карточки', where: 'Задачи, список' },
  { keys: ['enter'], text: 'Открыть задачу', where: 'Задачи, список' },
  { keys: ['x'], text: 'Выбрать задачу для массового действия', where: 'Задачи, список' },
  { keys: ['esc'], text: 'Закрыть окно или панель, снять выбор' },
  { keys: ['ctrl+s'], text: 'Сохранить карточку', where: 'Карточка задачи' },
  { keys: ['?'], text: 'Эта справка' },
];

const label = (k: string) => (k === 'enter' ? 'Enter' : k === 'esc' ? 'Esc' : shortcutLabel(k).toUpperCase().replace(/^CTRL /, 'Ctrl '));

export function HotkeysHelp({ onClose }: { onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const before = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    ref.current?.focus();
    return () => before?.focus();
  }, []);
  return (
    <Overlay>
      <div className="backdrop" role="presentation" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
        <div ref={ref} tabIndex={-1} className="modal panel hk-help" role="dialog" aria-modal="true" aria-labelledby="hk-title"
          onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); onClose(); } }}>
          <h2 id="hk-title">Горячие клавиши</h2>
          <p className="hint">Не срабатывают, пока курсор в поле ввода (кроме Ctrl K, Ctrl S и Esc).</p>
          <table className="hk-tbl">
            <thead><tr><th scope="col">Клавиши</th><th scope="col">Что делает</th></tr></thead>
            <tbody>
              {HOTKEYS.map((h) => (
                <tr key={h.keys.join()}>
                  <td className="nowrap">{h.keys.map((k, i) => <span key={k}>{i > 0 && ' / '}<kbd className="kbd">{label(k)}</kbd></span>)}</td>
                  <td>{h.text}{h.where && <span className="hint"> · {h.where}</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="row end mt12"><button className="btn" type="button" onClick={onClose}>Закрыть</button></div>
        </div>
      </div>
    </Overlay>
  );
}
