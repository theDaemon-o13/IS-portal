import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Fragment } from 'react';
import { NavLink, useNavigate } from 'react-router-dom';
import { authApi, type Me } from '../api/client';
import { evidenceApi, ekeys } from '../api/evidence';
import { isKiosk, NAV_GROUPS, visibleNav } from '../nav';
import { PortalCredit } from './AboutPortal';
import { Brand } from './Brand';
import { Icon } from './Icons';
import { useAttention } from './NotificationBell';

// Меню (1.16.0, «Дизайн v2»): 224 px, группы «Работа», «Реестры», «Контроль», «Обзор», внизу «Журнал», «Настройки»,
// подпись «designed by» и версия. «Свернуть меню» — полоса иконок с подсказками, выбор запоминается (Shell).
// Поиск, «Создать», уведомления, тема и профиль — в верхней панели. До 860 px меню выезжает по кнопке.
export function Sidebar({ me, collapsed, onCollapse }: { me: Me; collapsed: boolean; onCollapse: () => void }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  // «Выйти» в меню — на узком экране, где в верхней панели для неё нет места.
  const logout = useMutation({
    mutationFn: authApi.logout,
    onSettled: () => {
      qc.clear();
      navigate('/login', { replace: true });
    },
  });
  // Цифры в меню (релиз 1.4.0) — только то, что ждёт вашего действия: «Задачи» — на вашей проверке, «Документы» —
  // «ждут вас». Тот же запрос, что у колокольчика. Просроченное — на дашборде и в фильтре доски.
  const attention = useAttention(!isKiosk(me.permissions));
  const reviewing = attention.data?.tasks ?? 0;
  const waiting = attention.data?.documents ?? 0;
  // Действия служебного администратора с доступом (1.8.0, ADR-0036) — держателям «Журнала действий».
  const serviceActions = attention.data?.audit ?? 0;
  // Доказательства на проверке — тем, кто их проверяет.
  const ev = useQuery({ queryKey: ekeys.summary, queryFn: evidenceApi.summary, enabled: me.permissions.includes('evidence.review'), refetchInterval: 60_000 });
  const pendingEvidence = ev.data?.pending ?? 0;
  const items = visibleNav(me.permissions, me.service);
  const count = (path: string) => {
    if (path === '/tasks' && reviewing > 0) {
      return <span className="nav-n acc" data-testid="nav-tasks-n" title={`Ждут вашей проверки: ${reviewing}`} aria-label={`ждут вашей проверки: ${reviewing}`}>{reviewing}</span>;
    }
    if (path === '/documents' && waiting > 0) {
      return <span className="nav-n acc" data-testid="nav-docs-n" title={`Ждут вас: ${waiting}`} aria-label={`ждут вас: ${waiting}`}>{waiting}</span>;
    }
    if (path === '/audit' && serviceActions > 0) {
      return <span className="nav-n acc" data-testid="nav-audit-n" title={`Действия служебного администратора с доступом: ${serviceActions}`}
        aria-label={`действия служебного администратора: ${serviceActions}`}>{serviceActions}</span>;
    }
    if (path === '/evidence' && pendingEvidence > 0) {
      return <span className="nav-n acc" title={`На проверке: ${pendingEvidence}`} aria-label={`доказательств на проверке: ${pendingEvidence}`}>{pendingEvidence}</span>;
    }
    return null;
  };
  const groups = NAV_GROUPS.map((g) => ({ ...g, items: items.filter((i) => i.group === g.id) })).filter((g) => g.items.length > 0);
  return (
    <aside className={`rail${collapsed ? ' collapsed' : ''}`} id="portal-menu" aria-label="Меню портала">
      <div className="rail-top">
        <Brand />
      </div>
      <nav className="nav" aria-label="Разделы">
        {groups.map((g) => (
          <Fragment key={g.id}>
            {g.id === 'foot' && <span className="nav-spring" aria-hidden="true" />}
            <div className={`nav-g nav-g-${g.id}`} role="group" aria-label={g.title || 'Служебное'}>
              {g.title && groups.length > 2 && <span className="nav-gt" aria-hidden="true">{g.title}</span>}
              {g.items.map((item) => (
                <NavLink key={item.path} to={item.path} title={collapsed || item.short ? item.title : undefined} aria-label={collapsed ? item.title : undefined}>
                  <Icon name={item.icon} />
                  <span>{item.short ?? item.title}</span>
                  {count(item.path)}
                </NavLink>
              ))}
            </div>
          </Fragment>
        ))}
      </nav>
      <div className="rail-foot">
        <button type="button" className="btn sm rail-collapse" onClick={onCollapse} aria-pressed={collapsed}
          title={collapsed ? 'Развернуть меню' : 'Свернуть меню'} aria-label={collapsed ? 'Развернуть меню' : 'Свернуть меню'}>
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <rect x="3" y="4" width="18" height="16" rx="2" /><path d="M9 4v16" /><path d={collapsed ? 'M13 10l2 2-2 2' : 'M15 10l-2 2 2 2'} />
          </svg>
          <span>{collapsed ? 'Развернуть' : 'Свернуть меню'}</span>
        </button>
        <button type="button" className="btn sm rail-logout" onClick={() => logout.mutate()} disabled={logout.isPending}>Выйти</button>
        <PortalCredit />
      </div>
    </aside>
  );
}
