import { describe, expect, it } from 'vitest';
import { seedPermissionGrants, seedSystemRoles } from '../../../prisma/seed/rbac.js';
import { inTx, roleId } from '../../test/db.js';

const permsOf = async (tx: Parameters<Parameters<typeof inTx>[0]>[0], code: string) =>
  (await tx.rolePermission.findMany({ where: { role: { code } }, select: { permissionCode: true } })).map((p) => p.permissionCode).sort();

describe('seed: права отчётов (1.18.0)', () => {
  it('обновление выдаёт ровно 4 строки один раз; снятое администратором не возвращается; «Супер-администратору» — ничего', () =>
    inTx(async (tx) => {
      const where = { permissionCode: { startsWith: 'reports.' } };
      const rows = async () => (await tx.rolePermission.findMany({ where, include: { role: true } })).map((x) => `${x.role.code}:${x.permissionCode}`).sort();
      await tx.rolePermission.deleteMany({ where });
      await tx.seedMarker.deleteMany({ where: { key: 'rbac.permissions.v1_18_0' } });
      await seedPermissionGrants(tx);
      const granted = ['ib_head:reports.manage', 'ib_head:reports.view', 'ib_staff:reports.view', 'soc:reports.soc'];
      expect(await rows()).toEqual(granted);
      await tx.rolePermission.deleteMany({ where: { permissionCode: 'reports.view', role: { code: 'ib_staff' } } });
      await seedPermissionGrants(tx);
      expect(await rows()).toEqual(granted.filter((x) => x !== 'ib_staff:reports.view'));
    }));
});

describe('seed: системные роли (релиз 1.4.0 — «SOC»)', () => {
  it('«SOC» — системная, права «Сотрудника ИБ», без пользователей', () =>
    inTx(async (tx) => {
      const soc = await tx.role.findUniqueOrThrow({ where: { code: 'soc' }, include: { users: true } });
      expect(soc.isSystem).toBe(true);
      expect(soc.name).toBe('SOC');
      expect(soc.users).toHaveLength(0);
      // 1.18.0: у SOC — reports.soc, у «Сотрудника ИБ» — reports.view; остальное одинаково.
      expect((await permsOf(tx, 'soc')).map((c) => (c === 'reports.soc' ? 'reports.view' : c)).sort()).toEqual(await permsOf(tx, 'ib_staff'));
    }));

  it('повторный запуск не трогает состав существующей роли; нет роли — создаёт заново', () =>
    inTx(async (tx) => {
      const soc = await roleId(tx, 'soc');
      await tx.rolePermission.delete({ where: { roleId_permissionCode: { roleId: soc, permissionCode: 'records.edit' } } });
      await seedSystemRoles(tx);
      expect(await permsOf(tx, 'soc')).toEqual(['evidence.review', 'ib.work', 'reports.soc']);

      await tx.rolePermission.deleteMany({ where: { roleId: soc } });
      await tx.role.delete({ where: { id: soc } });
      await seedSystemRoles(tx);
      expect(await permsOf(tx, 'soc')).toEqual(['evidence.review', 'ib.work', 'records.edit', 'reports.soc']);
    }));

  it('своя роль с тем же названием — остановка с понятным текстом, ничего не создаётся', () =>
    inTx(async (tx) => {
      const soc = await roleId(tx, 'soc');
      await tx.rolePermission.deleteMany({ where: { roleId: soc } });
      await tx.role.delete({ where: { id: soc } });
      await tx.role.create({ data: { name: 'soc', description: 'своя' } });
      await expect(seedSystemRoles(tx)).rejects.toThrow('уже есть роль «soc»: переименуйте её');
      expect(await tx.role.findUnique({ where: { code: 'soc' } })).toBeNull();
    }));
});
