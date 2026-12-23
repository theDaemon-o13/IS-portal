import { useQuery } from '@tanstack/react-query';
import { useEffect } from 'react';
import { Navigate, useLocation, useNavigate, useOutletContext, useParams } from 'react-router-dom';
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
import { isSectionKey, sectionPath, type RegTab } from './sections';

/** Адрес: /registers#<id реестра>/<вкладка> — обновление страницы не сбрасывает выбор. */
export function parseRegHash(hash: string): { id: string | null; tab: RegTab } {
  const [id = '', tab = ''] = hash.replace(/^#/, '').split('/');
  const known = REG_TABS.find((t) => t.key === tab && !t.disabled);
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
  const list = useQuery({ queryKey: rkeys.listWith(false), queryFn: () => registersApi.list(false) });
  const detail = useQuery({ queryKey: rkeys.detail(id ?? ''), queryFn: () => registersApi.get(id ?? ''), enabled: !!id });
  const go = (regId: string, t: RegTab = tab) => navigate({ pathname: '/registers', hash: `${regId}/${t}` });
  // Записи уязвимостей удаляет только «Удаление данных» (1.6.1): удаление открытой снимает её с просрочек и эскалаций.
  const canDeleteRecords = (r: { systemKey: string | null } | undefined) => me.permissions.includes(r?.systemKey === 'vulns' ? 'data.delete' : 'records.delete');

  // Первый неархивный реестр, если в адресе ничего не выбрано.
  const first = list.data?.items.find((r) => !isSectionKey(r.systemKey))?.id;
  useEffect(() => {
    if (!id && first && !params.registerId) navigate({ pathname: '/registers', hash: `${first}/records` }, { replace: true });
  }, [id, first, params.registerId, navigate]);

  // Старые адреса /registers/<id>/<вкладка> → /registers#<id>/<вкладка>.
  if (params.registerId) return <Navigate to={{ pathname: '/registers', hash: `${params.registerId}/${params.tab ?? 'records'}` }} replace />;

  const reg = detail.data;
  // «Инциденты» и «Реестр рисков» — свои разделы (1.18.0): прежние ссылки, закладки и уведомления ведут туда же.
  const moved = sectionPath(reg?.systemKey, tab);
  if (moved) return <Navigate to={{ pathname: moved, search: location.search }} replace />;
  const owner = reg ? (list.data?.items.find((r) => r.id === reg.id)?.owner?.fullName ?? null) : null;

  return (
    <>
      <div className="head">
        <div>
          <h1>Конструктор реестров</h1>
          <p>Реестр собирается из полей. Форма карточки записи строится по полям: новое поле сразу появляется в карточке. Выгрузка в Excel и обратная загрузка обновляют записи по колонке ID.</p>
        </div>
      </div>
      <RegisterBar reg={reg} owner={owner} tab={tab} canManage={canManage} canHistory={canHistory} canDeleteRecords={canDeleteRecords(reg)} canDeleteData={me.permissions.includes('data.delete')}
        onPick={go} onTab={(t) => id && go(id, t)} onDeleted={() => navigate({ pathname: '/registers', hash: '' })} />
      {detail.isError && <div className="panel panel-b form-error">Реестр не найден. Выберите другой в шапке.</div>}
      {list.isSuccess && list.data.items.length === 0 && !id && (
        <div className="panel panel-b hint">Реестров пока нет.{canManage ? ' Создайте первый в списке реестров в шапке.' : ''}</div>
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
    </>
  );
}
