// «Инциденты» и «Реестр рисков» (1.18.0): свои разделы над записями системных реестров. Записи, номера, решения ОУР и
// история — те же, что были в «Конструкторе реестров»; новых данных раздел не заводит.
import { useQuery } from '@tanstack/react-query';
import { Link, Navigate, useLocation, useNavigate, useOutletContext, useParams } from 'react-router-dom';
import type { Me } from '../../api/client';
import { registersApi } from '../../api/registers';
import { SourceTasksLink } from '../tasks/SourceTasksLink';
import { AutomationTab } from './AutomationTab';
import { AnalyticsTab } from './AnalyticsTab';
import { DashboardPreview } from './DashboardPreview';
import { FieldsTab } from './FieldsTab';
import { HistoryTab } from './HistoryTab';
import { RecordsTab } from './RecordsTab';
import { RegisterTasks } from './RegisterTasks';
import { rkeys } from './keys';
import { SECTION_REGISTERS, type RegTab, type SectionKey } from './sections';
import { SkeletonBlock } from '../../components/TableState';

const TABS: { key: RegTab; title: string }[] = [{ key: 'records', title: 'Записи' }, { key: 'analytics', title: 'Аналитика' }, { key: 'history', title: 'История' }, { key: 'automation', title: 'Автоматизация' }, { key: 'tasks', title: 'Задачи' }];

export function SystemRegisterPage({ section }: { section: SectionKey }) {
  const me = useOutletContext<Me>();
  const { tab: raw } = useParams();
  const navigate = useNavigate();
  const { search } = useLocation();
  const s = SECTION_REGISTERS[section];
  const canHistory = me.permissions.includes('history.view');
  const canManage = me.permissions.includes('registers.manage');
  const list = useQuery({ queryKey: rkeys.listWith(true), queryFn: () => registersApi.list(true) });
  const id = list.data?.items.find((r) => r.systemKey === section)?.id;
  const detail = useQuery({ queryKey: rkeys.detail(id ?? ''), queryFn: () => registersApi.get(id ?? ''), enabled: !!id });
  const reg = detail.data;
  const tab: RegTab = raw === 'automation' || raw === 'tasks' || raw === 'fields' || raw === 'analytics' || (raw === 'history' && canHistory) ? raw : 'records';
  // Неизвестная вкладка — к записям, с тем же запросом.
  if (raw && raw !== tab) return <Navigate to={{ pathname: s.path, search }} replace />;
  const failed = list.error ?? detail.error;
  return (
    <>
      <div className="head">
        <div><h1>{s.title}</h1><p>{s.intro}</p></div>
        {reg && (
          <div className="row">
            <SourceTasksLink type="register" id={reg.id} page={s.path} />
            {canManage && tab !== 'fields' && <Link className="btn" to={`${s.path}/fields`}>Настроить поля</Link>}
          </div>
        )}
      </div>
      {failed && <div className="form-error" role="alert">{failed.message}</div>}
      {list.isPending && <div className="panel panel-b"><SkeletonBlock /></div>}
      {list.isSuccess && !id && (
        <div className="panel panel-b" role="status" data-testid="section-missing">
          <h3>Раздел не настроен</h3>
          <p>Системный реестр «{s.title}» не найден. Записи не удалены: сообщите администратору портала — реестр создаёт обновление портала.</p>
        </div>
      )}
      {reg && (
        <>
          {reg.archived && <div className="note" role="status">Реестр в архиве: записи можно смотреть, изменить нельзя.</div>}
          <div className="tabs page-tabs" role="tablist" aria-label="Разделы реестра">
            {[...TABS.filter((t) => t.key !== 'history' || canHistory), ...(tab === 'fields' ? [{ key: 'fields' as const, title: 'Поля' }] : [])].map((t) => (
              <button key={t.key} type="button" role="tab" aria-selected={tab === t.key} onClick={() => navigate(t.key === 'records' ? s.path : `${s.path}/${t.key}`)}>{t.title}</button>
            ))}
          </div>
          {tab === 'fields' && (
            <div className="split reg-split">
              <div className="panel min0"><FieldsTab reg={reg} canManage={canManage && !reg.archived} /></div>
              <DashboardPreview registerId={reg.id} />
            </div>
          )}
          {tab === 'automation' && <div className="panel min0"><AutomationTab key={reg.id} reg={reg} canManage={canManage && !reg.archived} /></div>}
          {tab === 'analytics' && <AnalyticsTab reg={reg} recordsHref={(q) => `${s.path}?${q}`} fieldsHref={canManage && !reg.archived ? `${s.path}/fields` : null} />}
          {tab === 'history' && <HistoryTab registerId={reg.id} onOpen={(r) => navigate(`${s.path}?record=${r}`)} />}
          {tab === 'tasks' && <RegisterTasks me={me} registerId={reg.id} />}
          {tab === 'records' && (
            <div className="panel min0">
              <RecordsTab key={reg.id} reg={reg} canEdit={me.permissions.includes('records.edit') && !reg.archived} canDelete={me.permissions.includes('records.delete') && !reg.archived} />
            </div>
          )}
        </>
      )}
    </>
  );
}
