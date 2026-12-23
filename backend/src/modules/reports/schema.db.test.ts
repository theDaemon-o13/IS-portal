// Отчёты (1.18.0): что запрещает сама база, без backend. Каждая проверка — под ролью приложения, данные вымышленные.
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { inTx, makeFileRow, makeUser, type Tx } from '../../test/db.js';

const d = (iso: string) => new Date(`${iso}T00:00:00Z`);

/** Ошибка БД внутри транзакции теста: откат к точке сохранения, чтобы тест мог продолжить. */
async function refused(tx: Tx, fn: () => Promise<unknown>, text: RegExp) {
  await tx.$executeRawUnsafe('SAVEPOINT chk');
  let message = 'ошибки нет';
  try { await fn(); } catch (e) { message = e instanceof Error ? e.message : String(e); }
  await tx.$executeRawUnsafe('ROLLBACK TO SAVEPOINT chk');
  expect(message).toMatch(text);
}

async function report(tx: Tx, userId: string, extra: object = {}) {
  const id = randomUUID();
  return tx.report.create({ data: { id, seriesId: id, type: 'audit', title: 'Вымышленный отчёт', periodStart: d('2099-01-01'), periodEnd: d('2099-03-31'), createdBy: userId, ...extra } });
}
const finalize = (tx: Tx, id: string, userId: string) => tx.report.update({ where: { id }, data: { status: 'final', finalizedAt: new Date(), finalizedBy: userId } });

