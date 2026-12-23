// Системные реестры со своими разделами меню (1.18.0). Без компонентов: используют страницы, тесты и ссылки.
export type RegTab = 'records' | 'analytics' | 'history' | 'fields' | 'automation' | 'tasks';

export const SECTION_REGISTERS = {
  incidents: { path: '/incidents', title: 'Инциденты', intro: 'Инциденты ИБ: что произошло, как отреагировали и чем закончилось.' },
  risks: { path: '/risks', title: 'Реестр рисков', intro: 'Риски ИБ отдельно от рисков банка. Решение ОУР вносится только с документом-основанием.' },
} as const;
export type SectionKey = keyof typeof SECTION_REGISTERS;

export const isSectionKey = (k: string | null | undefined): k is SectionKey => k === 'incidents' || k === 'risks';

/** Новый адрес вместо «Конструктора»; null — реестр остаётся в нём. */
export function sectionPath(systemKey: string | null | undefined, tab: RegTab = 'records'): string | null {
  return isSectionKey(systemKey) ? `${SECTION_REGISTERS[systemKey].path}${tab === 'records' ? '' : `/${tab}`}` : null;
}
