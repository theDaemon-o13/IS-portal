// Адреса реестров и записей в интерфейсе (1.18.0): «Инциденты» и «Реестр рисков» — свои разделы, остальные реестры —
// «Конструктор» (реестр — в хеше, см. RegistersPage). Прежние адреса этих двух разделов frontend перенаправляет.
import { INCIDENT_REGISTER_KEY } from '../dashboard/incidents.js';
import { RISK_REGISTER_KEY } from '../risks/definition.js';

export interface RegisterRef { id: string; systemKey: string | null }
const PAGES: Record<string, string> = { [INCIDENT_REGISTER_KEY]: '/incidents', [RISK_REGISTER_KEY]: '/risks' };

export function registerPath(reg: RegisterRef, query = '', tab = 'records'): string {
  const qs = query ? `?${query}` : '';
  const page = reg.systemKey ? PAGES[reg.systemKey] : undefined;
  if (page) return `${page}${tab === 'records' ? '' : `/${tab}`}${qs}`;
  return `/registers${qs}#${reg.id}/${tab}`;
}
export const recordPath = (reg: RegisterRef, recordId: string) => registerPath(reg, `record=${recordId}`);
