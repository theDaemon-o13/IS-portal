// «План и результаты» (1.18.1): год по месяцам и средние INDIGO с порогом. Даты — 2041 год, данные вымышленные.
import { describe, expect, it } from 'vitest';
import { actorFor, inTx, makeUser, must, type Tx } from '../../test/db.js';
import type { Values } from '../../lib/register-values.js';
import { AWARENESS_RESULTS_KEY } from '../awareness/definition.js';
import { loadRegister } from '../registers/definition.js';
import * as records from '../registers/records.service.js';
import { yearPlan } from './plan.service.js';
import * as letters from './letters.service.js';
import * as rules from './rules.service.js';
import { runAwarenessSchedule } from './schedule.service.js';

async function result(tx: Tx, fio: string, date: string, percent: number, dept: string) {
  const reg = await loadRegister(tx, must(await tx.register.findUnique({ where: { systemKey: AWARENESS_RESULTS_KEY } })).id);
  const F = (k: string) => must(reg.fields.find((f) => f.systemKey === k), k).id;
  const number = await records.nextNumbers(tx, reg.id, 1);
  const values: Values = { [F('attemptKey')]: `т | ${fio} | ${date}`, [F('fullName')]: fio, [F('test')]: 'Фишинг', [F('date')]: date, [F('percent')]: percent, [F('dept')]: dept };
  await tx.registerRecord.create({ data: { registerId: reg.id, number, values } });
}

describe('план года', () => {
  it('запуск, будущие даты правила, отправленное и срочное письма, просрочка; тесты по датам; порог — из параметров', () =>
    inTx(async (tx) => {
      const author = await actorFor(tx, (await makeUser(tx, ['ib_staff'])).id);
      const role = await tx.role.create({ data: { name: 'Рассылки (план)', permissions: { create: [{ permissionCode: 'ib.work' }] } } });
      const base = { startsOn: '2041-01-01', roleId: role.id, cadence: { kind: 'quarterly', month: 2, day: 14 } as const };
      const rule = await rules.createRule(tx, author, { title: 'Квартальная', ...base }, new Date('2041-02-05T06:00:00Z'));
      await rules.createRule(tx, author, { title: 'Отключённая', ...base, active: false }, new Date('2041-02-05T06:00:00Z'));
      await runAwarenessSchedule(tx, { now: new Date('2041-02-05T06:00:00Z') });
      const mine = async (today: string) => (await yearPlan(tx, 2041, today)).items.map((i) => [i.date, i.kind, i.state, i.title]);

      // 14.02.2041 — четверг, 14.05 — вторник, 14.08 — среда, 14.11 — четверг: переносов нет.
      const later = [['2041-05-14', 'planned', 'planned', 'Квартальная'], ['2041-08-14', 'planned', 'planned', 'Квартальная'], ['2041-11-14', 'planned', 'planned', 'Квартальная']];
      expect(await mine('2041-02-05')).toEqual([['2041-02-14', 'planned', 'planned', 'Квартальная'], ...later]);
      expect((await mine('2041-02-20'))[0]).toEqual(['2041-02-14', 'planned', 'late', 'Квартальная']);

      // Письмо запуска отправлено 13.02 — одна отметка по дате отправки, без второй от расписания; срочное — своё.
      const run = must((await tx.awarenessScheduleRun.findMany({ where: { ruleId: rule.id } }))[0]);
      const text = { subjectRu: 'Тема', subjectTj: 'Мавзӯъ', htmlRu: '<p>Текст</p>', htmlTj: '<p>Матн</p>' };
      const send = async (title: string, on: string, taskId: string | null) => {
        const id = (await letters.createLetter(tx, author, { title, kind: 'urgent', reason: 'Повод', ...text })).letter;
        await letters.sendLetter(tx, author, id.id, { version: id.version, sentOn: on, audience: 'Все', comment: 'Без согласования: срочно' }, { now: () => new Date(`${on}T06:00:00Z`) });
        if (taskId) await tx.awarenessScheduleRun.updateMany({ where: { taskId }, data: { letterId: id.id } });
      };
      await send('Осторожно: фишинг', '2041-02-13', run.taskId);
      await send('Срочно: звонки', '2041-03-03', null);
      await result(tx, 'Иванов И.', '2041-04-02', 60, 'Отдел А');
      await result(tx, 'Петров П.', '2041-04-02', 85, 'Отдел Б');
      expect(await mine('2041-04-10')).toEqual([
        ['2041-02-13', 'urgent', 'done', 'Осторожно: фишинг'], ['2041-03-03', 'urgent', 'done', 'Срочно: звонки'], ['2041-04-02', 'test', 'done', 'Фишинг'], ...later,
      ]);

      const plan = await yearPlan(tx, 2041, '2041-04-10');
      expect(plan.items.find((i) => i.kind === 'test')).toMatchObject({ attempts: 2, average: 72.5 });
      expect(plan.results).toMatchObject({ threshold: 70, attempts: 2, average: 72.5 });
      expect(plan.results?.departments.map((d) => [d.label, d.average, d.below])).toEqual([['Отдел А', 60, true], ['Отдел Б', 85, false]]);
      // Прошлый год: будущих дат правила нет.
      expect((await yearPlan(tx, 2040, '2041-04-10')).items).toEqual([]);
    }));
});
