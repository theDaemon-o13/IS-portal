import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useOutletContext } from 'react-router-dom';
import type { Me } from '../../api/client';
import { docsApi, dkeys as docKeys } from '../../api/documents';
import { dutyApi, dkeys as dutyKeys } from '../../api/duty';
import { settingsApi } from '../../api/settings';
import { tasksApi, tkeys, type Task } from '../../api/tasks';
import { vkeys, vulnsApi } from '../../api/vulns';
import { useToast } from '../../components/Toast';
import { dueLabel, type ProcessAction } from '../tasks/logic';
import { dayTitle, plural, quickAction, vulnTotals } from './logic';

/**
 * «Мой день» (1.16.0, задание, раздел 5): стартовая страница сотрудника ИБ. Что сделать мне сегодня — мои задачи по
 * сроку и задачи на моей проверке; справа — документы, ждущие меня, уязвимости со сроком и дежурство. Только чтение,
 * кроме кнопки процесса без обязательного комментария (её проверяет backend, как в карточке).
 */
export function TodayPage() {
  const me = useOutletContext<Me>();
  const qc = useQueryClient();
  const toast = useToast();
  const day = useQuery({ queryKey: tkeys.myDay, queryFn: tasksApi.myDay });
  const statuses = useQuery({ queryKey: tkeys.statuses, queryFn: () => settingsApi.items('task_statuses', false) });
  const docs = useQuery({ queryKey: docKeys.summary, queryFn: docsApi.summary });
  const vulns = useQuery({ queryKey: vkeys.overview, queryFn: vulnsApi.overview });
  const duty = useQuery({ queryKey: dutyKeys.now, queryFn: dutyApi.now });
  const myDuty = useQuery({ queryKey: dutyKeys.my, queryFn: dutyApi.my });

  const act = useMutation({
    mutationFn: ({ t, a }: { t: Task; a: ProcessAction }) => tasksApi.action(t.id, a, t.version),
    onSuccess: async (r) => {
      await qc.invalidateQueries({ queryKey: tkeys.all });
      toast(`Задача #${r.number} → ${r.status.value}`);
    },
    onError: (e) => toast(e instanceof Error ? e.message : 'Не удалось выполнить действие', 'error'),
  });

  const d = day.data;
  const cols = statuses.data?.items ?? [];
  const v = vulnTotals(vulns.data?.nodes ?? []);
  const firstName = me.fullName.split(/\s+/)[1] ?? me.fullName;

  const row = (t: Task) => {
    const due = dueLabel(t, d?.today ?? '');
    const quick = quickAction(t, cols);
    return (
      <li key={t.id} className="today-row" data-testid="today-task">
        <Link className="today-t" to={`/tasks?task=${t.id}`}>
          <span className="mono today-n">#{t.number}</span>
          <span className="today-title">{t.title}</span>
        </Link>
        <span className="chip">{t.status.value}</span>
        <span className={`today-due${due.late ? ' late' : ''}`}>{due.text}</span>
        {quick ? (
          <button type="button" className="btn sm" disabled={act.isPending} onClick={() => act.mutate({ t, a: quick.action })}>{quick.label}</button>
        ) : (
          <Link className="btn sm ghost" to={`/tasks?task=${t.id}`}>Открыть</Link>
        )}
      </li>
    );
  };
  const group = (title: string, items: Task[], total: number, testid: string, tone = '') => (
    <section className={`today-g${tone}`} data-testid={testid} aria-label={title}>
      <h3>{title} <span className="count">{total}</span></h3>
      {items.length > 0 && <ul className="today-list">{items.map(row)}</ul>}
      {total > items.length && <Link className="btn sm link" to="/tasks">Ещё {total - items.length} — на странице «Задачи»</Link>}
    </section>
  );

  const c = d?.mine.counts;
  const nothing = d && c && c.overdue + c.today + c.week === 0 && d.review.total === 0;

  return (
    <>
      <div className="head">
        <div>
          <h1>Мой день</h1>
          <p>{d ? `${dayTitle(d.today)}. Здравствуйте, ${firstName}.` : 'Загрузка…'}</p>
        </div>
        <div className="row">
          <Link className="btn" to="/tasks">Все задачи</Link>
        </div>
      </div>

      <div className="today-kpis" role="list" aria-label="Коротко">
        <Link role="listitem" className={`kpi kpi-link${c?.overdue ? ' bad' : ''}`} to="/tasks?overdue=1" data-testid="today-kpi-overdue">
          <div className="l">Мои просроченные</div><div className="v">{c?.overdue ?? '—'}</div>
        </Link>
        <div role="listitem" className="kpi"><div className="l">Срок сегодня</div><div className="v">{c?.today ?? '—'}</div></div>
        <div role="listitem" className="kpi"><div className="l">На этой неделе</div><div className="v">{c?.week ?? '—'}</div></div>
        <div role="listitem" className={`kpi${d?.review.total ? ' warn' : ''}`} data-testid="today-kpi-review">
          <div className="l">Ждут моей проверки</div><div className="v">{d?.review.total ?? '—'}</div>
        </div>
      </div>

      <div className="today-grid">
        <div className="panel today-main">
          <div className="panel-h"><h3>Что сделать</h3></div>
          <div className="today-body">
            {day.isError && <div className="banner red">Не удалось загрузить задачи. Обновите страницу.</div>}
            {day.isPending && <><span className="skel" /><span className="skel" /><span className="skel" /></>}
            {nothing && <div className="empty" data-testid="today-empty">На сегодня и эту неделю задач со сроком нет.{c?.noDue ? ` Без срока — ${c.noDue}.` : ''}</div>}
            {d && d.review.total > 0 && group('Ждут моей проверки', d.review.items, d.review.total, 'today-review')}
            {d && d.mine.counts.overdue > 0 && group('Просрочено', d.mine.overdue, d.mine.counts.overdue, 'today-overdue', ' bad')}
            {d && d.mine.counts.today > 0 && group('Сегодня', d.mine.today, d.mine.counts.today, 'today-today')}
            {d && d.mine.counts.week > 0 && group('На этой неделе', d.mine.week, d.mine.counts.week, 'today-week')}
            {d && c && c.later + c.noDue > 0 && (
              <p className="hint">Позже — {c.later}, без срока — {c.noDue} {plural(c.later + c.noDue, 'задача', 'задачи', 'задач')}. Все — на странице «Задачи».</p>
            )}
          </div>
        </div>

        <aside className="today-side">
          <Link className="panel today-card" to="/documents?filter=waiting" data-testid="today-docs">
            <div className="l">Документы ждут вас</div>
            <div className="v">{docs.data?.waitingForMe ?? '—'}</div>
            {!!docs.data?.reviewOverdue && <div className="hint">Пересмотр просрочен: {docs.data.reviewOverdue}</div>}
          </Link>
          <Link className="panel today-card" to="/vulns" data-testid="today-vulns">
            <div className="l">Уязвимости</div>
            <div className="today-pair">
              <div><div className={`v${v.overdue ? ' tone-crit' : ''}`}>{vulns.data ? v.overdue : '—'}</div><div className="hint">просрочено</div></div>
              <div><div className="v">{vulns.data ? v.soon : '—'}</div><div className="hint">срок ≤ 7 дн</div></div>
            </div>
          </Link>
          <Link className="panel today-card" to="/duty" data-testid="today-duty">
            <div className="l">Дежурство SOC</div>
            {duty.data?.current.length ? (
              <ul className="today-duty">
                {duty.data.current.map((p) => <li key={`${p.userId}-${p.shift.id}`}><b>{p.name}</b> <span className="hint">{p.shift.name}, до {p.endLocal.time}</span></li>)}
              </ul>
            ) : <div className="hint">{duty.data?.hasSchedule === false ? 'Нет утверждённого графика' : 'Сейчас на смене никого'}</div>}
            {myDuty.data?.upcoming[0] && (
              <div className="hint">Моя ближайшая смена: {myDuty.data.upcoming[0].startLocal.date.split('-').reverse().join('.')} {myDuty.data.upcoming[0].startLocal.time}</div>
            )}
            {!!myDuty.data?.pendingAck.length && <div className="hint tone-accent">Ознакомьтесь с графиком: {myDuty.data.pendingAck.map((p) => p.monthLabel).join(', ')}</div>}
          </Link>
        </aside>
      </div>
    </>
  );
}
