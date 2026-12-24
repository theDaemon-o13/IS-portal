// Папки реестров раздела «Другие» (ADR-0060; право registers.manage). Папка — только порядок: доступ не ограничивает.
// Вложенность — до MAX_FOLDER_DEPTH уровней. Удаление мягкое: содержимое переходит на уровень выше.
import type { Prisma } from '../../generated/prisma/client.js';
import { withTx, type Db } from '../../lib/db.js';
import { badRequest, conflict, notFound, versionConflict } from '../../lib/errors.js';
import { auditSettings, ensureVersioned, trimmed, type Actor } from '../settings/common.js';

export const MAX_FOLDER_DEPTH = 5;

export interface Folder { id: string; name: string; parentId: string | null; version: number }
const SELECT = { id: true, name: true, parentId: true, version: true } as const;

/** Правки дерева — по одной: иначе два встречных перемещения дают цикл, а удаление теряет только что положенный реестр. */
export async function lockFolders(tx: Db): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('ibportal.register_folders'))`;
}

export async function listFolders(db: Db): Promise<Folder[]> {
  return db.registerFolder.findMany({ where: { deletedAt: null }, select: SELECT, orderBy: [{ name: 'asc' }, { id: 'asc' }] });
}

export async function assertFolder(db: Db, id: string): Promise<Folder> {
  const f = await db.registerFolder.findFirst({ where: { id, deletedAt: null }, select: SELECT });
  if (!f) throw notFound('Папка');
  return f;
}

/** Папки от корня до указанной включительно. */
function chainOf(all: readonly Folder[], id: string | null): Folder[] {
  const chain: Folder[] = [];
  for (let cur = id; cur;) {
    const f = all.find((x) => x.id === cur);
    if (!f || chain.includes(f)) break;
    chain.unshift(f);
    cur = f.parentId;
  }
  return chain;
}

export async function folderPath(db: Db, id: string): Promise<string> {
  return chainOf(await listFolders(db), id).map((f) => f.name).join(' / ');
}

/** Высота поддерева: папка без вложенных — 1. */
function heightOf(all: readonly Folder[], id: string): number {
  return 1 + Math.max(0, ...all.filter((f) => f.parentId === id).map((f) => heightOf(all, f.id)));
}

async function assertNameFree(db: Db, name: string, parentId: string | null, exceptIds: string[] = []) {
  const clash = await db.registerFolder.findFirst({
    where: { deletedAt: null, parentId, name: { equals: name, mode: 'insensitive' }, id: { notIn: exceptIds } },
  });
  if (clash) throw conflict('DUPLICATE', `Папка «${clash.name}» здесь уже есть`);
}

function assertDepth(depth: number) {
  if (depth > MAX_FOLDER_DEPTH) throw conflict('FOLDER_DEPTH', `Папки вкладываются не глубже ${MAX_FOLDER_DEPTH} уровней`);
}

export async function createFolder(db: Db, actor: Actor, input: { name: string; parentId?: string | null }): Promise<Folder> {
  const name = trimmed(input.name);
  if (!name) throw badRequest('EMPTY_NAME', 'Укажите название папки');
  const parentId = input.parentId ?? null;
  return withTx(db, async (tx) => {
    await lockFolders(tx);
    if (parentId) await assertFolder(tx, parentId);
    const chain = chainOf(await listFolders(tx), parentId);
    assertDepth(chain.length + 1);
    await assertNameFree(tx, name, parentId);
    const f = await tx.registerFolder.create({ data: { name, parentId, createdBy: actor.id }, select: SELECT });
    await auditSettings(tx, actor, {
      action: 'register.folder.created', entity: 'register_folder', entityId: f.id,
      summary: `Реестры: создана папка «${[...chain.map((x) => x.name), name].join(' / ')}»`, after: { name, parentId },
    });
    return f;
  });
}

export async function updateFolder(db: Db, actor: Actor, id: string, input: { version: number; name?: string; parentId?: string | null }): Promise<Folder> {
  return withTx(db, async (tx) => {
    await lockFolders(tx);
    const f = await assertFolder(tx, id);
    const name = input.name === undefined ? f.name : trimmed(input.name);
    if (!name) throw badRequest('EMPTY_NAME', 'Укажите название папки');
    const parentId = input.parentId === undefined ? f.parentId : input.parentId;
    const changes: string[] = [];
    if (name !== f.name) changes.push(`переименована в «${name}»`);
    if (parentId !== f.parentId) {
      if (parentId) await assertFolder(tx, parentId);
      const all = await listFolders(tx);
      const chain = chainOf(all, parentId);
      if (chain.some((x) => x.id === id)) throw conflict('FOLDER_CYCLE', 'Папку нельзя переместить в неё саму или в её вложенную папку');
      assertDepth(chain.length + heightOf(all, id));
      changes.push(parentId ? `перемещена в «${chain.map((x) => x.name).join(' / ')}»` : 'перемещена на верхний уровень');
    }
    if (!changes.length) {
      if (input.version !== f.version) throw versionConflict();
      return f;
    }
    await assertNameFree(tx, name, parentId, [id]);
    const data: Prisma.RegisterFolderUncheckedUpdateManyInput = { name, parentId, version: { increment: 1 } };
    const res = await tx.registerFolder.updateMany({ where: { id, version: input.version, deletedAt: null }, data });
    await ensureVersioned(res.count, () => tx.registerFolder.findUnique({ where: { id } }), 'Папка');
    await auditSettings(tx, actor, {
      action: 'register.folder.updated', entity: 'register_folder', entityId: id,
      summary: `Папка реестров «${f.name}»: ${changes.join(', ')}`,
      before: { name: f.name, parentId: f.parentId }, after: { name, parentId },
    });
    return assertFolder(tx, id);
  });
}

/** Реестры (и архивные, и те, что в корзине) и вложенные папки — на уровень выше; сами реестры не удаляются. */
export async function deleteFolder(db: Db, actor: Actor, id: string, version: number): Promise<{ registers: number; folders: number }> {
  return withTx(db, async (tx) => {
    await lockFolders(tx);
    const f = await assertFolder(tx, id);
    if (f.version !== version) throw versionConflict();
    const children = (await listFolders(tx)).filter((x) => x.parentId === id);
    for (const c of children) {
      const clash = await tx.registerFolder.findFirst({
        where: { deletedAt: null, parentId: f.parentId, name: { equals: c.name, mode: 'insensitive' }, id: { not: id } },
      });
      if (clash) throw conflict('DUPLICATE', `Уровнем выше уже есть папка «${clash.name}». Переименуйте вложенную папку, затем удалите «${f.name}»`);
    }
    // Сначала сама папка: вложенная может называться так же, как она.
    await tx.registerFolder.update({ where: { id }, data: { deletedAt: new Date(), version: { increment: 1 } } });
    const folders = (await tx.registerFolder.updateMany({ where: { parentId: id, deletedAt: null }, data: { parentId: f.parentId, version: { increment: 1 } } })).count;
    const moved = await tx.register.findMany({ where: { folderId: id }, select: { id: true, deletedAt: true } });
    await tx.register.updateMany({ where: { folderId: id }, data: { folderId: f.parentId, version: { increment: 1 } } });
    const registers = moved.filter((r) => !r.deletedAt).length;
    await auditSettings(tx, actor, {
      action: 'register.folder.deleted', entity: 'register_folder', entityId: id,
      summary: `Реестры: удалена папка «${f.name}» — на уровень выше перешли: реестров ${registers}, папок ${folders}`,
      before: { name: f.name, parentId: f.parentId }, after: { registerIds: moved.map((r) => r.id), folderIds: children.map((c) => c.id) },
    });
    return { registers, folders };
  });
}
