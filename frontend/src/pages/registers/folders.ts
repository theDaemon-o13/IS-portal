// Дерево папок раздела «Другие» (ADR-0061): без компонентов — для страницы, окон и тестов.
import type { RegisterFolder, RegisterListItem } from '../../api/registers';
import { isSectionKey } from './sections';

/** Как MAX_FOLDER_DEPTH на backend: решает он, здесь — чтобы не предлагать заведомо невозможное. */
export const MAX_FOLDER_DEPTH = 5;

/** Реестры раздела: без «Инцидентов» и «Реестра рисков», у них свои пункты меню. */
export const otherRegisters = (items: readonly RegisterListItem[], archived: boolean) =>
  items.filter((r) => !isSectionKey(r.systemKey) && (archived || !r.archived));

const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name, 'ru', { numeric: true });
export const childFolders = (all: readonly RegisterFolder[], parentId: string | null) => all.filter((f) => f.parentId === parentId).sort(byName);
/** Реестры папки; null — прямо в разделе (системные — отдельно). */
export const registersIn = (regs: readonly RegisterListItem[], folderId: string | null) => regs.filter((r) => !r.system && r.folderId === folderId).sort(byName);
export const systemRegisters = (regs: readonly RegisterListItem[]) => regs.filter((r) => r.system).sort(byName);

/** Папки от корня до указанной включительно. */
export function folderChain(all: readonly RegisterFolder[], id: string | null): RegisterFolder[] {
  const chain: RegisterFolder[] = [];
  for (let cur = id; cur;) {
    const f = all.find((x) => x.id === cur);
    if (!f || chain.includes(f)) break;
    chain.unshift(f);
    cur = f.parentId;
  }
  return chain;
}
export const folderPath = (all: readonly RegisterFolder[], id: string | null) => folderChain(all, id).map((f) => f.name).join(' / ');

export const folderHref = (id: string) => `/registers?folder=${id}`;

/** Папка и всё вложенное, сверху вниз, как в дереве. */
export function subtree(all: readonly RegisterFolder[], id: string): RegisterFolder[] {
  const self = all.filter((f) => f.id === id);
  return [...self, ...childFolders(all, id).flatMap((f) => subtree(all, f.id))];
}
const inTreeOrder = (all: readonly RegisterFolder[]) => childFolders(all, null).flatMap((f) => subtree(all, f.id));

/** Папки для списка выбора — с полным путём, в порядке дерева. */
export const folderOptions = (all: readonly RegisterFolder[]) => inTreeOrder(all).map((f) => ({ id: f.id, label: folderPath(all, f.id) }));

/** Куда можно положить папку: не в себя и не во вложенную, не глубже предела. id = null — новая папка. */
export function parentOptions(all: readonly RegisterFolder[], id: string | null) {
  const own = id ? subtree(all, id) : [];
  const height = id ? Math.max(...own.map((f) => folderChain(all, f.id).length)) - folderChain(all, id).length + 1 : 1;
  return folderOptions(all).filter((o) => !own.some((f) => f.id === o.id) && folderChain(all, o.id).length + height <= MAX_FOLDER_DEPTH);
}

export interface FolderSection { folder: RegisterFolder | null; title: string; registers: RegisterListItem[] }

/** Карточки страницы: раздел целиком — папки по порядку, затем «Без папки»; папка — её реестры, затем вложенные. */
export function sectionsOf(all: readonly RegisterFolder[], regs: readonly RegisterListItem[], id: string | null): FolderSection[] {
  const of = (f: RegisterFolder): FolderSection => ({ folder: f, title: folderPath(all, f.id), registers: registersIn(regs, f.id) });
  if (id) return subtree(all, id).map(of);
  const loose = registersIn(regs, null);
  const folders = inTreeOrder(all).map(of);
  return loose.length ? [...folders, { folder: null, title: 'Без папки', registers: loose }] : folders;
}

/** Поиск по названию реестра — плоским списком. */
export function findRegisters(regs: readonly RegisterListItem[], q: string): RegisterListItem[] {
  const s = q.trim().toLocaleLowerCase('ru');
  return regs.filter((r) => r.name.toLocaleLowerCase('ru').includes(s)).sort(byName);
}
