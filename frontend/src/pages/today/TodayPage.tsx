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
import { dayTitle, plural, quickAction, vulnByGroup } from './logic';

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
  const docList = useQuery({ queryKey: docKeys.list({ archived: false, waiting: true }), queryFn: () => docsApi.list({ archived: false, waiting: true }) });
  const vulns = useQuery({ queryKey: vkeys.overview, queryFn: vulnsApi.overview });
  const vulnGroups = useQuery({ queryKey: vkeys.groups, queryFn: vulnsApi.groups });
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
  const vg = vulns.data && vulnGroups.data ? vulnByGroup(vulnGroups.data.items, vulns.data.nodes) : null;
  const ack = myDuty.data?.pendingAck ?? [];
  const approve = (docs.data?.waitingForMe ?? 0) + ack.length;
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
      {total > items.length && <Link className="btn sm link" to="/tasks?scope=all&v=mine">Ещё {total - items.length} — на странице «Задачи»</Link>}
    </section>
  );

  const c = d?.mine.counts;
  const nothing = d && c && c.overdue + c.today + c.week === 0;
  const shown = (docList.data?.items ?? []).filter((x) => x.waitingForMe).slice(0, 5);

  return (
    <>
      <div className="head">
        <div>
          <h1>Мой день</h1>
          <p>{d ? `${dayTitle(d.today)}. Здравствуйте, ${firstName}.` : 'Загрузка…'}</p>
        </div>
        <div className="row">
          <Link className="btn" to="/tasks?scope=all&v=mine">Все мои задачи</Link>
        </div>
      </div>

      <h2 className="sr-only">Требует внимания</h2>
      <div className="today-kpis" role="list" aria-label="Требует внимания">
        <Link role="listitem" className={`kpi kpi-link${c?.overdue ? ' bad' : ''}`} to="/tasks?scope=all&v=mine&due=overdue" data-testid="today-kpi-overdue">
          <div className="l">Просрочено у меня</div><div className="v">{c?.overdue ?? '—'}</div>
        </Link>
        <a role="listitem" className="kpi kpi-link" href="#today-today" data-testid="today-kpi-today">
          <div className="l">Срок сегодня</div><div className="v">{c?.today ?? '—'}</div>
        </a>
        <a role="listitem" className={`kpi kpi-link${d?.review.total ? ' warn' : ''}`} href="#today-review" data-testid="today-kpi-review">
          <div className="l">Жду моей проверки</div><div className="v">{d?.review.total ?? '—'}</div>
        </a>
        <Link role="listitem" className={`kpi kpi-link${approve ? ' warn' : ''}`} to="/documents?filter=waiting" data-testid="today-kpi-approve">
          <div className="l">Согласовать и ознакомиться</div><div className="v">{docs.data && myDuty.data ? approve : '—'}</div>
        </Link>
      </div>

      <div className="today-grid">
        <div className="panel today-main">
          <div className="panel-h"><h3>Мои задачи</h3>{c && <span className="hint">открытых — {c.total}</span>}</div>
          <div className="today-body">
            {day.isError && <div className="banner red">Не удалось загрузить задачи. Обновите страницу.</div>}
            {day.isPending && <><span className="skel" /><span className="skel" /><span className="skel" /></>}
            {nothing && <div className="empty" data-testid="today-empty">На сегодня и эту неделю задач со сроком нет.</div>}
            {d && d.mine.counts.overdue > 0 && group('Просрочено', d.mine.overdue, d.mine.counts.overdue, 'today-overdue', ' bad')}
            {d && d.mine.counts.today > 0 && <div id="today-today">{group('Сегодня', d.mine.today, d.mine.counts.today, 'today-today')}</div>}
            {d && d.mine.counts.week > 0 && group('На этой неделе', d.mine.week, d.mine.counts.week, 'today-week')}
            {d && c && c.later + c.noDue > 0 && (
              <p className="hint">Позже — {c.later}, без срока — {c.noDue} {plural(c.later + c.noDue, 'задача', 'задачи', 'задач')}. <Link to="/tasks?scope=all&v=mine">Показать все</Link></p>
            )}
          </div>
        </div>

        <aside className="today-side" aria-label="Ждут меня">
          <section className="panel today-card" id="today-review" data-testid="today-review">
            <h3 className="l">Жду моей проверки <span className="count">{d?.review.total ?? 0}</span></h3>
            {d && d.review.total === 0 && <div className="hint">Задач на вашей проверке нет</div>}
            {d && d.review.items.length > 0 && (
              <ul className="today-mini">
                {d.review.items.slice(0, 5).map((t) => (
                  <li key={t.id} data-testid="today-review-task"><Link to={`/tasks?task=${t.id}`}><span className="mono today-n">#{t.number}</span> {t.title}</Link>
                    <span className="hint">{t.assignee?.fullName ?? ''}</span></li>
                ))}
              </ul>
            )}
            {d && d.review.total > 5 && <Link className="btn sm link" to="/tasks?v=review&scope=all">Ещё {d.review.total - 5}</Link>}
          </section>

          <section className="panel today-card" data-testid="today-approve">
            <h3 className="l">Согласовать и ознакомиться <span className="count">{approve}</span></h3>
            {approve === 0 && docs.data && myDuty.data && <div className="hint">Ничего не ждёт вашего решения</div>}
            {(shown.length > 0 || ack.length > 0) && (
              <ul className="today-mini">
                {shown.map((x) => (
                  <li key={x.id}><Link to={`/documents?doc=${x.id}`}>{x.title}</Link><span className="hint">{x.stageName}</span></li>
                ))}
                {ack.map((p) => (
                  <li key={p.id}><Link to={`/duty?s=${p.id}`}>График SOC · {p.monthLabel}</Link><span className="hint">ознакомиться, версия {p.versionNo}</span></li>
                ))}
              </ul>
            )}
            {(docs.data?.waitingForMe ?? 0) > shown.length && <Link className="btn sm link" to="/documents?filter=waiting">Все документы, ждущие вас</Link>}
          </section>

          <section className="panel today-card" data-testid="today-vulns">
            <h3 className="l"><Link to="/vulns">Сроки уязвимостей</Link></h3>
            {vg && vg.length === 0 && <div className="hint">Открытых уязвимостей нет</div>}
            {vg && vg.length > 0 && (
              <>
                <div className="today-legend" aria-hidden="true"><span className="k od" />просрочено <span className="k sn" />≤ 7 дн <span className="k lt" />позже</div>
                <ul className="today-vg">
                  {vg.slice(0, 6).map((g) => {
                    const sum = g.overdue + g.soon + g.later || 1;
                    return (
                      <li key={g.id}>
                        <div className="today-vg-h"><Link to="/vulns">{g.name}</Link>
                          <span className="mono" aria-label={`Просрочено ${g.overdue}, до 7 дней ${g.soon}, позже ${g.later}`}>
                            <b className={g.overdue ? 'tone-crit' : ''}>{g.overdue}</b> · {g.soon} · {g.later}
                          </span>
                        </div>
                        <div className="today-bar" aria-hidden="true">
                          <span className="od" style={{ width: `${(g.overdue / sum) * 100}%` }} />
                          <span className="sn" style={{ width: `${(g.soon / sum) * 100}%` }} />
                          <span className="lt" style={{ width: `${(g.later / sum) * 100}%` }} />
                        </div>
                        {g.notHanded > 0 && <div className="hint">не передано ИКТ — {g.notHanded}</div>}
                      </li>
                    );
                  })}
                </ul>
              </>
            )}
          </section>

          <Link className="panel today-card" to="/duty" data-testid="today-duty">
            <div className="l">Дежурный SOC</div>
            {duty.data?.current.length ? (
              <ul className="today-duty">
                {duty.data.current.map((p) => <li key={`${p.userId}-${p.shift.id}`}><b>{p.name}</b> <span className="hint">{p.shift.name}, до {p.endLocal.time}{p.replaces ? ` · в графике ${p.replaces.name}` : ''}</span></li>)}
              </ul>
            ) : <div className="hint">{duty.data?.hasSchedule === false ? 'Нет утверждённого графика' : 'Сейчас на смене никого'}</div>}
            {myDuty.data?.upcoming[0] && (
              <div className="hint">Моя ближайшая смена: {myDuty.data.upcoming[0].startLocal.date.split('-').reverse().join('.')} {myDuty.data.upcoming[0].startLocal.time}</div>
            )}
          </Link>
        </aside>
      </div>
    </>
  );
}
