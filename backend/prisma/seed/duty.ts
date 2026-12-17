// Дежурство SOC (1.15.0, ADR-0054). Стартовые значения создаются один раз (seed_markers): удалённое или
// архивированное администратором не восстанавливается.
//  - duty.v1_15_0.shifts — смены «Ночь» и «День» (справочник «Смены SOC»);
//  - duty.v1_15_0.absence_kinds — «Отпуск», «Командировка», «Больничный», «Другое»;
//  - duty.v1_15_0.template — системный шаблон ротации «Ночь → сутки отдыха → День → 2 суток отдыха»;
//  - duty.v1_15_0.settings — тексты формы и правила (вымышленная организация, реальные вводятся на проде).
import type { Prisma } from '../../src/generated/prisma/client.js';
import { DUTY_ABSENCE_CATALOG } from '../../src/lib/catalogs.js';
import { DEFAULT_DUTY_FORM, DEFAULT_DUTY_RULES, DUTY_FORM_KEY, DUTY_RULES_KEY } from '../../src/lib/duty-settings.js';
import { minutesToTimeColumn, parseHm } from '../../src/lib/duty-time.js';
import { once } from './registers.js';

type Tx = Prisma.TransactionClient;

export const DUTY_SHIFTS = [
  { code: 'night', letter: 'Н', name: 'Ночь', formName: 'Шаб', startsAt: '22:00', endsAt: '10:00', formCaption: '8сШаб\n4сРӯз', sortOrder: 0 },
  { code: 'day', letter: 'Д', name: 'День', formName: 'Рӯз', startsAt: '10:00', endsAt: '22:00', formCaption: '12сРӯз', sortOrder: 1 },
] as const;

export const DUTY_TEMPLATE_KEY = 'night_day_2off';

export async function seedDuty(tx: Tx): Promise<void> {
  await once(tx, 'duty.v1_15_0.shifts', async () => {
    let n = 0;
    for (const s of DUTY_SHIFTS) {
      if (await tx.dutyShiftType.findUnique({ where: { code: s.code } })) continue;
      await tx.dutyShiftType.create({
        data: { ...s, startsAt: minutesToTimeColumn(parseHm(s.startsAt)), endsAt: minutesToTimeColumn(parseHm(s.endsAt)) },
      });
      n++;
    }
    return `Дежурство SOC: смен создано ${n}`;
  });

  await once(tx, 'duty.v1_15_0.absence_kinds', async () => {
    const values = ['Отпуск', 'Командировка', 'Больничный', 'Другое'];
    let n = 0;
    for (const [i, value] of values.entries()) {
      const exists = await tx.catalogItem.findFirst({ where: { catalogCode: DUTY_ABSENCE_CATALOG, value } });
      if (exists) continue;
      await tx.catalogItem.create({ data: { catalogCode: DUTY_ABSENCE_CATALOG, value, sortOrder: i } });
      n++;
    }
    return `Дежурство SOC: видов отсутствия создано ${n}`;
  });

  await once(tx, 'duty.v1_15_0.template', async () => {
    if (await tx.dutyRotationTemplate.findUnique({ where: { systemKey: DUTY_TEMPLATE_KEY } })) return 'Дежурство SOC: шаблон уже есть';
    await tx.dutyRotationTemplate.create({
      data: { name: 'Ночь → сутки отдыха → День → 2 суток отдыха', steps: ['night', 'day', null, null], systemKey: DUTY_TEMPLATE_KEY },
    });
    return 'Дежурство SOC: шаблон ротации создан';
  });

  await once(tx, 'duty.v1_15_0.settings', async () => {
    await tx.appSetting.upsert({ where: { key: DUTY_FORM_KEY }, create: { key: DUTY_FORM_KEY, value: DEFAULT_DUTY_FORM }, update: {} });
    await tx.appSetting.upsert({ where: { key: DUTY_RULES_KEY }, create: { key: DUTY_RULES_KEY, value: DEFAULT_DUTY_RULES }, update: {} });
    return 'Дежурство SOC: настройки раздела записаны';
  });
}