describe('отчёты: ограничения базы', () => {
  it('готовый отчёт не меняется прямым запросом; можно только заменить и убрать в архив; удалить строку нельзя', () => inTx(async (tx) => {
    const u = await makeUser(tx, ['ib_staff']);
    const r = await report(tx, u.id);
    await tx.report.update({ where: { id: r.id }, data: { title: 'Черновик правится' } });
    await refused(tx, () => tx.report.update({ where: { id: r.id }, data: { type: 'quarterly' } }), /are fixed/);
    await refused(tx, () => tx.report.update({ where: { id: r.id }, data: { status: 'superseded', finalizedAt: new Date(), finalizedBy: u.id } }), /cannot be superseded/);
    await finalize(tx, r.id, u.id);
    await refused(tx, () => tx.$executeRaw`UPDATE reports SET title = 'x' WHERE id = ${r.id}::uuid`, /content is frozen/);
    await refused(tx, () => tx.$executeRaw`UPDATE reports SET deleted_at = now() WHERE id = ${r.id}::uuid`, /content is frozen/);
    await refused(tx, () => tx.$executeRaw`UPDATE reports SET status = 'draft' WHERE id = ${r.id}::uuid`, /content is frozen/);
    await refused(tx, () => tx.$executeRaw`DELETE FROM reports WHERE id = ${r.id}::uuid`, /cannot be deleted/);
    await tx.report.update({ where: { id: r.id }, data: { archivedAt: new Date() } });
    await tx.report.update({ where: { id: r.id }, data: { status: 'superseded' } });
    await refused(tx, () => tx.$executeRaw`UPDATE reports SET status = 'final' WHERE id = ${r.id}::uuid`, /content is frozen/);
  }));

  it('серия: один черновик и одна готовая версия; номер версии не повторяется', () => inTx(async (tx) => {
    const u = await makeUser(tx, ['ib_staff']);
    const r = await report(tx, u.id);
    await finalize(tx, r.id, u.id);
    const next = (versionNo: number) => tx.report.create({ data: { seriesId: r.id, previousId: r.id, versionNo, type: 'audit', title: 'Исправление', periodStart: d('2099-01-01'), periodEnd: d('2099-03-31'), createdBy: u.id } });
    const v2 = await next(2);
    await refused(tx, () => next(3), /Unique constraint|23505/);
    await refused(tx, () => finalize(tx, v2.id, u.id), /Unique constraint|23505/);
    await tx.report.update({ where: { id: r.id }, data: { status: 'superseded' } });
    await finalize(tx, v2.id, u.id);
    await refused(tx, () => next(2), /Unique constraint|23505/);
  }));

  it('смена SOC: смена обязательна и только у этого типа, один отчёт на дату и смену', () => inTx(async (tx) => {
    const u = await makeUser(tx, ['ib_staff']);
    const shift = await tx.dutyShiftType.findFirstOrThrow();
    const soc = { type: 'soc_shift', periodStart: d('2099-01-05'), periodEnd: d('2099-01-05'), shiftTypeId: shift.id, shiftName: shift.name };
    await report(tx, u.id, soc);
    await refused(tx, () => report(tx, u.id, soc), /Unique constraint|23505/);
    await refused(tx, () => report(tx, u.id, { ...soc, shiftTypeId: null, shiftName: null }), /reports_shift_check/);
    await refused(tx, () => report(tx, u.id, { shiftTypeId: shift.id, shiftName: shift.name }), /reports_shift_check/);
    await refused(tx, () => report(tx, u.id, { ...soc, periodStart: d('2099-01-06'), periodEnd: d('2099-01-07') }), /reports_shift_day_check/);
  }));

  it('файлы: только у черновика, снятие один раз, удалённый файл не приложить; очистка файлов вложение видит', () => inTx(async (tx) => {
    const u = await makeUser(tx, ['ib_staff']);
    const r = await report(tx, u.id);
    const refs = async (id: string) => Number((await tx.$queryRaw<{ n: bigint }[]>`SELECT file_active_refs(${id}::uuid) AS n`)[0]?.n);
    const [f1, f2, f3] = [await makeFileRow(tx, u.id), await makeFileRow(tx, u.id), await makeFileRow(tx, u.id)];
    const add = (fileId: string) => tx.reportFile.create({ data: { reportId: r.id, fileId, createdBy: u.id } });
    const l1 = await add(f1.id);
    const l2 = await add(f2.id);
    expect([await refs(f1.id), await refs(f3.id)]).toEqual([1, 0]);
    await tx.reportFile.update({ where: { id: l2.id }, data: { removedAt: new Date(), removedBy: u.id } });
    expect(await refs(f2.id)).toBe(0);
    await refused(tx, () => tx.reportFile.update({ where: { id: l2.id }, data: { removedAt: null, removedBy: null } }), /single removal/);
    await refused(tx, () => tx.$executeRaw`DELETE FROM report_files WHERE id = ${l1.id}::uuid`, /cannot be deleted/);
    await tx.file.update({ where: { id: f3.id }, data: { deletedAt: new Date() } });
    await refused(tx, () => add(f3.id), /./);
    expect(await tx.reportFile.count({ where: { fileId: f3.id } })).toBe(0);
    await finalize(tx, r.id, u.id);
    await refused(tx, () => tx.reportFile.update({ where: { id: l1.id }, data: { removedAt: new Date(), removedBy: u.id } }), /not a draft/);
  }));

  it('доступ: одно действующее назначение, отзыв один раз, строка остаётся', () => inTx(async (tx) => {
    const u = await makeUser(tx, ['ib_staff']);
    const r = await report(tx, u.id);
    const grant = () => tx.reportViewer.create({ data: { seriesId: r.id, userId: u.id, grantedBy: u.id } });
    const v = await grant();
    await refused(tx, grant, /Unique constraint|23505/);
    await tx.reportViewer.update({ where: { id: v.id }, data: { revokedAt: new Date(), revokedBy: u.id } });
    await refused(tx, () => tx.reportViewer.update({ where: { id: v.id }, data: { revokedAt: null, revokedBy: null } }), /single revoke/);
    await refused(tx, () => tx.$executeRaw`DELETE FROM report_viewers WHERE id = ${v.id}::uuid`, /cannot be deleted/);
    await grant();
    expect(await tx.reportViewer.count({ where: { seriesId: r.id } })).toBe(2);
  }));

  it('каждая таблица со ссылкой на files учтена в file_active_refs (кроме file_texts — извлечённый текст)', () => inTx(async (tx) => {
    const tables = await tx.$queryRaw<{ t: string }[]>`SELECT DISTINCT conrelid::regclass::text AS t FROM pg_constraint WHERE contype = 'f' AND confrelid = 'files'::regclass`;
    const body = (await tx.$queryRaw<{ b: string }[]>`SELECT prosrc AS b FROM pg_proc WHERE proname = 'file_active_refs'`)[0]?.b ?? '';
    const missing = tables.map((x) => x.t).filter((t) => t !== 'file_texts' && !body.includes(`"${t}"`));
    expect(tables.length).toBeGreaterThan(10);
    expect(missing).toEqual([]);
  }));
});
