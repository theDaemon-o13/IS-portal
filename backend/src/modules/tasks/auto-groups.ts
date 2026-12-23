// «Уязвимости → Задачи и сроки» (1.18.0): автозадачи группами и подгруппами «узел × правило». Главное число —
// активные записи: одна запись может ждать и исполнения, и эскалации, но это одна уязвимость. Условие «активна» — то
// же, что у списка (scope=vulns): число задач подгруппы равно списку с фильтрами nodeId и automationId.
import type { Db } from '../../lib/db.js';
import { todayIso } from '../../lib/today.js';
import { describeRules } from '../automations/service.js';
import { VULN_REGISTER_KEY } from '../vulns/definition.js';

interface Counts { records: number; tasks: number; unassigned: number; overdue: number; nearestDue: string | null }
interface Raw {
  group_id: string | null; group_name: string | null; node_id: string | null; node_label: string | null; automation_id: string | null; escalation: boolean | null;
  records: bigint; tasks: bigint; unassigned: bigint; overdue: bigint; nearest: Date | null;
}
const counts = (r: Raw): Counts => ({
  records: Number(r.records), tasks: Number(r.tasks), unassigned: Number(r.unassigned), overdue: Number(r.overdue), nearestDue: r.nearest ? r.nearest.toISOString().slice(0, 10) : null,
});

export async function vulnTaskGroups(db: Db) {
  const rows = await db.$queryRaw<(Raw & { level: number })[]>`
    SELECT GROUPING(n.id, a.id)::int AS level, g.id::text AS group_id, g.name AS group_name, n.id::text AS node_id,
           max(CASE WHEN n.id IS NULL THEN NULL ELSE coalesce(ci.value, 'Из прежнего реестра') END) AS node_label, a.id::text AS automation_id,
           bool_and(a.action ->> 'eventType' = 'escalate') AS escalation,
           count(DISTINCT t.record_id) AS records, count(*) AS tasks, count(*) FILTER (WHERE t.assignee_id IS NULL) AS unassigned,
           count(*) FILTER (WHERE t.due_date < ${todayIso()}::date) AS overdue, min(t.due_date) AS nearest
      FROM tasks t
      JOIN register_automations a ON a.id = t.automation_id
      JOIN registers reg ON reg.id = a.register_id AND reg.system_key = ${VULN_REGISTER_KEY}
      LEFT JOIN vuln_records vr ON vr.record_id = t.record_id
      LEFT JOIN vuln_nodes n ON n.id = vr.node_id
      LEFT JOIN vuln_groups g ON g.id = n.group_id
      LEFT JOIN catalog_items ci ON ci.id = n.system_type_id
     WHERE t.deleted_at IS NULL AND t.archived_at IS NULL AND t.completed_at IS NULL AND t.source = 'automation'
     GROUP BY GROUPING SETS ((g.id, g.name), (g.id, g.name, n.id, a.id))`;
  const names = await describeRules(db, [...new Set(rows.flatMap((r) => (r.automation_id ? [r.automation_id] : [])))]);
  // «Уязвимости: просрочено» → «просрочено»: раздел и так об уязвимостях.
  const rule = (id: string) => (names.get(id) ?? 'Правило').replace(/^[^:]+:\s*/, '');
  const groups = rows.filter((r) => r.level !== 0).map((g) => ({
    /** null — задачи без узла: сводные по реестру. */
    groupId: g.group_id, name: g.group_name ?? 'Без узла', ...counts(g),
    items: rows.filter((r) => r.level === 0 && r.group_id === g.group_id && r.automation_id).map((r) => ({
      nodeId: r.node_id, node: r.node_label ?? 'Без узла', automationId: r.automation_id as string, rule: rule(r.automation_id as string), escalation: r.escalation === true, ...counts(r),
    })).sort((a, b) => a.node.localeCompare(b.node, 'ru') || Number(b.escalation) - Number(a.escalation) || a.rule.localeCompare(b.rule, 'ru')),
  })).sort((a, b) => b.records - a.records || a.name.localeCompare(b.name, 'ru'));
  return { groups, records: groups.reduce((s, g) => s + g.records, 0), tasks: groups.reduce((s, g) => s + g.tasks, 0) };
}
