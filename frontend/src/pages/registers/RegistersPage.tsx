import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Navigate, useLocation, useNavigate, useOutletContext, useParams, useSearchParams } from 'react-router-dom';
import type { Me } from '../../api/client';
import { registersApi } from '../../api/registers';
import { AutomationTab } from './AutomationTab';
import { AnalyticsTab } from './AnalyticsTab';
import { DashboardPreview } from './DashboardPreview';
import { FieldsTab } from './FieldsTab';
import { HistoryTab } from './HistoryTab';
import { RecordsTab } from './RecordsTab';
import { rkeys } from './keys';
import { REG_TABS, RegisterBar } from './RegisterBar';
import { RegisterTasks } from './RegisterTasks';
import { sectionPath, type RegTab } from './sections';
import { CreateRegisterDialog, DeleteFolderDialog, FolderDialog } from './FolderDialogs';
import { FolderView } from './FolderView';
import { folderHref, otherRegisters } from './folders';
import { RegisterTree } from './RegisterTree';
import { LoadError, SkeletonBlock } from '../../components/TableState';
import type { RegisterFolder } from '../../api/registers';
import '../../styles/vulns.css';

/** Открытое окно раздела; папка по умолчанию — та, что открыта, или та, у которой нажали. */
type Dialog = { kind: 'register' | 'folder'; folderId: string | null } | { kind: 'edit' | 'delete'; folder: RegisterFolder } | null;

