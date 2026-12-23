import { Fragment } from 'react';
import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { SearchPage } from './pages/search/SearchPage';
import { HomeRedirect, MonitorRoute, ProtectedShell, RequireUser, Section } from './components/guards';
import { NAV } from './nav';
import { AssessmentPage } from './pages/assessment/AssessmentPage';
import { AssetsPage } from './pages/assets/AssetsPage';
import { AuditPage } from './pages/audit/AuditPage';
import { AwarenessPage } from './pages/awareness/AwarenessPage';
import { LetterPrintPage } from './pages/awareness/LetterPrintPage';
import { DashboardPage } from './pages/dashboard/DashboardPage';
import { DutyPage } from './pages/duty/DutyPage';
import { DutyNewPage } from './pages/duty/DutyNewPage';
import { DutySettingsPage } from './pages/duty/DutySettingsPage';
import { ChangePasswordPage } from './pages/change-password/ChangePasswordPage';
import { DocumentsPage } from './pages/documents/DocumentsPage';
import { EvidencePage } from './pages/evidence/EvidencePage';
import { LoginPage } from './pages/login/LoginPage';
import { ProfilePage } from './pages/profile/ProfilePage';
import { RegistersPage } from './pages/registers/RegistersPage';
import { SystemRegisterPage } from './pages/registers/SystemRegisterPage';
import { ReportsPage } from './pages/reports/ReportsPage';
import { SettingsPage } from './pages/settings/SettingsPage';
import { StubPage } from './pages/stub/StubPage';
import { TasksPage } from './pages/tasks/TasksPage';
import { TodayPage } from './pages/today/TodayPage';
import { TaskStatsPage } from './pages/tasks/TaskStatsPage';
import { TaskChainsPage } from './pages/tasks/TaskChainsPage';
import { TaskPage } from './pages/tasks/TaskPage';
import { VulnsPage } from './pages/vulns/VulnsPage';

function ToTaskStats() {
  return <Navigate to={{ pathname: '/reports/tasks', search: useLocation().search }} replace />;
}

export function App() {
  return (
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route path="/change-password" element={<RequireUser>{(me) => <ChangePasswordPage me={me} />}</RequireUser>} />
      {/* Мониторинг — на весь экран, без меню (настенный монитор). */}
      <Route path="/monitor" element={<MonitorRoute />} />
      {/* Печать учебного письма (1.9.0): без оболочки портала, со входом; права проверяет backend. */}
      <Route path="/awareness/letters/:id/print" element={<RequireUser>{() => <LetterPrintPage />}</RequireUser>} />
      <Route element={<ProtectedShell />}>
        <Route index element={<HomeRedirect />} />
        {NAV.filter((item) => item.path !== '/monitor').map((item) =>
          item.path === '/today' ? (
            <Route key={item.path} path="/today" element={<Section item={item}><TodayPage /></Section>} />
          ) : item.path === '/dashboard' ? (
            <Route key={item.path} path="/dashboard" element={<Section item={item}><DashboardPage /></Section>} />
          ) : item.path === '/settings' ? (
            <Route key={item.path} path="/settings/:tab?" element={<Section item={item}><SettingsPage /></Section>} />
          ) : item.path === '/tasks' ? (
            <Fragment key={item.path}>
              <Route path="/tasks" element={<Section item={item}><TasksPage /></Section>} />
              {/* Отчёт по задачам переехал в «Отчёты» (1.18.0): прежние ссылки с фильтрами работают. */}
              <Route path="/tasks/report" element={<ToTaskStats />} />
              {/* Цепочки задач (1.7.0): список и панель цепочки. */}
              <Route path="/tasks/chains" element={<Section item={item}><TaskChainsPage /></Section>} />
              {/* Задача на всю страницу (1.16.0): та же карточка, своя ссылка. */}
              <Route path="/tasks/item/:id" element={<Section item={item}><TaskPage /></Section>} />
            </Fragment>
          ) : item.path === '/documents' ? (
            <Route key={item.path} path="/documents/:view?" element={<Section item={item}><DocumentsPage /></Section>} />
          ) : item.path === '/evidence' ? (
            <Route key={item.path} path="/evidence" element={<Section item={item}><EvidencePage /></Section>} />
          ) : item.path === '/duty' ? (
            <Fragment key={item.path}>
              <Route path="/duty" element={<Section item={item}><DutyPage /></Section>} />
              <Route path="/duty/new" element={<Section item={item}><DutyNewPage /></Section>} />
              <Route path="/duty/settings" element={<Section item={item}><DutySettingsPage /></Section>} />
            </Fragment>
          ) : item.path === '/awareness' ? (
            <Fragment key={item.path}>
              <Route path="/awareness" element={<Navigate to="/awareness/letters" replace />} />
              <Route path="/awareness/:tab" element={<Section item={item}><AwarenessPage /></Section>} />
            </Fragment>
          ) : item.path === '/audit' ? (
            <Route key={item.path} path="/audit" element={<Section item={item}><AuditPage /></Section>} />
          ) : item.path === '/assessment' ? (
            <Route key={item.path} path="/assessment/:tab?" element={<Section item={item}><AssessmentPage /></Section>} />
          ) : item.path === '/assets' ? (
            <Route key={item.path} path="/assets" element={<Section item={item}><AssetsPage /></Section>} />
          ) : item.path === '/vulns' ? (
            <Route key={item.path} path="/vulns/*" element={<Section item={item}><VulnsPage /></Section>} />
          ) : item.path === '/incidents' || item.path === '/risks' ? (
            <Route key={item.path} path={`${item.path}/:tab?`} element={<Section item={item}><SystemRegisterPage key={item.path} section={item.path === '/risks' ? 'risks' : 'incidents'} /></Section>} />
          ) : item.path === '/reports' ? (
            <Fragment key={item.path}>
              <Route path="/reports" element={<Section item={item}><ReportsPage /></Section>} />
              {/* Отчёт по выполненным задачам (1.6.4): право «Задачи: отчёт» проверяет страница и backend. */}
              <Route path="/reports/tasks" element={<Section item={item}><TaskStatsPage /></Section>} />
            </Fragment>
          ) : item.path === '/registers' ? (
            <Route key={item.path} path="/registers/:registerId?/:tab?" element={<Section item={item}><RegistersPage /></Section>} />
          ) : (
            <Route key={item.path} path={item.path} element={<Section item={item}><StubPage item={item} /></Section>} />
          ),
        )}
        <Route path="/search" element={<SearchPage />} />
        {/* «Профиль» и «Мои сессии» (1.10.0): любому вошедшему, кроме настенного монитора. */}
        <Route path="/profile" element={<ProfilePage />} />
        <Route path="*" element={<HomeRedirect />} />
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}
