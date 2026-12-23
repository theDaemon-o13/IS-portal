// «Уязвимости → Задачи и сроки» (1.18.0): автозадачи правил «Уязвимостей». Сверху — группы с подгруппами «тип систем ×
// правило», под ними — общие список, доска и карточка задач. Главное число — записи с активными задачами.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import type { Me } from '../../api/client';
import { settingsApi } from '../../api/settings';
import { BULK_MAX, tasksApi, tkeys, type BoardFilter, type Task, type VulnTaskGroups } from '../../api/tasks';
import { Overlay } from '../../components/Overlay';
import { useToast } from '../../components/Toast';
import { FormError } from '../../components/FormError';
import { formatDate } from '../registers/logic';
import { AutoChainsDialog, canTidyAuto } from '../tasks/AutoChainsDialog';
import { actionNeedsComment, plural } from '../tasks/logic';
import { TasksView } from '../tasks/TasksPage';
import { SkeletonBlock } from '../../components/TableState';

type Group = VulnTaskGroups['groups'][number];
type Sub = Group['items'][number];
const TAKE_MAX = 200;
const num = (n: number) => n.toLocaleString('ru-RU');
const tasksText = (n: number) => `${num(n)} ${plural(n, 'задача', 'задачи', 'задач')}`;
const recordsText = (n: number) => `${num(n)} ${plural(n, 'запись', 'записи', 'записей')}`;

/** Не назначенные задачи подгруппы, которые можно взять себе; не больше TAKE_MAX за раз. */
async function takeable(s: Sub): Promise<{ list: Task[]; more: boolean }> {
  const f: BoardFilter = { archived: false, group: false, scope: 'vulns', view: 'unassigned', nodeId: s.nodeId ?? undefined, automationId: s.automationId };
  const page = await tasksApi.taskList(f, 'due', 'asc', undefined, Math.min(TAKE_MAX, BULK_MAX));
  return { list: page.items.filter((t) => t.actions.includes('take')), more: page.nextCursor !== null };
}

