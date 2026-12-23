// Матрица «Роли и права» (1.18.1): отметки до сохранения.
import type { Role } from '../../api/settings';

/** Роль → право → новое состояние; хранится только то, что отличается от сохранённого. */
export type PermDraft = Record<string, Record<string, boolean>>;
type RoleBrief = Pick<Role, 'id' | 'permissions'>;

const has = (r: RoleBrief, code: string) => (r.permissions as readonly string[]).includes(code);

export function withChange(d: PermDraft, role: RoleBrief, code: string, granted: boolean): PermDraft {
  const rest = Object.fromEntries(Object.entries(d[role.id] ?? {}).filter(([c]) => c !== code));
  return { ...d, [role.id]: has(role, code) === granted ? rest : { ...rest, [code]: granted } };
}

export const withoutRole = (d: PermDraft, roleId: string): PermDraft => Object.fromEntries(Object.entries(d).filter(([id]) => id !== roleId));

/** Что отправить: роль могли изменить с тех пор — совпавшее с сохранённым не считается. */
export const changesOf = (d: PermDraft, role: RoleBrief) =>
  Object.entries(d[role.id] ?? {}).filter(([code, granted]) => has(role, code) !== granted).map(([code, granted]) => ({ code, granted }));

/** «Изменено 1 право у роли «SOC»», «Изменено 5 прав…». */
export function changedText(n: number, role: string): string {
  const [d, h] = [n % 10, n % 100];
  const word = d === 1 && h !== 11 ? 'право' : d >= 2 && d <= 4 && (h < 12 || h > 14) ? 'права' : 'прав';
  return `Изменено ${n} ${word} у роли «${role}»`;
}

export const forbiddenHint = (code: string) => (code === 'assessment.manage'
  ? 'Самооценка — личный раздел: право есть только у системной роли «Самооценка»'
  : 'Права этапов согласования не выдаются супер-администратору: он не согласует за других');
