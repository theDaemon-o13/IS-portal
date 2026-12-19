// Доска задач (1.16.0, решение владельца 18.12.2026, п. 10): за сколько дней показывать «Выполнено» на доске —
// в app_settings, «Параметры портала». Без импортов модулей: файл читает и portal-params.ts, и routes.ts.
import { z } from 'zod';
import type { Db } from '../../lib/db.js';

export const TASK_BOARD_KEY = 'tasks.board';

export const TaskBoardSchema = z.strictObject({
  doneDays: z.number({ error: 'doneDays: нужно целое число дней' }).int('doneDays: целое число дней').min(0, 'doneDays: не меньше 0').max(3650, 'doneDays: не больше 3650'),
});
export type TaskBoardSettings = z.infer<typeof TaskBoardSchema>;

export const DEFAULT_TASK_BOARD: TaskBoardSettings = { doneDays: 30 };

/** Сохранённое значение или значение по умолчанию; испорченная строка — по умолчанию (её правят в «Параметрах портала»). */
export async function getTaskBoardSettings(db: Db): Promise<TaskBoardSettings> {
  const row = await db.appSetting.findUnique({ where: { key: TASK_BOARD_KEY } });
  const parsed = TaskBoardSchema.safeParse(row?.value);
  return parsed.success ? parsed.data : { ...DEFAULT_TASK_BOARD };
}