function Groups({ pick, picked }: { pick: (nodeId: string, automationId: string) => void; picked: { nodeId: string; automationId: string } }) {
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery({ queryKey: tkeys.vulnGroups, queryFn: tasksApi.vulnGroups });
  const statuses = useQuery({ queryKey: tkeys.statuses, queryFn: () => settingsApi.items('task_statuses', false) });
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const [ask, setAsk] = useState<{ sub: Sub; group: string; list: Task[]; more: boolean; comment: string; needComment: boolean } | null>(null);
  const load = useMutation({
    mutationFn: async (x: { sub: Sub; group: string }) => ({ ...x, ...(await takeable(x.sub)) }),
    onSuccess: (r) => {
      const first = r.list[0];
      if (!first) toast('Свободных задач для вас здесь нет', 'warn');
      else setAsk({ ...r, comment: '', needComment: actionNeedsComment(statuses.data?.items ?? [], first, 'take') });
    },
  });
  const take = useMutation({
    mutationFn: () => tasksApi.takeMany((ask?.list ?? []).map((t) => ({ id: t.id, version: t.version })), ask?.comment.trim() || undefined),
    onSuccess: async (r) => { setAsk(null); await qc.invalidateQueries({ queryKey: tkeys.all }); toast(`Взято задач: ${r.taken}`); },
    // Задачу успели взять или изменить — не берётся ни одна; окно закрывается, числа обновляются.
    onError: async () => { setAsk(null); await qc.invalidateQueries({ queryKey: tkeys.all }); },
  });
  const toggle = (id: string) => setOpen((s) => { const n = new Set(s); if (!n.delete(id)) n.add(id); return n; });
  if (q.isPending) return <div className="panel panel-b"><SkeletonBlock /></div>;
  if (q.isError) return <div className="form-error" role="alert">{q.error.message}</div>;
  if (!q.data.groups.length) return <div className="panel panel-b hint vt" data-testid="vt-empty">Активных автозадач нет.</div>;
  return (
    <section className="panel vt" aria-label="Группы" data-testid="vuln-task-groups">
      {!ask && !load.isPending && <FormError error={load.error ?? take.error} text="Не удалось взять задачи" />}
      {q.data.groups.map((g) => {
        const id = g.groupId ?? 'none';
        const isOpen = open.has(id) || g.items.some((s) => s.automationId === picked.automationId && s.nodeId === picked.nodeId);
        return (
          <div key={id} className="vt-g" data-group={g.name}>
            <button type="button" className="vt-h" aria-expanded={isOpen} onClick={() => toggle(id)}>
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true"><path d={isOpen ? 'M6 9l6 6 6-6' : 'M9 6l6 6-6 6'} /></svg>
              <span className="vt-name">{g.name}</span>
              <span className="vt-main" data-testid="vt-records">{recordsText(g.records)}</span>
              <span className="hint">{tasksText(g.tasks)}{g.unassigned > 0 && ` · не назначено ${num(g.unassigned)}`}</span>
              {g.overdue > 0 && <span className="chip crit">просрочено {num(g.overdue)}</span>}
            </button>
            {isOpen && (
              <ul className="vt-subs">
                {g.items.map((s) => {
                  const on = picked.automationId === s.automationId && picked.nodeId === (s.nodeId ?? '');
                  return (
                    <li key={`${s.nodeId}:${s.automationId}`} className={on ? 'on' : ''} data-sub={`${s.node}: ${s.rule}`}>
                      <div className="vt-t">
                        <b>{s.node}</b> <span>{s.rule}</span> {s.escalation && <span className="chip high">эскалация</span>}
                        <div className="hint">
                          {recordsText(s.records)} · {tasksText(s.tasks)}{s.unassigned > 0 && ` · не назначено ${num(s.unassigned)}`}
                          {s.overdue > 0 && <> · <span className="late-t">просрочено {num(s.overdue)}</span></>}
                          {s.nearestDue && ` · ближайший срок ${formatDate(s.nearestDue)}`}
                        </div>
                      </div>
                      <div className="row">
                        {s.unassigned > 0 && <button type="button" className="btn sm" disabled={load.isPending || !statuses.isSuccess} onClick={() => { take.reset(); load.mutate({ sub: s, group: g.name }); }}>Взять себе все</button>}
                        <button type="button" className="btn ghost sm" aria-pressed={on} onClick={() => (on ? pick('', '') : pick(s.nodeId ?? '', s.automationId))}>{on ? 'Показать все' : 'Показать'}</button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        );
      })}
      {ask && (
        <Overlay>
          <div className="backdrop" role="presentation">
            <form className="modal panel" role="dialog" aria-modal="true" aria-labelledby="vt-take" onSubmit={(e) => { e.preventDefault(); take.mutate(); }}
              onKeyDown={(e) => { if (e.key === 'Escape' && !take.isPending) setAsk(null); }}>
              <h2 id="vt-take">Взять себе {tasksText(ask.list.length)}?</h2>
              <p>{ask.group}, {ask.sub.node}: {ask.sub.rule}.{ask.more && ` За раз берётся не больше ${TAKE_MAX} — ближайшие по сроку.`}</p>
              <ul className="vt-list">
                {ask.list.slice(0, 5).map((t) => <li key={t.id}><span className="mono">#{t.number}</span> {t.title}</li>)}
                {ask.list.length > 5 && <li className="hint">… и ещё {ask.list.length - 5}</li>}
              </ul>
              {ask.needComment && (
                <textarea className="inp" required maxLength={4000} aria-label="Комментарий" placeholder="Комментарий обязателен" value={ask.comment} onChange={(e) => setAsk({ ...ask, comment: e.target.value })} />
              )}
              <div className="row end mt12">
                <button className="btn" type="button" disabled={take.isPending} onClick={() => setAsk(null)}>Отмена</button>
                <button className="btn primary" type="submit" autoFocus disabled={take.isPending || (ask.needComment && !ask.comment.trim())}>{take.isPending ? 'Выполняется…' : 'Взять себе'}</button>
              </div>
            </form>
          </div>
        </Overlay>
      )}
    </section>
  );
}

export function VulnTasks({ me, nodeName }: { me: Me; nodeName: (id: string) => string | undefined }) {
  const [tidy, setTidy] = useState(false);
  return (
    <>
      <TasksView place={{
        scope: 'vulns', title: 'Задачи и сроки',
        intro: 'Задачи, которые ставят правила «Уязвимостей»: напоминания о сроках и эскалации п. 7.4.',
        actions: canTidyAuto(me) ? <button className="btn" type="button" onClick={() => setTidy(true)}>Цепочки и очистка</button> : undefined,
        top: (pick, picked) => <Groups pick={pick} picked={picked} />, nodeName,
      }} />
      {tidy && <AutoChainsDialog source="vuln_group" onClose={() => setTidy(false)} />}
    </>
  );
}
