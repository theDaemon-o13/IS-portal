// Показатели «Уязвимости → Обзор» (релиз 1.18.1): устранено за 30 дней, выполнение сроков п. 7.2 за 90 дней,
// эскалации п. 7.4, открытые и просроченные за 12 недель. Только чтение: в схеме нет даты устранения, поэтому прошлое
// состояние восстанавливается откатом изменений из журнала (audit_log), а дата устранения по скану — дата самого скана.
import type { Db } from '../../lib/db.js';
import { parseDateText, parseNumberText, type Values } from '../../lib/register-values.js';
import { addDaysIso, daysBetween, todayIso } from '../../lib/today.js';
import { calendarFor, dateOf, isClosed, loadRegister, type FieldMeta, type RegisterDef } from '../registers/definition.js';
import { annulledScanIds } from './annul.service.js';
import { CRIT_KEYS, type CritKey } from '../../lib/vuln-score.js';
import { VULN_FIELDS, VULN_REGISTER_KEY, vulnFields, type VulnFields } from './definition.js';
import { nodeLabel } from './groups.service.js';

export const FIXED_DAYS = 30;
export const ON_TIME_DAYS = 90;
export const SERIES_WEEKS = 12;
const ESCALATIONS_SHOWN = 5;

const iso = (d: Date) => d.toISOString().slice(0, 10);

/** Изменение записи из журнала: `on` — день, к которому оно относится (у скана — дата скана, а не загрузки). */
interface Step {
  on: string;
  /** Скан аннулирован: изменение осталось в реестре, но даты у него нет. */
  annulled: boolean;
  changes: { fieldId: string; from: string; to: string }[];
}

/** Текст из журнала → значение поля. Названия значений могли переименовать: исходные известны по системному ключу. */
function parseLogged(field: FieldMeta, text: string): Values[string] | undefined {
  if (!text) return undefined;
  if (field.type === 'date') return parseDateText(text) ?? undefined;
  if (field.type === 'number') return parseNumberText(text) ?? undefined;
  if (field.type !== 'select') return text;
  const spec = VULN_FIELDS.find((f) => f.key === field.systemKey)?.options?.find((o) => o.label === text);
  return (field.options.find((o) => o.label === text) ?? field.options.find((o) => spec?.key && o.systemKey === spec.key))?.id;
}

async function loadSteps(db: Db, vf: VulnFields, since: string, tz: (at: Date) => string): Promise<Map<string, Step[]>> {
  const fields = [vf.status, vf.crit, vf.notified, vf.legacyDue, vf.newDue, vf.measures, vf.extDays, vf.due].map((f) => f.id);
  // Дата скана не позже дня его загрузки, поэтому журнала с начала окна достаточно. Сутки запаса — на часовой пояс.
  const rows = await db.$queryRaw<{ entity_id: string; at: Date; scan_id: string | null; changes: Step['changes'] }[]>`
    SELECT a.entity_id, a.at, a.diff->'after'->>'scanId' AS scan_id,
      (SELECT jsonb_agg(c) FROM jsonb_array_elements(a.diff->'after'->'changes') c WHERE c->>'fieldId' = ANY(${fields})) AS changes
    FROM audit_log a
    WHERE a.entity = 'register_record' AND a.action = 'register_record.updated' AND a.at >= ${new Date(`${addDaysIso(since, -1)}T00:00:00Z`)}
      AND jsonb_typeof(a.diff->'after'->'changes') = 'array'
      AND EXISTS (SELECT 1 FROM jsonb_array_elements(a.diff->'after'->'changes') c WHERE c->>'fieldId' = ANY(${fields}))
    ORDER BY a.at DESC, a.id DESC`;
  // Передача ИКТ тоже хранит scanId, но относится к дню передачи отметки, а не к дате скана: дату скана берут только статусы.
  const scanIds = [...new Set(rows.flatMap((r) => (r.scan_id && r.changes.some((c) => c.fieldId === vf.status.id) ? [r.scan_id] : [])))];
  const scanDates = new Map((await db.vulnScan.findMany({ where: { id: { in: scanIds } }, select: { id: true, scanDate: true } })).map((s) => [s.id, iso(s.scanDate)]));
  const annulled = new Set(await annulledScanIds(db));
  const out = new Map<string, Step[]>();
  for (const r of rows) {
    const scanDate = r.scan_id && r.changes.some((c) => c.fieldId === vf.status.id) ? scanDates.get(r.scan_id) : undefined;
    const step: Step = { on: scanDate ?? tz(r.at), annulled: r.scan_id !== null && annulled.has(r.scan_id), changes: r.changes };
    const list = out.get(r.entity_id);
    if (list) list.push(step);
    else out.set(r.entity_id, [step]);
  }
  return out;
}

