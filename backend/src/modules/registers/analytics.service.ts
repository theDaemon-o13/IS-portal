// Предпросмотр «Попадёт на дашборд»: виджеты по полям с ролью для аналитики (как в прототипе).
// Считается в БД по неудалённым и неархивным записям.
import type { Db } from '../../lib/db.js';
import { textDimensionRows } from '../../lib/text-dimension.js';
import { todayIso } from '../../lib/today.js';
import { loadRegister } from './definition.js';

export interface Widget {
  fieldId: string;
  label: string;
  role: string;
  kind: 'distribution' | 'metric' | 'timeline' | 'deadline';
  /** key — значение для фильтра записей (?f=поле:значение, 1.18.1); у сотрудника, «Остальных» и месяцев его нет. */
  rows: { label: string; count: number; key: string | null }[];
  empty: number;
  avg: number | null;
  max: number | null;
  filled: number;
}

/** «ГГГГ-ММ» последних n месяцев, текущий — последним. */
export function lastMonths(today: string, n: number): string[] {
  const y = Number(today.slice(0, 4));
  const m = Number(today.slice(5, 7)) - 1;
  return Array.from({ length: n }, (_, i) => new Date(Date.UTC(y, m - (n - 1 - i), 1)).toISOString().slice(0, 7));
}

export async function registerAnalytics(db: Db, registerId: string): Promise<Widget[]> {
  const reg = await loadRegister(db, registerId);
  const total = await db.registerRecord.count({ where: { registerId, deletedAt: null, archivedAt: null } });
  const out: Widget[] = [];
  for (const f of reg.fields.filter((x) => !x.archived && x.analyticsRole)) {
    const w: Widget = { fieldId: f.id, label: f.label, role: f.analyticsRole as string, kind: 'distribution', rows: [], empty: 0, avg: null, max: null, filled: 0 };
    if (f.analyticsRole === 'dimension') {
      let counts: { key: string | null; n: bigint }[];
      if (f.type === 'decision') {
        // Последнее решение по каждой записи; без решения — первый вариант («ожидает решения»).
        counts = await db.$queryRaw`
          SELECT d.option_id::text AS key, count(*) AS n FROM (
            SELECT DISTINCT ON (dd.record_id) dd.record_id, dd.option_id
            FROM register_decisions dd JOIN register_records r ON r.id = dd.record_id
            WHERE dd.field_id = ${f.id}::uuid AND r.deleted_at IS NULL AND r.archived_at IS NULL
            ORDER BY dd.record_id, dd.decided_at DESC
          ) d GROUP BY d.option_id`;
        const decided = counts.reduce((s, c) => s + Number(c.n), 0);
        const first = f.options.find((o) => !o.archived);
        if (first && total > decided) counts.push({ key: first.id, n: BigInt(total - decided) });
      } else {
        counts = await db.$queryRaw`
          SELECT "values" ->> ${f.id} AS key, count(*) AS n FROM register_records
          WHERE register_id = ${registerId}::uuid AND deleted_at IS NULL AND archived_at IS NULL
          GROUP BY 1`;
      }
      const byKey = new Map(counts.map((c) => [c.key, Number(c.n)]));
      w.empty = byKey.get(null) ?? 0;
      if (f.type === 'text') {
        // Текстовое измерение (1.8.0): по нормализованному значению, 12 частых и «Остальные» — как на дашборде.
        const filled = counts.filter((c): c is { key: string; n: bigint } => c.key !== null).map((c) => ({ value: c.key, count: Number(c.n) }));
        const t = textDimensionRows(filled);
        w.rows = t.rows.map((r) => ({ label: r.label, count: r.count, key: r.key }));
        if (t.others) w.rows.push({ label: `Остальные: ${t.othersValues}`, count: t.others, key: null });
        w.empty += filled.reduce((s, c) => s + c.count, 0) - t.rows.reduce((s, r) => s + r.count, 0) - t.others;
      } else if (f.type === 'user') {
        const users = await db.user.findMany({
          where: { id: { in: counts.map((c) => c.key).filter((k): k is string => !!k) } },
          select: { id: true, fullName: true },
        });
        w.rows = users.map((u) => ({ label: u.fullName, count: byKey.get(u.id) ?? 0, key: null })).sort((a, b) => b.count - a.count);
      } else {
        w.rows = f.options.filter((o) => !o.archived || byKey.has(o.id)).map((o) => ({ label: o.label, count: byKey.get(o.id) ?? 0, key: o.id }));
      }
    } else if (f.analyticsRole === 'metric') {
      w.kind = 'metric';
      const [r] = await db.$queryRaw<{ avg: number | null; max: number | null; n: bigint }[]>`
        SELECT avg(("values" ->> ${f.id})::numeric)::float8 AS avg, max(("values" ->> ${f.id})::numeric)::float8 AS max, count("values" -> ${f.id}) AS n
        FROM register_records
        WHERE register_id = ${registerId}::uuid AND deleted_at IS NULL AND archived_at IS NULL AND jsonb_typeof("values" -> ${f.id}) = 'number'`;
      w.avg = r?.avg ?? null;
      w.max = r?.max ?? null;
      w.filled = Number(r?.n ?? 0);
    } else {
      w.kind = f.analyticsRole === 'deadline' ? 'deadline' : 'timeline';
      // Вычисляемое поле в values не хранится — для него «заполнено» не считается.
      if (f.type !== 'calc') {
        const [r] = await db.$queryRaw<{ n: bigint }[]>`
          SELECT count(*) AS n FROM register_records
          WHERE register_id = ${registerId}::uuid AND deleted_at IS NULL AND archived_at IS NULL AND "values" ? ${f.id}`;
        w.filled = Number(r?.n ?? 0);
        // Динамика (1.18.1): записи по месяцам за последние 12, включая пустые месяцы.
        if (w.kind === 'timeline') {
          const months = lastMonths(todayIso(), 12);
          const counts = await db.$queryRaw<{ m: string; n: bigint }[]>`
            SELECT left("values" ->> ${f.id}, 7) AS m, count(*) AS n FROM register_records
            WHERE register_id = ${registerId}::uuid AND deleted_at IS NULL AND archived_at IS NULL AND left("values" ->> ${f.id}, 7) = ANY(${months})
            GROUP BY 1`;
          const byMonth = new Map(counts.map((c) => [c.m, Number(c.n)]));
          w.rows = months.map((m) => ({ label: m, count: byMonth.get(m) ?? 0, key: null }));
        }
      }
    }
    out.push(w);
  }
  return out;
}
