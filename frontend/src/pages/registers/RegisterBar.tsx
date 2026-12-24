import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { SourceTasksLink } from '../tasks/SourceTasksLink';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { registersApi, type RegisterDetail, type RegisterFolder } from '../../api/registers';
import { DeleteDialog } from '../../components/DeleteDialog';
import { Overlay } from '../../components/Overlay';
import { useToast } from '../../components/Toast';
import { trashKeys } from '../../api/trash';
import { registerDeleteBlock, registerDeleteLines } from '../settings/trash';
import { useAction } from '../settings/useAction';
import { rkeys } from './keys';
import { BulkDialog } from './BulkDialog';
import { MoveRegisterDialog } from './FolderDialogs';
import { folderChain, folderHref } from './folders';
import type { RegTab } from './sections';


export const REG_TABS: { key: RegTab; title: string }[] = [
  { key: 'records', title: 'Записи' },
  { key: 'analytics', title: 'Аналитика' },
  { key: 'history', title: 'История' },
  { key: 'fields', title: 'Поля' },
  { key: 'automation', title: 'Автоматизация' },
  { key: 'tasks', title: 'Задачи' },
];

/** Закрыть выпадающее окно по щелчку снаружи и по Escape. */
function useDismiss(open: boolean, close: () => void) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) close(); };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('mousedown', onDown); document.removeEventListener('keydown', onKey); };
  }, [open, close]);
  return ref;
}

function RenameDialog({ reg, onClose }: { reg: RegisterDetail; onClose: () => void }) {
  const [name, setName] = useState(reg.name);
  const rename = useAction(() => registersApi.update(reg.id, { version: reg.version, name }), {
    invalidate: [rkeys.list, rkeys.detail(reg.id)], success: (r) => `Реестр переименован: «${r.name}»`, onDone: onClose,
  });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <Overlay>
      <div className="backdrop" role="presentation">
        <form className="modal panel" role="dialog" aria-modal="true" aria-labelledby="rn-title"
          onSubmit={(e) => { e.preventDefault(); if (name.trim() === reg.name) onClose(); else rename.mutate(undefined); }}>
          <h2 id="rn-title">Переименовать реестр</h2>
          <input className="inp" required autoFocus value={name} onChange={(e) => setName(e.target.value)} aria-label="Название реестра" />
          <div className="hint">Записи и поля не меняются: они привязаны к реестру, а не к названию.</div>
          <div className="row end">
            <button className="btn" type="button" onClick={onClose}>Отмена</button>
            <button className="btn primary" type="submit" disabled={rename.isPending}>Сохранить</button>
          </div>
        </form>
      </div>
    </Overlay>
  );
}

