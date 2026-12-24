// Дерево раздела «Другие» (ADR-0060): папки, реестры в них, реестры без папки и свёрнутая ветка «Системные».
import { useEffect, useState } from 'react';
import type { Me } from '../../api/client';
import type { RegisterDetail, RegisterFolder, RegisterListItem } from '../../api/registers';
import { FloatingMenu } from '../../components/FloatingMenu';
import { childFolders, findRegisters, folderChain, folderPath, MAX_FOLDER_DEPTH, registersIn, subtree, systemRegisters } from './folders';

const SYSTEM = 'system';
interface TreeState { /** Свёрнутые папки. */ closed: string[]; /** Развёрнута ли ветка «Системные». */ system: boolean; hidden: boolean }
const EMPTY: TreeState = { closed: [], system: false, hidden: false };

/** Что свёрнуто — UI-состояние: localStorage по пользователю. */
function useTreeState(userId: string) {
  const key = `ibportal.registers.tree.${userId}`;
  const [state, setState] = useState<TreeState>(() => {
    try {
      const v = JSON.parse(window.localStorage.getItem(key) ?? '{}') as Partial<TreeState>;
      return { closed: Array.isArray(v.closed) ? v.closed : [], system: v.system === true, hidden: v.hidden === true };
    } catch { return EMPTY; }
  });
  useEffect(() => {
    try { window.localStorage.setItem(key, JSON.stringify(state)); } catch { /* хранилище недоступно — состояние живёт до перезагрузки */ }
  }, [key, state]);
  return [state, setState] as const;
}

