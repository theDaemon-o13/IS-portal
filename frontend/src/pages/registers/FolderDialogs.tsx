// Окна раздела «Другие»: создать реестр, папка (создать, переименовать, переместить), переместить реестр, удалить папку.
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { registersApi, type RegisterDetail, type RegisterFolder, type RegisterListItem } from '../../api/registers';
import { FormError } from '../../components/FormError';
import { Overlay } from '../../components/Overlay';
import { Select, selectListOpen } from '../../components/Select';
import { useToast } from '../../components/Toast';
import { ConfirmDialog } from '../settings/ConfirmDialog';
import { plural } from './compare';
import { childFolders, folderOptions, folderPath, parentOptions } from './folders';
import { rkeys } from './keys';

const NEW = 'new';

function FormModal({ title, submit, busy, disabled, error, onSubmit, onClose, children }: {
  title: string; submit: string; busy: boolean; disabled?: boolean; error: unknown; onSubmit: () => void; onClose: () => void; children: ReactNode;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !selectListOpen()) onClose(); };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, [onClose]);
  return (
    <Overlay>
      <div className="backdrop" role="presentation">
        <form className="modal panel fold-dialog" role="dialog" aria-modal="true" aria-label={title} onSubmit={(e: FormEvent) => { e.preventDefault(); if (!disabled) onSubmit(); }}>
          <h2>{title}</h2>
          {children}
          <FormError error={error} />
          <div className="row end">
            <button className="btn" type="button" onClick={onClose} disabled={busy}>Отмена</button>
            <button className="btn primary" type="submit" disabled={busy || disabled}>{submit}</button>
          </div>
        </form>
      </div>
    </Overlay>
  );
}

/** После любого исхода — перечитать дерево: при 404 и 409 его изменил другой сотрудник. */
function useRefresh() {
  const qc = useQueryClient();
  return () => Promise.all([qc.invalidateQueries({ queryKey: rkeys.folders }), qc.invalidateQueries({ queryKey: rkeys.list })]);
}

