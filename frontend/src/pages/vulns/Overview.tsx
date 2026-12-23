// «Уязвимости → Обзор» (1.18.1): что открыто, где горит и как выполняются сроки п. 7.2.
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { vkeys, vulnsApi, type VulnGroup, type VulnMetrics, type VulnOverview } from '../../api/vulns';
import { LineChart, Spark, SplitBar } from '../../components/Charts';
import { EmptyRow, LoadError, SkeletonBlock } from '../../components/TableState';
import { formatDate } from '../registers/logic';
import { DeletedStats } from './Deletion';
import { CRIT_LEVELS, CRIT_TONE, critLevelLabel, dueHint, groupOutlook, groupStats, lastScanOf, scanAgeText, sumStats, trendText, viewPath, type VulnView } from './logic';
import { useTodayIso } from './today';

type Go = (v: VulnView) => void;

function Tiles({ ov, m }: { ov: VulnOverview; m: VulnMetrics | undefined }) {
  const t = sumStats(ov.nodes);
  return (
    <div className="v-kpis" data-testid="vuln-tiles">
      <div className="panel v-kpi"><span className="l">Открыто</span><span className="v">{t.open}</span><span className="src">критических — {t.critical}</span></div>
      <div className="panel v-kpi"><span className="l">Просрочено</span><span className={`v${t.overdue ? ' crit' : ''}`}>{t.overdue}</span><span className="src">{m ? `эскалировано руководству — ${m.escalations.total}` : ' '}</span></div>
      <div className="panel v-kpi"><span className="l">Срок в ближайшие 7 дней</span><span className="v">{t.soon}</span><span className="src">без просроченных</span></div>
      <div className="panel v-kpi">
        <span className="l">Устранено за {m?.fixed.days ?? 30} дней</span>
        <span className="v-kpi-row"><span className="v">{m ? m.fixed.count : '…'}</span>{m && <Spark values={m.series.map((p) => p.fixed)} label={`Устранено по неделям, 12 недель: ${m.series.map((p) => p.fixed).join(', ')}`} />}</span>
        <span className="src">{m ? trendText(m.fixed.count, m.fixed.previous, m.fixed.days) : ' '}</span>
      </div>
    </div>
  );
}

function OnTime({ m }: { m: VulnMetrics }) {
  return (
    <section className="panel" data-testid="vuln-on-time">
      <div className="panel-h"><h3>Выполнение сроков, {m.onTime.days} дней</h3></div>
      <div className="panel-b v-ontime">
        {m.onTime.levels.map((l) => (
          <div key={l.level} className="v-ot">
            <div className="v-ot-h"><span>{critLevelLabel(l.level)}</span><b>{l.percent === null ? 'нет данных' : `${l.percent}%`}</b></div>
            {l.total > 0 && (
              <>
                <span className="v-ot-track" aria-hidden="true"><i style={{ width: `${l.percent}%` }} /></span>
                <span className="hint">в срок {l.onTime} из {l.total}{l.late ? ` · позже срока ${l.late}` : ''}{l.overdue ? ` · открыто с просрочкой ${l.overdue}` : ''}</span>
              </>
            )}
          </div>
        ))}
        {m.fixed.undated > 0 && <p className="hint">Не учтено, дата устранения неизвестна: {m.fixed.undated}.</p>}
      </div>
    </section>
  );
}

function Escalations({ m }: { m: VulnMetrics }) {
  const { total, items } = m.escalations;
  return (
    <section className="panel" data-testid="vuln-escalations">
      <div className="panel-h"><h3>Эскалированы руководству</h3>{total > 0 && <span className="hint">{total > items.length ? `${items.length} из ${total}` : total}</span>}</div>
      <div className="panel-b">
        {total === 0 && <p className="hint">Просроченных без мер дольше 10 рабочих дней нет.</p>}
        {items.map((e) => (
          <Link key={e.recordId} className="v-esc" to={`${viewPath({ kind: 'node', id: e.nodeId })}?record=${e.recordId}`}>
            <span className="min0"><b className="ellipsis">{e.title || `#${e.number}`}</b><span className="hint ellipsis">{e.nodeLabel}</span></span>
            <span className="v-esc-r"><span className={`chip ${CRIT_TONE[e.crit ?? ''] ?? ''}`}>{critLevelLabel(e.crit)}</span><small>просрочено {e.daysOverdue} дн.</small></span>
          </Link>
        ))}
      </div>
    </section>
  );
}