/** Адрес: /registers — раздел, ?folder=<id> — папка, #<id реестра>/<вкладка> — реестр. */
export function parseRegHash(hash: string): { id: string | null; tab: RegTab } {
  const [id = '', tab = ''] = hash.replace(/^#/, '').split('/');
  const known = REG_TABS.find((t) => t.key === tab);
  return { id: /^[0-9a-f-]{36}$/i.test(id) ? id : null, tab: known ? known.key : 'records' };
}

export function RegistersPage() {
  const me = useOutletContext<Me>();
  const params = useParams();
  const location = useLocation();
  const navigate = useNavigate();
  const canManage = me.permissions.includes('registers.manage');
  const canHistory = me.permissions.includes('history.view');
  const { id, tab: asked } = parseRegHash(location.hash);
  const tab: RegTab = asked === 'history' && !canHistory ? 'records' : asked;
  const [search] = useSearchParams();
  const [dialog, setDialog] = useState<Dialog>(null);
  const [archived, setArchived] = useState(false);
  // С архивными: их число нужно окну удаления папки, а дерево показывает их по переключателю.
  const list = useQuery({ queryKey: rkeys.listWith(true), queryFn: () => registersApi.list(true) });
  const folderList = useQuery({ queryKey: rkeys.folders, queryFn: registersApi.folders });
  const detail = useQuery({ queryKey: rkeys.detail(id ?? ''), queryFn: () => registersApi.get(id ?? ''), enabled: !!id });
  const go = (regId: string, t: RegTab = tab) => navigate({ pathname: '/registers', hash: `${regId}/${t}` });
  // Записи уязвимостей удаляет только «Удаление данных» (1.6.1): удаление открытой снимает её с просрочек и эскалаций.
  const canDeleteRecords = (r: { systemKey: string | null } | undefined) => me.permissions.includes(r?.systemKey === 'vulns' ? 'data.delete' : 'records.delete');

  // Старые адреса /registers/<id>/<вкладка> → /registers#<id>/<вкладка>.
  if (params.registerId) return <Navigate to={{ pathname: '/registers', hash: `${params.registerId}/${params.tab ?? 'records'}` }} replace />;

  const reg = detail.data;
  // «Инциденты» и «Реестр рисков» — свои разделы (1.18.0): прежние ссылки, закладки и уведомления ведут туда же.
  const moved = sectionPath(reg?.systemKey, tab);
  if (moved) return <Navigate to={{ pathname: moved, search: location.search }} replace />;
  const owner = reg ? (list.data?.items.find((r) => r.id === reg.id)?.owner?.fullName ?? null) : null;

  const folders = folderList.data?.items ?? [];
  const all = list.data?.items ?? [];
  const items = otherRegisters(all, archived);
  // Ссылка на удалённую папку показывает раздел целиком.
  const folder = id ? null : (folders.find((f) => f.id === search.get('folder')) ?? null);
  const close = () => setDialog(null);
  const ready = list.isSuccess && folderList.isSuccess;
  const failed = list.error ?? folderList.error;

  return (
    <div className="v-root reg-root">
      <RegisterTree me={me} folders={folders} registers={items} currentId={id} current={reg} folderId={folder?.id ?? null} canManage={canManage} archived={archived} onArchived={setArchived}
        onRegister={(r) => go(r, 'records')} onFolder={(f) => navigate(f ? folderHref(f) : '/registers')}
        onNewRegister={() => setDialog({ kind: 'register', folderId: folder?.id ?? reg?.folderId ?? null })}
        onNewFolder={(parent) => setDialog({ kind: 'folder', folderId: parent })}
        onEditFolder={(f) => setDialog({ kind: 'edit', folder: f })} onDeleteFolder={(f) => setDialog({ kind: 'delete', folder: f })} />
      <div className="v-main">
        {failed && <LoadError message={failed.message} onRetry={() => { void list.refetch(); void folderList.refetch(); }} />}
        {!id && !failed && (ready
          ? <FolderView folders={folders} registers={items} folder={folder} canManage={canManage} onNew={() => setDialog({ kind: 'register', folderId: folder?.id ?? null })} />
          : <section className="panel panel-b"><SkeletonBlock rows={6} /></section>)}
        {id && detail.isPending && <section className="panel panel-b"><SkeletonBlock rows={6} /></section>}
        {id && detail.isError && <div className="panel panel-b form-error">Реестр не найден. Выберите другой в дереве.</div>}
        {reg && (
          <RegisterBar reg={reg} owner={owner} folders={folders} tab={tab} canManage={canManage} canHistory={canHistory} canDeleteRecords={canDeleteRecords(reg)} canDeleteData={me.permissions.includes('data.delete')}
            onTab={(t) => go(reg.id, t)} onDeleted={() => navigate('/registers')} />
        )}
        {reg && tab === 'fields' && (
          <div className="split reg-split">
            <div className="panel min0">
              <FieldsTab reg={reg} canManage={canManage && !reg.archived} />
            </div>
            <DashboardPreview registerId={reg.id} />
          </div>
        )}
        {reg && tab === 'automation' && (
          <div className="panel min0">
            <AutomationTab key={reg.id} reg={reg} canManage={canManage && !reg.archived} />
          </div>
        )}
        {reg && tab === 'analytics' && <AnalyticsTab reg={reg} recordsHref={(q) => `/registers?${q}#${reg.id}/records`} fieldsHref={canManage && !reg.archived ? `/registers#${reg.id}/fields` : null} />}
        {reg && tab === 'history' && <HistoryTab registerId={reg.id} onOpen={(r) => navigate({ pathname: '/registers', search: `?record=${r}`, hash: `${reg.id}/records` })} />}
        {reg && tab === 'tasks' && <RegisterTasks me={me} registerId={reg.id} />}
        {reg && tab === 'records' && (
          <div className="panel min0">
            <RecordsTab
              key={reg.id}
              reg={reg}
              canEdit={me.permissions.includes('records.edit') && !reg.archived}
              canDelete={canDeleteRecords(reg) && !reg.archived}
            />
          </div>
        )}
      </div>
      {dialog?.kind === 'register' && <CreateRegisterDialog folders={folders} folderId={dialog.folderId} onClose={close} onCreated={(r) => { close(); go(r.id, 'fields'); }} />}
      {dialog?.kind === 'folder' && <FolderDialog folders={folders} parentId={dialog.folderId} onClose={close} onDone={(f) => { close(); navigate(folderHref(f.id)); }} />}
      {dialog?.kind === 'edit' && <FolderDialog folders={folders} folder={dialog.folder} parentId={null} onClose={close} onDone={close} />}
      {dialog?.kind === 'delete' && <DeleteFolderDialog folder={dialog.folder} folders={folders} registers={all} onClose={close} onDeleted={close} />}
    </div>
  );
}