export function CreateRegisterDialog({ folders, folderId, onClose, onCreated }: {
  folders: RegisterFolder[]; folderId: string | null; onClose: () => void; onCreated: (r: RegisterDetail) => void;
}) {
  const toast = useToast();
  const refresh = useRefresh();
  const [name, setName] = useState('');
  const [folder, setFolder] = useState(folderId ?? '');
  const [newFolder, setNewFolder] = useState('');
  const create = useMutation({
    mutationFn: async () => {
      let target = folder;
      if (folder === NEW) {
        target = (await registersApi.createFolder({ name: newFolder })).id;
        // Папка уже есть: если реестр не создастся, повтор не заведёт вторую.
        await refresh();
        setFolder(target);
      }
      return registersApi.create({ name, folderId: target || null });
    },
    onSuccess: (r) => { toast(`Реестр «${r.name}» создан`); onCreated(r); },
    onSettled: refresh,
  });
  return (
    <FormModal title="Создать реестр" submit="Создать" busy={create.isPending} disabled={!name.trim() || (folder === NEW && !newFolder.trim())} error={create.error} onSubmit={() => create.mutate()} onClose={onClose}>
      <label className="fd-label">Название<input className="inp" autoFocus maxLength={200} value={name} onChange={(e) => setName(e.target.value)} placeholder="Например: Правила WAF" aria-label="Название нового реестра" /></label>
      <label className="fd-label">Папка
        <Select className="inp" value={folder} onChange={(e) => setFolder(e.target.value)} aria-label="Папка реестра">
          <option value="">Без папки</option>
          {folderOptions(folders).map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
          <option value={NEW}>Новая папка…</option>
        </Select>
      </label>
      {folder === NEW
        ? <label className="fd-label">Название папки<input className="inp" maxLength={100} value={newFolder} onChange={(e) => setNewFolder(e.target.value)} placeholder="Например: WAF" aria-label="Название новой папки" /></label>
        : !folder && <p className="hint">Реестр будет лежать прямо в разделе. Папку можно выбрать позже.</p>}
    </FormModal>
  );
}

/** folder — правка: название и место; без него — новая папка внутри parentId. */
export function FolderDialog({ folders, folder, parentId, onClose, onDone }: {
  folders: RegisterFolder[]; folder?: RegisterFolder; parentId: string | null; onClose: () => void; onDone: (f: RegisterFolder) => void;
}) {
  const toast = useToast();
  const refresh = useRefresh();
  const options = parentOptions(folders, folder?.id ?? null);
  const start = folder ? folder.parentId : parentId;
  const [name, setName] = useState(folder?.name ?? '');
  const [parent, setParent] = useState(start && options.some((o) => o.id === start) ? start : '');
  const save = useMutation({
    mutationFn: () => (folder
      ? registersApi.updateFolder(folder.id, { version: folder.version, name, parentId: parent || null })
      : registersApi.createFolder({ name, parentId: parent || null })),
    onSuccess: (f) => { toast(folder ? `Папка «${f.name}» сохранена` : `Папка «${f.name}» создана`); onDone(f); },
    onSettled: refresh,
  });
  return (
    <FormModal title={folder ? 'Изменить папку' : 'Создать папку'} submit={folder ? 'Сохранить' : 'Создать'} busy={save.isPending} disabled={!name.trim()} error={save.error} onSubmit={() => save.mutate()} onClose={onClose}>
      <label className="fd-label">Название<input className="inp" autoFocus maxLength={100} value={name} onChange={(e) => setName(e.target.value)} placeholder="Например: WAF" aria-label="Название папки" /></label>
      <label className="fd-label">Где находится
        <Select className="inp" value={parent} onChange={(e) => setParent(e.target.value)} aria-label="Внутри папки">
          <option value="">Верхний уровень</option>
          {options.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
        </Select>
      </label>
    </FormModal>
  );
}

export function MoveRegisterDialog({ reg, folders, onClose }: { reg: RegisterDetail; folders: RegisterFolder[]; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const refresh = useRefresh();
  const [folder, setFolder] = useState(reg.folderId ?? '');
  const move = useMutation({
    mutationFn: () => registersApi.update(reg.id, { version: reg.version, folderId: folder || null }),
    onSuccess: (r) => { toast(r.folderId ? `«${r.name}» — в папке «${folderPath(folders, r.folderId)}»` : `«${r.name}» — без папки`); onClose(); },
    onSettled: () => Promise.all([refresh(), qc.invalidateQueries({ queryKey: rkeys.detail(reg.id) })]),
  });
  return (
    <FormModal title={`Переместить «${reg.name}»`} submit="Переместить" busy={move.isPending} disabled={folder === (reg.folderId ?? '')} error={move.error} onSubmit={() => move.mutate()} onClose={onClose}>
      <label className="fd-label">Папка
        <Select className="inp" value={folder} onChange={(e) => setFolder(e.target.value)} aria-label="Папка реестра">
          <option value="">Без папки</option>
          {folderOptions(folders).map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
        </Select>
      </label>
      <p className="hint">Записи, поля и ссылки на реестр не меняются.</p>
    </FormModal>
  );
}

export function DeleteFolderDialog({ folder, folders, registers, onClose, onDeleted }: {
  folder: RegisterFolder; folders: RegisterFolder[]; /** Все реестры, включая архивные. */ registers: RegisterListItem[]; onClose: () => void; onDeleted: () => void;
}) {
  const toast = useToast();
  const refresh = useRefresh();
  const remove = useMutation({
    mutationFn: () => registersApi.deleteFolder(folder.id, folder.version),
    onSuccess: () => { toast(`Папка «${folder.name}» удалена`); onDeleted(); },
    onSettled: refresh,
  });
  const regs = registers.filter((r) => r.folderId === folder.id).length;
  const subs = childFolders(folders, folder.id).length;
  const parts = [regs && `${plural(regs, 'реестр', 'реестра', 'реестров')}`, subs && `${plural(subs, 'вложенная папка', 'вложенные папки', 'вложенных папок')}`].filter(Boolean).join(' и ');
  const to = folder.parentId ? `в папку «${folderPath(folders, folder.parentId)}»` : 'на верхний уровень раздела';
  return (
    <ConfirmDialog busy={remove.isPending} onClose={onClose} ask={{
      title: `Удалить папку «${folder.name}»?`, confirm: 'Удалить папку', run: () => remove.mutate(),
      text: <>{parts ? `Содержимое не удаляется: ${parts} — ${to}.` : 'Папка пустая.'}{remove.error && <span className="form-error fold-err" role="alert">{remove.error.message}</span>}</>,
    }} />
  );
}