/** «Удалить реестр» (1.6.1): последствия, отказ для системного и для реестра со ссылками, причина, ввод названия. */
function DeleteRegisterDialog({ reg, onClose, onDeleted }: { reg: RegisterDetail; onClose: () => void; onDeleted: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const preview = useQuery({ queryKey: ['registers', 'delete-preview', reg.id], queryFn: () => registersApi.deleteRegisterPreview(reg.id), gcTime: 0 });
  const remove = useMutation({
    mutationFn: (reason: string) => registersApi.deleteRegister(reg.id, reason, reg.name),
    onSuccess: async () => {
      toast(`Реестр «${reg.name}» удалён — он в корзине`);
      onDeleted();
      await Promise.all([qc.invalidateQueries({ queryKey: rkeys.list }), qc.invalidateQueries({ queryKey: trashKeys.all })]);
    },
  });
  const p = preview.data;
  return (
    <DeleteDialog
      title={`Удалить реестр «${reg.name}»`}
      lines={p ? registerDeleteLines(p) : null}
      blocked={p ? registerDeleteBlock(p) : null}
      confirmName={reg.name}
      busy={remove.isPending}
      error={(preview.error ?? remove.error)?.message ?? null}
      onConfirm={(reason) => remove.mutate(reason)}
      onClose={onClose}
    />
  );
}

/** Меню действий реестра. Кнопка есть всегда (без прав — неактивна), чтобы шапка не меняла раскладку. */
function RegisterMenu({ reg, folders, canManage, canDeleteRecords, canDeleteData, onDeleted }: {
  reg: RegisterDetail; folders: RegisterFolder[]; canManage: boolean; canDeleteRecords: boolean; canDeleteData: boolean; onDeleted: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [moving, setMoving] = useState(false);
  const [deletingAll, setDeletingAll] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const usable = canManage || canDeleteRecords || canDeleteData;
  const ref = useDismiss(open, () => setOpen(false));
  const archive = useAction(() => (reg.archived ? registersApi.restore(reg.id, reg.version) : registersApi.archive(reg.id, reg.version)), {
    invalidate: [rkeys.list, rkeys.detail(reg.id)],
    success: (r) => (r.archived ? `«${r.name}» в архиве: изменения недоступны, данные сохранены` : `«${r.name}» снова доступен`),
  });
  const item = (label: string, onClick: () => void): ReactNode => (
    <button type="button" role="menuitem" onClick={() => { setOpen(false); onClick(); }}>{label}</button>
  );
  return (
    <div className="menu" ref={ref}>
      <button type="button" className="btn sm menu-btn" aria-haspopup="menu" aria-expanded={open} aria-label="Действия реестра"
        disabled={!usable} title={usable ? 'Действия реестра' : 'Нет права «Реестры: создание и настройка полей»'} onClick={() => setOpen(!open)}>⋯</button>
      {open && (
        <div className="menu-pop" role="menu">
          {canManage && item('Переименовать', () => setRenaming(true))}
          {/* Системный реестр всегда в ветке «Системные»: пункт виден, но неактивен. */}
          {canManage && (reg.systemKey
            ? <button type="button" role="menuitem" disabled title="Системный реестр всегда лежит в ветке «Системные»">Переместить в папку…</button>
            : item('Переместить в папку…', () => setMoving(true)))}
          {canManage && item(reg.archived ? 'Вернуть из архива' : 'В архив', () => archive.mutate(undefined))}
          {canDeleteRecords && !reg.archived && item('Удалить все записи…', () => setDeletingAll(true))}
          {canDeleteData && (reg.systemKey
            // Системный реестр не удаляется: пункт виден, но неактивен — с объяснением.
            ? <button type="button" role="menuitem" disabled title="Системный реестр: на него опираются разделы портала — удалить нельзя">Удалить реестр…</button>
            : item('Удалить реестр…', () => setDeleting(true)))}
        </div>
      )}
      {moving && <MoveRegisterDialog reg={reg} folders={folders} onClose={() => setMoving(false)} />}
      {deleting && <DeleteRegisterDialog reg={reg} onClose={() => setDeleting(false)} onDeleted={() => { setDeleting(false); onDeleted(); }} />}
      {renaming && <RenameDialog key={reg.version} reg={reg} onClose={() => setRenaming(false)} />}
      {deletingAll && <BulkDialog reg={reg} mode="delete-all" selection={null} onClose={() => setDeletingAll(false)} onDone={() => setDeletingAll(false)} />}
    </div>
  );
}

/**
 * Шапка реестра в разделе «Другие»: путь по папкам, название, владелец, меню и вкладки. Вкладки — своей строкой:
 * длинное название не сдвигает их.
 */
export function RegisterBar({ reg, owner, folders, tab, canManage, canHistory, canDeleteRecords, canDeleteData, onTab, onDeleted }: {
  /** Вкладка «История» — по праву «История в карточках». */
  canHistory: boolean;
  reg: RegisterDetail; owner: string | null; folders: RegisterFolder[]; tab: RegTab; canManage: boolean; canDeleteRecords: boolean; canDeleteData: boolean;
  onTab: (t: RegTab) => void; onDeleted: () => void;
}) {
  return (
    <div className="reg-bar">
      <nav className="v-crumbs" aria-label="Путь">
        <Link to="/registers">Другие</Link>
        {reg.systemKey && <><i>/</i><span>Системные</span></>}
        {folderChain(folders, reg.folderId).map((f) => <span key={f.id}><i>/ </i><Link to={folderHref(f.id)}>{f.name}</Link></span>)}
      </nav>
      <div className="head">
        <div>
          <h1><span className="reg-title">{reg.name}</span>{reg.archived && <span className="chip">архив</span>}</h1>
          <p className="reg-owner">Владелец: {owner ?? 'не назначен'}</p>
        </div>
        <div className="row">
          <SourceTasksLink type="register" id={reg.id} />
          <RegisterMenu reg={reg} folders={folders} canManage={canManage} canDeleteRecords={canDeleteRecords} canDeleteData={canDeleteData} onDeleted={onDeleted} />
        </div>
      </div>
      <div className="tabs page-tabs reg-tabs" role="tablist" aria-label="Разделы реестра">
        {REG_TABS.filter((t) => t.key !== 'history' || canHistory).map((t) => (
          <button key={t.key} type="button" role="tab" aria-selected={tab === t.key} onClick={() => onTab(t.key)}><span className="tab-label" data-label={t.title}>{t.title}</span></button>
        ))}
      </div>
    </div>
  );
}