export function RegisterTree({ me, folders, registers, currentId, current, folderId, canManage, archived, onArchived, onRegister, onFolder, onNewRegister, onNewFolder, onEditFolder, onDeleteFolder }: {
  me: Me; folders: RegisterFolder[]; registers: RegisterListItem[]; currentId: string | null; current: RegisterDetail | undefined; folderId: string | null;
  canManage: boolean; archived: boolean; onArchived: (v: boolean) => void;
  onRegister: (id: string) => void; onFolder: (id: string | null) => void; onNewRegister: () => void; onNewFolder: (parentId: string | null) => void;
  onEditFolder: (f: RegisterFolder) => void; onDeleteFolder: (f: RegisterFolder) => void;
}) {
  const [state, setState] = useTreeState(me.id);
  const [q, setQ] = useState('');
  const isSystem = !!current?.systemKey;
  const openTo = current ? current.folderId : folderId;
  const path = folderChain(folders, openTo).map((f) => f.id).join();
  // Открыли реестр или папку по ссылке — ветка до неё раскрывается; свернуть её после этого можно.
  useEffect(() => {
    const ids = path.split(',');
    setState((s) => ({ ...s, closed: s.closed.filter((x) => !ids.includes(x)), system: s.system || isSystem }));
  }, [path, isSystem, currentId, setState]);

  const toggle = (id: string) => setState((s) => ({ ...s, closed: s.closed.includes(id) ? s.closed.filter((x) => x !== id) : [...s.closed, id] }));
  const pad = (depth: number) => ({ paddingLeft: 8 + depth * 14 });
  const register = (r: RegisterListItem, depth: number, sub?: string) => (
    <button key={r.id} type="button" className="tn" style={pad(depth)} title={r.name} aria-current={r.id === currentId ? 'true' : undefined} onClick={() => onRegister(r.id)}>
      <span className="reg-dot" aria-hidden="true" />
      <span className="t">{r.name}{sub && <small>{sub}</small>}</span>
      {r.archived && <span className="chip">архив</span>}
      <span className="c">{r.recordCount}</span>
    </button>
  );
  const chevron = (open: boolean) => <svg className={`reg-chev${open ? ' open' : ''}`} viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M9 6l6 6-6 6" /></svg>;
  const folder = (f: RegisterFolder, depth: number) => {
    const open = !state.closed.includes(f.id);
    const ids = subtree(folders, f.id).map((x) => x.id);
    return (
      <div key={f.id} data-folder={f.name}>
        <div className="reg-fold" style={pad(depth)} aria-current={f.id === folderId ? 'true' : undefined}>
          <button type="button" className="reg-tgl" aria-expanded={open} aria-label={`${open ? 'Свернуть' : 'Развернуть'} папку «${f.name}»`} onClick={() => toggle(f.id)}>{chevron(open)}</button>
          <button type="button" className="tn g" title={f.name} aria-current={f.id === folderId ? 'true' : undefined} onClick={() => onFolder(f.id)}>
            <span className="t">{f.name}</span><span className="c" title="Реестров в папке">{registers.filter((r) => r.folderId && ids.includes(r.folderId)).length}</span>
          </button>
          {canManage && (
            <FloatingMenu label={`Действия папки «${f.name}»`} className="btn ghost sm reg-more" button="⋯">
              {(close) => {
                const run = (fn: () => void) => () => { close(); fn(); };
                return (
                  <>
                    <button type="button" className="opt" role="menuitem" disabled={depth + 1 >= MAX_FOLDER_DEPTH} onClick={run(() => onNewFolder(f.id))}>Создать папку внутри</button>
                    <button type="button" className="opt" role="menuitem" onClick={run(() => onEditFolder(f))}>Переименовать или переместить</button>
                    <button type="button" className="opt" role="menuitem" onClick={run(() => onDeleteFolder(f))}>Удалить папку…</button>
                  </>
                );
              }}
            </FloatingMenu>
          )}
        </div>
        {open && <>{childFolders(folders, f.id).map((c) => folder(c, depth + 1))}{registersIn(registers, f.id).map((r) => register(r, depth + 1))}</>}
      </div>
    );
  };
  const system = systemRegisters(registers);
  const found = q.trim() ? findRegisters(registers, q) : null;
  const loose = registersIn(registers, null);
  if (state.hidden) {
    return <button type="button" className="btn sm reg-show" onClick={() => setState((s) => ({ ...s, hidden: false }))}>Показать дерево</button>;
  }
  return (
    <nav className="panel v-tree" aria-label="Папки и реестры">
      <div className="v-tree-h">
        <b>Реестры</b>
        {canManage && (
          <div className="row nowrap">
            <button className="btn sm" type="button" onClick={() => onNewFolder(folderId)}>+ Папка</button>
            <button className="btn sm primary" type="button" aria-label="Создать реестр" title="Создать реестр" onClick={onNewRegister}>+</button>
          </div>
        )}
      </div>
      <input className="inp reg-find" type="search" placeholder="Найти реестр" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Найти реестр" />
      {found ? (
        <>
          {found.map((r) => register(r, 0, r.system ? 'Системные' : folderPath(folders, r.folderId) || undefined))}
          {found.length === 0 && <p className="hint v-legend">Ничего не найдено</p>}
        </>
      ) : (
        <>
          <button type="button" className="tn g" aria-current={!currentId && !folderId ? 'true' : undefined} onClick={() => onFolder(null)}><span className="t">Все реестры</span></button>
          <div className="tsep" />
          {childFolders(folders, null).map((f) => folder(f, 0))}
          {folders.length > 0 && loose.length > 0 && <div className="tsep" />}
          {loose.map((r) => register(r, 0))}
          {system.length > 0 && (
            <>
              <div className="tsep" />
              <button type="button" className="tn g sys" aria-expanded={state.system} data-branch={SYSTEM} title="На этих реестрах держатся другие разделы портала"
                onClick={() => setState((s) => ({ ...s, system: !s.system }))}>
                {chevron(state.system)}<span className="t">Системные</span><span className="c">{system.length}</span>
              </button>
              {state.system && system.map((r) => register(r, 1))}
            </>
          )}
        </>
      )}
      <div className="tsep" />
      <div className="reg-foot">
        <label className="check"><input type="checkbox" checked={archived} onChange={(e) => onArchived(e.target.checked)} /> Показать архивные</label>
        <button type="button" className="btn ghost sm" onClick={() => setState((s) => ({ ...s, hidden: true }))} title="Больше места таблице">Скрыть</button>
      </div>
    </nav>
  );
}
