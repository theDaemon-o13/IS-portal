import { describe, expect, it } from 'vitest';
import { buildApp } from '../../app.js';
import { argon2Hasher } from '../../lib/passwords.js';
import { expectCode, inTx, lastAudit, makeUser } from '../../test/db.js';
import { TEST_PORTAL_URL, TEST_SECRET } from '../../test/helpers.js';
import { makeRegister } from '../../test/registers-fixture.js';
import { prismaAuditWriter } from '../audit/audit.js';
import { prismaAuthRepository } from '../auth/repository.prisma.js';
import * as folders from './folders.service.js';
import * as structure from './structure.service.js';

const N = `П${Date.now().toString(36)}`;

describe('папки реестров (ADR-0061)', () => {
  it('реестр создаётся в папке и без неё, перемещается; журнал пишет путь', () =>
    inTx(async (tx) => {
      const x = await makeRegister(tx);
      expect(x.reg.folderId).toBeNull();
      const waf = await folders.createFolder(tx, x.actor, { name: `  ${N}   WAF ` });
      expect(waf).toMatchObject({ name: `${N} WAF`, parentId: null, version: 1 });
      const rules = await folders.createFolder(tx, x.actor, { name: 'Правила', parentId: waf.id });
      const inside = await structure.createRegister(tx, x.actor, { name: `${N} исключения`, folderId: rules.id });
      expect(inside.folderId).toBe(rules.id);
      const moved = await structure.updateRegister(tx, x.actor, x.reg.id, { version: x.reg.version, folderId: rules.id });
      expect(moved.folderId).toBe(rules.id);
      expect((await lastAudit(tx)).diff).toMatchObject({ summary: expect.stringContaining(`«${N} WAF / Правила»`) as string });
      expect((await structure.listRegisters(tx, { includeArchived: false })).find((r) => r.id === x.reg.id)?.folderId).toBe(rules.id);
      const out = await structure.updateRegister(tx, x.actor, x.reg.id, { version: moved.version, folderId: null });
      expect(out.folderId).toBeNull();
      // Правка без folderId папку не трогает.
      const renamed = await structure.updateRegister(tx, x.actor, inside.id, { version: inside.version, name: `${N} правила` });
      expect(renamed.folderId).toBe(rules.id);
    }));

  it('системный реестр в папку не кладётся; удалённая и неизвестная папка — 404', () =>
    inTx(async (tx) => {
      const x = await makeRegister(tx);
      const f = await folders.createFolder(tx, x.actor, { name: N });
      const sys = (await structure.listRegisters(tx, { includeArchived: false })).find((r) => r.systemKey === 'asset_hosts');
      await expectCode(structure.updateRegister(tx, x.actor, sys?.id as string, { version: sys?.version as number, folderId: f.id }), 'SYSTEM_REGISTER');
      await folders.deleteFolder(tx, x.actor, f.id, f.version);
      await expectCode(structure.createRegister(tx, x.actor, { name: `${N} р`, folderId: f.id }), 'NOT_FOUND');
      await expectCode(structure.updateRegister(tx, x.actor, x.reg.id, { version: x.reg.version, folderId: f.id }), 'NOT_FOUND');
    }));

  it('название уникально среди соседей без учёта регистра, в разных папках — можно', () =>
    inTx(async (tx) => {
      const x = await makeRegister(tx);
      const a = await folders.createFolder(tx, x.actor, { name: `${N} А` });
      const b = await folders.createFolder(tx, x.actor, { name: `${N} Б` });
      await expectCode(folders.createFolder(tx, x.actor, { name: `${N} а` }), 'DUPLICATE');
      await folders.createFolder(tx, x.actor, { name: 'Архив', parentId: a.id });
      const inB = await folders.createFolder(tx, x.actor, { name: 'архив', parentId: b.id });
      await expectCode(folders.updateFolder(tx, x.actor, inB.id, { version: inB.version, parentId: a.id }), 'DUPLICATE');
      await expectCode(folders.updateFolder(tx, x.actor, b.id, { version: b.version, name: `${N} а` }), 'DUPLICATE');
      await expectCode(folders.updateFolder(tx, x.actor, b.id, { version: b.version + 1, name: 'Другая' }), 'VERSION_CONFLICT');
    }));

  it('цикл и глубина больше пяти отклоняются — и при создании, и при переносе ветки', () =>
    inTx(async (tx) => {
      const x = await makeRegister(tx);
      const chain: folders.Folder[] = [];
      for (let i = 0; i < folders.MAX_FOLDER_DEPTH; i++) chain.push(await folders.createFolder(tx, x.actor, { name: `${N} ${i}`, parentId: chain.at(-1)?.id }));
      const [top, second] = chain as [folders.Folder, folders.Folder];
      await expectCode(folders.createFolder(tx, x.actor, { name: 'шестая', parentId: chain.at(-1)?.id }), 'FOLDER_DEPTH');
      await expectCode(folders.updateFolder(tx, x.actor, top.id, { version: 1, parentId: top.id }), 'FOLDER_CYCLE');
      await expectCode(folders.updateFolder(tx, x.actor, top.id, { version: 1, parentId: chain.at(-1)?.id }), 'FOLDER_CYCLE');
      const other = await folders.createFolder(tx, x.actor, { name: `${N} другая` });
      await expectCode(folders.updateFolder(tx, x.actor, top.id, { version: 1, parentId: other.id }), 'FOLDER_DEPTH');
      expect((await folders.updateFolder(tx, x.actor, second.id, { version: 1, parentId: other.id })).parentId).toBe(other.id);
    }));

  it('удаление папки поднимает содержимое на уровень выше, в том числе архивные реестры и реестры в корзине', () =>
    inTx(async (tx) => {
      const x = await makeRegister(tx);
      const top = await folders.createFolder(tx, x.actor, { name: N });
      const mid = await folders.createFolder(tx, x.actor, { name: 'Середина', parentId: top.id });
      // Вложенная называется так же, как удаляемая: после удаления занимает её место.
      const low = await folders.createFolder(tx, x.actor, { name: 'середина', parentId: mid.id });
      const live = await structure.createRegister(tx, x.actor, { name: `${N} живой`, folderId: mid.id });
      const arch = await structure.createRegister(tx, x.actor, { name: `${N} архивный`, folderId: mid.id });
      await structure.setRegisterArchived(tx, x.actor, arch.id, arch.version, true);
      const gone = await structure.createRegister(tx, x.actor, { name: `${N} удалённый`, folderId: mid.id });
      await structure.deleteRegister(tx, x.actor, gone.id, { reason: 'проверка', confirmName: gone.name });
      expect(await folders.deleteFolder(tx, x.actor, mid.id, mid.version)).toEqual({ registers: 2, folders: 1 });
      const rows = await tx.register.findMany({ where: { id: { in: [live.id, arch.id, gone.id] } }, select: { folderId: true } });
      expect(rows.map((r) => r.folderId)).toEqual([top.id, top.id, top.id]);
      const list = await folders.listFolders(tx);
      expect(list.find((f) => f.id === low.id)?.parentId).toBe(top.id);
      expect(list.some((f) => f.id === mid.id)).toBe(false);
      await expectCode(folders.deleteFolder(tx, x.actor, mid.id, mid.version + 1), 'NOT_FOUND');
      // Совпадение названий уровнем выше — отказ, ничего не меняется.
      const twin = await folders.createFolder(tx, x.actor, { name: `${N} Двойник` });
      await folders.createFolder(tx, x.actor, { name: `${N} двойник`, parentId: top.id });
      await expectCode(folders.deleteFolder(tx, x.actor, top.id, top.version), 'DUPLICATE');
      expect((await folders.listFolders(tx)).some((f) => f.id === top.id && f.id !== twin.id)).toBe(true);
    }));

  it('права: смотреть — ib.work; создавать, менять, удалять — registers.manage', () =>
    inTx(async (tx) => {
      const app = await buildApp({
        db: tx, repo: prismaAuthRepository(tx), audit: prismaAuditWriter(tx), hasher: argon2Hasher, sessionSecret: TEST_SECRET, portalUrl: TEST_PORTAL_URL,
      });
      const password = 'Folders-Test-2026!';
      const hash = await argon2Hasher.hash(password);
      const login = async (role: string) => {
        const u = await makeUser(tx, [role], { passwordHash: hash });
        const res = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { login: u.login, password } });
        expect(res.statusCode).toBe(200);
        return { cookie: `ib_session=${res.cookies.find((c) => c.name === 'ib_session')?.value}`, origin: TEST_PORTAL_URL };
      };
      const [staff, admin, reader] = [await login('ib_staff'), await login('super_admin'), await login('doc_reader')];
      const url = '/api/v1/register-folders';
      const created = await app.inject({ method: 'POST', url, headers: admin, payload: { name: `${N} HTTP` } });
      expect(created.statusCode).toBe(201);
      const f = created.json() as folders.Folder;
      expect((await app.inject({ url, headers: reader })).statusCode).toBe(403);
      expect(((await app.inject({ url, headers: staff })).json() as { items: folders.Folder[] }).items).toContainEqual(f);
      expect((await app.inject({ method: 'POST', url, headers: staff, payload: { name: 'Х' } })).statusCode).toBe(403);
      expect((await app.inject({ method: 'PATCH', url: `${url}/${f.id}`, headers: staff, payload: { version: 1, name: 'Х' } })).statusCode).toBe(403);
      expect((await app.inject({ method: 'POST', url: `${url}/${f.id}/delete`, headers: staff, payload: { version: 1 } })).statusCode).toBe(403);
      expect((await app.inject({ method: 'POST', url, headers: admin, payload: { name: '   ' } })).statusCode).toBe(400);
      expect((await app.inject({ method: 'POST', url: `${url}/${f.id}/delete`, headers: admin, payload: { version: 1 } })).json()).toEqual({ registers: 0, folders: 0 });
      await app.close();
    }));
});