function LastImport({ m, go }: { m: VulnMetrics; go: Go }) {
  const s = m.lastImport;
  return (
    <section className="panel">
      <div className="panel-h"><h3>Последний импорт</h3></div>
      <div className="panel-b">
        {!s && <p className="hint">Сканы ещё не загружали.</p>}
        {s && (
          <button type="button" className="v-last" onClick={() => go({ kind: 'scan', id: s.scanId })}>
            <b>{s.nodeLabel}</b>
            <span className="hint">Скан {formatDate(s.scanDate)} · {s.createdBy}</span>
            <span className="v-last-n">новых {s.created} · повторно {s.reopened} · устранено {s.gone}</span>
            <span className={`chip ${s.handedOver ? 'low' : 'high'}`}>{s.handedOver ? 'Передан ИКТ' : 'Не передан ИКТ'}</span>
          </button>
        )}
      </div>
    </section>
  );
}

function GroupsTable({ groups, ov, go }: { groups: VulnGroup[]; ov: VulnOverview; go: Go }) {
  const today = useTodayIso();
  return (
    <section className="panel" data-testid="vuln-groups">
      <div className="panel-h">
        <h3>По группам</h3>
        <span className="split-legend" aria-hidden="true">{CRIT_LEVELS.map(([k, l]) => <span key={k}><i className={`s-${CRIT_TONE[k]}`} />{l}</span>)}</span>
      </div>
      <div className="tbl-wrap">
        <table className="cat-tbl v-click v-groups">
          <thead><tr><th scope="col">Группа</th><th scope="col" className="v-r">Открыто</th><th scope="col">Критичность</th><th scope="col" className="v-r">Просрочено</th><th scope="col">Ближайший срок</th><th scope="col">Последний скан</th></tr></thead>
          <tbody>
            {groups.length === 0 && <EmptyRow span={6}>Групп ещё нет. Создайте группу и загрузите в неё первый скан.</EmptyRow>}
            {groups.map((g) => {
              const st = groupStats(g, ov.nodes);
              const t = sumStats(st);
              const look = groupOutlook(st);
              const last = lastScanOf(st);
              const due = look.nearestDue;
              return (
                <tr key={g.id} onClick={() => go({ kind: 'group', id: g.id })}>
                  <td>
                    <Link className="v-gname" to={viewPath({ kind: 'group', id: g.id })} onClick={(e) => e.stopPropagation()}>{g.name}</Link>
                    <span className="hint v-sub">{g.system ? 'Распределить по группам' : `${g.kindLabel} · ${g.nodes.map((n) => n.label).join(', ') || 'типов нет'}`}</span>
                  </td>
                  <td className="v-r"><b>{t.open}</b></td>
                  <td><SplitBar parts={look.parts} /></td>
                  <td className={`v-r${t.overdue ? ' v-over' : ''}`}>{t.overdue}</td>
                  <td>{due ? <div className="v-dl"><span>{formatDate(due)}</span><small>{dueHint(due, today, false).text}</small></div> : <span className="hint">{t.notHandedOver ? 'не начался' : '—'}</span>}</td>
                  <td>{last ? <div className="v-dl"><span>{formatDate(last.scanDate)}</span><small>{last.handedOver ? 'передан ИКТ' : 'не передан ИКТ'}</small></div> : <span className="hint">—</span>}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}

export function RootView({ groups, ov, go, canManage, onNewGroup, legacyNodeId }: {
  groups: VulnGroup[]; ov: VulnOverview; go: Go; canManage: boolean; onNewGroup: () => void; legacyNodeId: string | null;
}) {
  const metrics = useQuery({ queryKey: vkeys.metrics, queryFn: vulnsApi.metrics });
  const m = metrics.data;
  const day = (iso: string) => formatDate(iso).slice(0, 5);
  return (
    <>
      <div className="head">
        <div>
          <h1>Уязвимости</h1>
          <p>Срок устранения идёт от передачи отчёта ИКТ. Продлить его можно по обоснованию ОИКТ.</p>
        </div>
        {canManage && <button className="btn primary" type="button" onClick={onNewGroup}>Создать группу</button>}
      </div>
      <Tiles ov={ov} m={m} />
      <div className="v-over2">
        <div className="v-col">
          <GroupsTable groups={groups} ov={ov} go={go} />
          <section className="panel" data-testid="vuln-weeks">
            <div className="panel-h"><h3>Открытые и просроченные, 12 недель</h3><span className="hint">На конец каждой недели</span></div>
            <div className="panel-b">
              {metrics.isError && <LoadError message={metrics.error.message} onRetry={() => void metrics.refetch()} />}
              {metrics.isPending && <SkeletonBlock />}
              {m && (
                <LineChart
                  title="Открытые и просроченные уязвимости по неделям" labels={m.series.map((p) => day(p.date))}
                  series={[{ name: 'Открыто', tone: 'accent', values: m.series.map((p) => p.open) }, { name: 'Просрочено', tone: 'danger', values: m.series.map((p) => p.overdue) }]}
                />
              )}
            </div>
          </section>
        </div>
        <div className="v-col">
          <section className="panel">
            <div className="panel-h"><h3>Ждут передачи ИКТ</h3>{ov.awaiting.length > 0 && <span className="hint">{ov.awaiting.length}</span>}</div>
            <div className="panel-b">
              {ov.awaiting.length === 0 && <p className="hint">Все сканы переданы.</p>}
              {ov.awaiting.map((a) => (
                <button key={a.id} type="button" className="v-await" onClick={() => go({ kind: 'scan', id: a.id })}>
                  <span>{a.nodeLabel}</span><span className="hint">Скан {formatDate(a.scanDate)}</span>
                </button>
              ))}
              {ov.awaiting.length > 0 && <p className="hint">До передачи сроки по новым уязвимостям не идут.</p>}
            </div>
          </section>
          {m && <><OnTime m={m} /><Escalations m={m} /><LastImport m={m} go={go} /></>}
          <section className="panel" data-testid="stale-nodes">
            <div className="panel-h"><h3>Узлов без скана дольше порога: {ov.staleNodes.length}</h3></div>
            <div className="panel-b">
              {ov.staleNodes.length === 0 && <p className="hint">Все узлы сканировались вовремя.</p>}
              {ov.staleNodes.map((n) => (
                <button key={n.nodeId} type="button" className="v-await" onClick={() => go({ kind: 'node', id: n.nodeId })}>
                  <span>{n.label}</span><span className="hint v-age stale">{scanAgeText(n.ageDays)}</span>
                </button>
              ))}
              <p className="hint">Порог — {ov.scanMaxAgeDays} дн., «Без группы» не считается.</p>
            </div>
          </section>
          {metrics.isPending && <section className="panel panel-b"><SkeletonBlock rows={6} /></section>}
        </div>
      </div>
      <div className="row v-between v-mt">
        <DeletedStats scope={{}} />
        {/* «Без группы» скрыта, когда записей не осталось; её сканы — здесь (1.6.1). */}
        {legacyNodeId && <button className="btn sm ghost" type="button" onClick={() => go({ kind: 'node', id: legacyNodeId })}>Архив сканов прежнего реестра</button>}
      </div>
    </>
  );
}