/** Значения и срок записи на конец дня: изменения после этого дня откатываются от новых к старым. */
function stateOn(reg: RegisterDef, vf: VulnFields, values: Values, steps: readonly Step[], day: string) {
  const at = new Map(Object.entries(values));
  // Продление и его отмена пишут в журнал сам срок «было → стало», а не «Продлено, дн.».
  let due: string | null | undefined;
  for (const s of steps) {
    if (s.on <= day) continue;
    for (const c of s.changes) {
      if (c.fieldId === vf.due.id) {
        due = parseDateText(c.from);
        continue;
      }
      const field = reg.fields.find((f) => f.id === c.fieldId);
      if (!field) continue;
      const before = parseLogged(field, c.from);
      if (before === undefined) at.delete(field.id);
      else at.set(field.id, before);
      if (field.id !== vf.status.id) due = undefined;
    }
  }
  return { values: Object.fromEntries(at) as Values, due };
}

export async function vulnMetrics(db: Db, today: string = todayIso()) {
  const row = await db.register.findUniqueOrThrow({ where: { systemKey: VULN_REGISTER_KEY } });
  const reg = await loadRegister(db, row.id);
  const vf = vulnFields(reg);
  const calendar = await calendarFor(db, reg);
  const since = addDaysIso(today, -(ON_TIME_DAYS - 1));
  const [records, steps, events] = await Promise.all([
    db.vulnRecord.findMany({
      where: { record: { deletedAt: null, archivedAt: null } },
      select: {
        recordId: true, nodeId: true, firstScan: { select: { scanDate: true } },
        record: { select: { number: true, values: true, createdAt: true } },
      },
    }),
    loadSteps(db, vf, since, (at) => todayIso(at)),
    db.automationEvent.findMany({ where: { registerId: reg.id, eventType: 'escalate' }, select: { recordId: true, triggerKey: true, fireAt: true } }),
  ]);
  const fixedId = vf.status.options.find((o) => o.systemKey === 'fixed')?.id;
  const critOf = (values: Values): CritKey | null => {
    const key = vf.crit.options.find((o) => o.id === values[vf.crit.id])?.systemKey;
    return CRIT_KEYS.find((k) => k === key) ?? null;
  };
  const escalatedOn = new Map(events.map((e) => [`${e.recordId}|${e.triggerKey}`, iso(e.fireAt)]));

  const days = Array.from({ length: SERIES_WEEKS }, (_, i) => addDaysIso(today, -7 * (SERIES_WEEKS - 1 - i)));
  const series = days.map((date) => ({ date, open: 0, overdue: 0, fixed: 0 }));
  const onTime = new Map(CRIT_KEYS.map((k) => [k, { level: k, onTime: 0, late: 0, overdue: 0 }]));
  let fixed = 0;
  let fixedPrevious = 0;
  let undated = 0;
  const escalated: { recordId: string; nodeId: string; number: number; title: string; crit: CritKey | null; due: string; daysOverdue: number; escalatedOn: string }[] = [];

  for (const r of records) {
    const values = (r.record.values ?? {}) as Values;
    const own = steps.get(r.recordId) ?? [];
    const due = dateOf(reg, vf.due, values, calendar);
    const crit = critOf(values);
    const created = todayIso(r.record.createdAt);
    const seen = r.firstScan ? iso(r.firstScan.scanDate) : created;
    const started = seen < created ? seen : created;

    if (values[vf.status.id] === fixedId) {
      // Последний переход в «Устранена». Повторно открытые записи сюда не попадают: они сейчас открыты.
      const last = own.find((s) => s.changes.some((c) => c.fieldId === vf.status.id));
      if (last && !last.annulled) {
        if (last.on > addDaysIso(today, -FIXED_DAYS)) fixed++;
        else if (last.on > addDaysIso(today, -2 * FIXED_DAYS)) fixedPrevious++;
        const week = series.find((s) => last.on <= s.date && last.on > addDaysIso(s.date, -7));
        if (week) week.fixed++;
        const level = crit && due && last.on >= since ? onTime.get(crit) : undefined;
        if (level) level[last.on <= (due as string) ? 'onTime' : 'late']++;
      } else if (last || created >= since) undated++;
    } else if (!isClosed(reg, values) && due && due < today) {
      const level = crit && due >= since ? onTime.get(crit) : undefined;
      if (level) level.overdue++;
      const on = escalatedOn.get(`${r.recordId}|${due}`);
      // Меры появились — условие п. 7.4 больше не выполняется.
      if (on && !values[vf.measures.id]) {
        escalated.push({
          recordId: r.recordId, nodeId: r.nodeId, number: r.record.number, title: String(values[vf.cve.id] ?? ''), crit,
          due, daysOverdue: daysBetween(due, today), escalatedOn: on,
        });
      }
    }

    for (const point of series) {
      if (started > point.date) continue;
      // Чаще всего запись за неделю не менялась: срок уже посчитан.
      const past = own.some((s) => s.on > point.date) ? stateOn(reg, vf, values, own, point.date) : { values, due };
      if (isClosed(reg, past.values)) continue;
      point.open++;
      const pastDue = past.due !== undefined ? past.due : dateOf(reg, vf.due, past.values, calendar);
      if (pastDue && pastDue < point.date) point.overdue++;
    }
  }

  escalated.sort((a, b) => b.daysOverdue - a.daysOverdue || a.number - b.number);
  const top = escalated.slice(0, ESCALATIONS_SHOWN);
  const nodes = await db.vulnNode.findMany({ where: { id: { in: top.map((e) => e.nodeId) } }, include: { group: true, systemType: true } });
  const labels = new Map(nodes.map((n) => [n.id, nodeLabel(n)]));
  const annulled = await annulledScanIds(db);
  const lastScan = await db.vulnScan.findFirst({
    where: { legacyReportId: null, node: { deletedAt: null, group: { deletedAt: null } }, ...(annulled.length ? { id: { notIn: annulled } } : {}) },
    include: { node: { include: { group: true, systemType: true } }, creator: { select: { fullName: true } } },
    orderBy: { createdAt: 'desc' },
  });
  const outcomes = lastScan ? await db.vulnRecordScan.groupBy({ by: ['outcome'], where: { scanId: lastScan.id }, _count: { _all: true } }) : [];
  const count = (outcome: string) => outcomes.find((o) => o.outcome === outcome)?._count._all ?? 0;
  return {
    today,
    fixed: { days: FIXED_DAYS, count: fixed, previous: fixedPrevious, undated },
    onTime: {
      days: ON_TIME_DAYS,
      levels: [...onTime.values()].map((l) => {
        const total = l.onTime + l.late + l.overdue;
        return { ...l, total, percent: total ? Math.round((l.onTime / total) * 100) : null };
      }),
    },
    escalations: { total: escalated.length, items: top.map((e) => ({ ...e, nodeLabel: labels.get(e.nodeId) ?? '' })) },
    series,
    lastImport: lastScan ? {
      scanId: lastScan.id, nodeId: lastScan.nodeId, nodeLabel: nodeLabel(lastScan.node), scanDate: iso(lastScan.scanDate), fileName: lastScan.fileName,
      createdAt: lastScan.createdAt.toISOString(), createdBy: lastScan.creator.fullName, handedOver: lastScan.handedOverOn !== null,
      findings: lastScan.findingsCount, created: count('new'), reopened: count('reopened'), gone: count('fixed'),
    } : null,
  };
}
