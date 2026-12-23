// «Осведомлённость → План и результаты» (1.18.1): год по месяцам — плановые рассылки расписания, отправленные и срочные
// письма, тесты INDIGO; средний результат по подразделениям с порогом «Хорошо» из «Параметров портала». Только чтение.
import type { Db } from '../../lib/db.js';
import { addDaysIso } from '../../lib/today.js';
import { isoDate } from '../../lib/working-days.js';
import { AWARENESS_RESULTS_KEY } from '../awareness/definition.js';
import { AWARENESS_GRADES_KEY, type GradeSettings } from '../awareness/grades.js';
import { loadFullWorkCalendar } from '../calendar/service.js';
import { deptAverages } from '../dashboard/awareness-widgets.js';
import { loadRegister, type RegisterDef } from '../registers/definition.js';
import { baseSql, registerLink } from '../registers/filter.js';
import { readPortalParam } from '../settings/portal-params.js';
import { nominalDates, plannedDate, type Cadence } from './cadence.js';

export const PLAN_KINDS = ['planned', 'urgent', 'test'] as const;
/** done — отправлено или тест проведён; late — плановая дата прошла, письмо не отправлено; planned — впереди. */
export const PLAN_STATES = ['done', 'late', 'planned'] as const;

export interface PlanItem {
  date: string;
  kind: (typeof PLAN_KINDS)[number];
  state: (typeof PLAN_STATES)[number];
  title: string;
  letterId: string | null;
  /** Тест: попыток и средний результат, %. */
  attempts: number | null;
  average: number | null;
}

/** Номинальная дата переносится только назад, не дальше длинных праздников. */
const MAX_SHIFT_DAYS = 31;
const round1 = (n: number) => Math.round(n * 10) / 10;

async function resultsRegister(db: Db): Promise<RegisterDef | null> {
  const row = await db.register.findUnique({ where: { systemKey: AWARENESS_RESULTS_KEY }, select: { id: true, archivedAt: true } });
  return row && !row.archivedAt ? loadRegister(db, row.id) : null;
}

async function testItems(db: Db, reg: RegisterDef, from: string, to: string): Promise<PlanItem[]> {
  const f = (k: string) => reg.fields.find((x) => x.systemKey === k && !x.archived)?.id;
  const [test, date, percent] = [f('test'), f('date'), f('percent')];
  if (!test || !date || !percent) return [];
  const rows = await db.$queryRaw<{ t: string | null; d: string; n: bigint; a: number | null }[]>`
    SELECT r."values" ->> ${test} AS t, r."values" ->> ${date} AS d, count(*) AS n,
      avg(CASE WHEN jsonb_typeof(r."values" -> ${percent}) = 'number' THEN (r."values" ->> ${percent})::numeric END)::float8 AS a
    FROM register_records r WHERE ${baseSql(reg.id)} AND r."values" ->> ${date} BETWEEN ${from} AND ${to} GROUP BY 1, 2`;
  return rows.map((r) => ({
    date: r.d, kind: 'test', state: 'done', title: r.t ?? 'Тест без названия', letterId: null, attempts: Number(r.n), average: r.a === null ? null : round1(r.a),
  }));
}

export async function yearPlan(db: Db, year: number, today: string) {
  const from = `${year}-01-01`;
  const to = `${year}-12-31`;
  const range = { gte: new Date(`${from}T00:00:00Z`), lte: new Date(`${to}T00:00:00Z`) };
  const [rules, runs, sent, cal, reg, grades] = await Promise.all([
    db.awarenessScheduleRule.findMany({ where: { archivedAt: null, active: true }, select: { id: true, title: true, cadence: true, startsOn: true } }),
    db.awarenessScheduleRun.findMany({
      where: { plannedDate: range },
      select: {
        ruleId: true, nominalDate: true, plannedDate: true, rule: { select: { title: true } },
        task: { select: { completedAt: true, awarenessLetters: { where: { deletedAt: null }, select: { id: true, status: true } } } },
        letter: { select: { id: true, status: true, deletedAt: true } },
      },
    }),
    db.awarenessLetterEvent.findMany({
      where: { action: 'sent', sentOn: range, letter: { deletedAt: null } },
      select: { sentOn: true, letter: { select: { id: true, title: true, kind: true } } },
    }),
    loadFullWorkCalendar(db),
    resultsRegister(db),
    readPortalParam<GradeSettings>(db, AWARENESS_GRADES_KEY),
  ]);

  const items: PlanItem[] = [];
  // Отправленное показывается по дате отправки; его запуск расписания второй отметки не даёт.
  for (const e of sent) {
    if (!e.sentOn) continue;
    items.push({ date: isoDate(e.sentOn), kind: e.letter.kind === 'urgent' ? 'urgent' : 'planned', state: 'done', title: e.letter.title, letterId: e.letter.id, attempts: null, average: null });
  }
  const known = new Set(runs.map((r) => `${r.ruleId} ${isoDate(r.nominalDate)}`));
  for (const r of runs) {
    const letters = [...(r.letter && !r.letter.deletedAt ? [r.letter] : []), ...r.task.awarenessLetters];
    if (letters.some((l) => l.status === 'sent')) continue;
    const date = isoDate(r.plannedDate);
    items.push({
      date, kind: 'planned', state: r.task.completedAt ? 'done' : date < today ? 'late' : 'planned',
      title: r.rule.title, letterId: letters[0]?.id ?? null, attempts: null, average: null,
    });
  }
  // Запуски, которых ещё нет, — по периодичности действующих правил и только вперёд: прошлое расписание не догоняет.
  const ahead = from > today ? from : today;
  for (const rule of ahead > to ? [] : rules) {
    const seen = new Set<string>();
    for (const nominal of nominalDates(rule.cadence as Cadence, isoDate(rule.startsOn), ahead, addDaysIso(to, MAX_SHIFT_DAYS))) {
      const date = plannedDate(nominal, cal);
      if (date < ahead || date > to || seen.has(date) || known.has(`${rule.id} ${nominal}`)) continue;
      seen.add(date);
      items.push({ date, kind: 'planned', state: 'planned', title: rule.title, letterId: null, attempts: null, average: null });
    }
  }
  if (reg) items.push(...await testItems(db, reg, from, to));
  items.sort((a, b) => a.date.localeCompare(b.date) || a.title.localeCompare(b.title, 'ru'));

  const dept = reg ? await deptAverages(db, reg) : null;
  return {
    year, today, items,
    results: dept && {
      threshold: grades.good, average: dept.average, attempts: dept.total, link: registerLink(reg as RegisterDef),
      departments: dept.rows.map((r) => ({ label: r.label, average: r.count, below: r.count < grades.good, link: r.link })),
    },
  };
}
