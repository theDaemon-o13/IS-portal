import { useQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState, type FocusEvent, type KeyboardEvent } from 'react';
import { ApiError } from '../../api/client';
import { registersApi, VULN_REGISTER_KEY, type RegisterDetail, type RegisterField, type RegisterRecord } from '../../api/registers';
import { settingsApi } from '../../api/settings';
import { Select, selectListOpen } from '../../components/Select';
import { cellDraft, cellError, toApiValue } from './logic';
import { rkeys } from './keys';

/**
 * Правка ячейки на месте (1.18.1): Enter или уход из поля — сохранить, Tab — сохранить и к следующей, Esc — отмена.
 * Тот же запрос, что у карточки: только изменённое поле и версия записи; права, правила и 409 решает сервер.
 */
export function CellEditor({ reg, rec, field: f, onSaved, onClose }: {
  reg: RegisterDetail; rec: RegisterRecord; field: RegisterField;
  /** Запись стала новее: сохранена или перечитана после конфликта. */
  onSaved: (r: RegisterRecord) => void;
  /** Закрыть правку; move — сразу перейти к соседней ячейке. */
  onClose: (move: -1 | 0 | 1) => void;
}) {
  const [value, setValue] = useState(() => cellDraft(f, rec));
  const [error, setError] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const [busy, setBusy] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const done = useRef(false);
  const running = useRef(false);
  const users = useQuery({ queryKey: rkeys.userOptions, queryFn: settingsApi.userOptions, enabled: f.type === 'user' });
  const list = f.type === 'select' || f.type === 'catalog' || f.type === 'user';

  useEffect(() => {
    const el = box.current?.querySelector<HTMLElement>('input,[role=combobox]');
    el?.focus();
    if (el instanceof HTMLInputElement && el.type === 'text') el.select();
    // И после «Перечитать»: кнопка исчезла, без фокуса в поле не сработали бы Esc и Enter.
  }, [conflict]);

  const close = (move: -1 | 0 | 1) => {
    if (done.current) return;
    done.current = true;
    onClose(move);
  };
  const commit = async (move: -1 | 0 | 1, next = value) => {
    if (done.current || running.current) return;
    const before = toApiValue(f.type, cellDraft(f, rec));
    const after = toApiValue(f.type, next);
    if (before === after) { close(move); return; }
    const wrong = cellError(f, next);
    if (wrong) { setError(wrong); return; }
    running.current = true;
    setBusy(true);
    setError(null);
    try {
      onSaved(await registersApi.updateRecord(rec.id, rec.version, { [f.id]: after }));
      close(move);
    } catch (e) {
      if (e instanceof ApiError && e.code === 'VERSION_CONFLICT') setConflict(true);
      else {
        const byField = e instanceof ApiError ? (e.details?.fields as Record<string, string> | undefined)?.[f.id] : undefined;
        setError(byField ?? (e instanceof Error ? e.message : 'Не удалось сохранить'));
      }
    } finally {
      running.current = false;
      setBusy(false);
    }
  };
  const reread = async () => {
    try {
      const fresh = await registersApi.record(rec.id);
      onSaved(fresh);
      setValue(cellDraft(f, fresh));
      setConflict(false);
    } catch (e) {
      setConflict(false);
      setError(e instanceof Error ? e.message : 'Не удалось перечитать запись');
    }
  };

  const onKeyDown = (e: KeyboardEvent) => {
    e.stopPropagation(); // строка под ячейкой открывает карточку по Enter
    if (e.defaultPrevented) return;
    if (e.key === 'Escape') { e.preventDefault(); close(0); return; }
    if (e.key === 'Tab') { e.preventDefault(); void commit(e.shiftKey ? -1 : 1); return; }
    if (e.key === 'Enter' && !list && e.target instanceof HTMLInputElement) { e.preventDefault(); void commit(0); }
  };
  const onBlur = (e: FocusEvent) => {
    const to = e.relatedTarget as HTMLElement | null;
    if (box.current?.contains(to) || to?.closest('[data-sel-pop]') || (list && selectListOpen())) return;
    // Ошибка и конфликт остаются на виду, пока их не закроют явно.
    if (conflict || error) return;
    void commit(0);
  };

  const common = { className: 'inp', disabled: busy || conflict, 'aria-label': `${f.label}, запись ${rec.number}`, 'aria-invalid': !!error || undefined };
  const pick = (v: string) => { setValue(v); void commit(0, v); };
  const people = users.data?.items ?? [];
  return (
    <div ref={box} className="cell-edit" data-testid="cell-edit" onKeyDown={onKeyDown} onBlur={onBlur} onClick={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()}>
      {list ? (
        <Select {...common} value={value} onChange={(e) => pick(e.target.value)}>
          <option value="">{reg.systemKey === VULN_REGISTER_KEY && f.systemKey === 'crit' ? '— считать автоматически' : '—'}</option>
          {f.type === 'user'
            ? [...people, ...(value && !people.some((u) => u.id === value) ? [{ id: value, fullName: rec.display[f.id] || 'Сотрудник' }] : [])].map((u) => <option key={u.id} value={u.id}>{u.fullName}</option>)
            : f.options.filter((o) => !o.archived || o.id === value).map((o) => <option key={o.id} value={o.id}>{o.label}{o.archived ? ' (архив)' : ''}</option>)}
        </Select>
      ) : (
        <input {...common} type={f.type === 'date' ? 'date' : 'text'} inputMode={f.type === 'number' ? 'decimal' : undefined} maxLength={4000}
          value={value} onChange={(e) => { setValue(e.target.value); setError(null); }} />
      )}
      {error && <div className="cell-msg" role="alert">{error}</div>}
      {conflict && (
        <div className="cell-msg" role="alert">
          Запись изменил другой пользователь, ваша правка не сохранена.
          <button type="button" className="btn sm" onClick={() => void reread()}>Перечитать</button>
          <button type="button" className="btn ghost sm" onClick={() => close(0)}>Отмена</button>
        </div>
      )}
    </div>
  );
}
