// Разделы сайдбара как в прототипе. Скрытие по правам — только удобство:
// доступ всегда проверяет backend.

export type IconName = 'today' | 'dash' | 'monitor' | 'builder' | 'bug' | 'assets' | 'tasks' | 'docs' | 'evidence' | 'mail' | 'duty' | 'journal' | 'assess' | 'settings' | 'incident' | 'risk' | 'report';

/** Группа меню (1.16.0, «Дизайн v2», задание, раздел 2); foot — внизу меню. */
export type NavGroup = 'work' | 'registers' | 'control' | 'overview' | 'foot';
export const NAV_GROUPS: { id: NavGroup; title: string }[] = [
  { id: 'work', title: 'Работа' },
  { id: 'registers', title: 'Реестры' },
  { id: 'control', title: 'Контроль' },
  { id: 'overview', title: 'Обзор' },
  { id: 'foot', title: '' },
];

export interface NavItem {
  path: string;
  title: string;
  icon: IconName;
  group: NavGroup;
  /** Короткая подпись в меню, если полное название длинное (полное — в подсказке). */
  short?: string;
  /** Право (или любое из прав), без которого пункт скрыт. undefined — виден всем вошедшим. */
  perm?: NavPerm | readonly NavPerm[];
  /** Право, обязательное вместе с perm (1.18.0). */
  also?: NavPerm;
  /** Доступен учётной записи настенного монитора (monitor.kiosk). */
  kiosk?: boolean;
  /** Доступен служебной учётной записи «Администратор портала» (1.8.0, ADR-0036). */
  service?: boolean;
}

type NavPerm = 'ib.work' | 'audit.view' | 'assessment.manage' | 'settings.manage' | 'users.manage' | 'reports.view' | 'reports.soc' | 'reports.manage' | 'tasks.report';

/** Право настенного монитора: видит только /monitor (ADR-0012). */
export const KIOSK_PERMISSION = 'monitor.kiosk';
export const isKiosk = (permissions: readonly string[]) => permissions.includes(KIOSK_PERMISSION);

// Порядок — как в меню; первый доступный раздел — стартовая страница (homePath).
export const NAV: NavItem[] = [
  // «Мой день» (1.16.0, задание, раздел 5): стартовая страница всех с ib.work; дашборд — в «Обзоре».
  { path: '/today', title: 'Мой день', icon: 'today', perm: 'ib.work', group: 'work' },
  { path: '/tasks', title: 'Задачи', icon: 'tasks', perm: 'ib.work', group: 'work' },
  { path: '/vulns', title: 'Уязвимости', icon: 'bug', perm: 'ib.work', group: 'registers' },
  { path: '/assets', title: 'Активы', icon: 'assets', perm: 'ib.work', group: 'registers' },
  // Свои разделы (1.18.0): те же записи системных реестров. Остальные реестры — в «Других», по папкам (ADR-0060).
  { path: '/incidents', title: 'Инциденты', icon: 'incident', perm: 'ib.work', group: 'registers' },
  { path: '/risks', title: 'Реестр рисков', icon: 'risk', perm: 'ib.work', group: 'registers' },
  { path: '/registers', title: 'Другие реестры', short: 'Другие', icon: 'builder', perm: 'ib.work', group: 'registers' },
  { path: '/documents', title: 'Документы', icon: 'docs', group: 'control' },
  { path: '/evidence', title: 'Доказательства', icon: 'evidence', perm: 'ib.work', group: 'control' },
  // «Отчёты» (1.18.0): хранимые — по кодам reports.*, «По задачам» — tasks.report.
  { path: '/reports', title: 'Отчёты', icon: 'report', perm: ['reports.view', 'reports.soc', 'reports.manage', 'tasks.report'], also: 'ib.work', group: 'control' },
  // Самооценка (этап Д, ADR-0026): личный раздел, только по праву «Самооценка», ib.work не нужен.
  { path: '/assessment', title: 'Самооценка', icon: 'assess', perm: 'assessment.manage', group: 'control' },
  // Учебные письма и расписание рассылок (1.9.0). Служебной учётной записи — нет (без service).
  { path: '/awareness', title: 'Осведомлённость', icon: 'mail', perm: 'ib.work', group: 'control' },
  // Дежурство SOC (1.15.0, ADR-0054): график дежурств. Служебной учётной записи — нет (без service).
  { path: '/duty', title: 'Дежурство SOC', icon: 'duty', perm: 'ib.work', group: 'control' },
  { path: '/dashboard', title: 'Дашборд', icon: 'dash', perm: 'ib.work', group: 'overview' },
  { path: '/monitor', title: 'Мониторинг', icon: 'monitor', perm: 'ib.work', kiosk: true, group: 'overview' },
  // Журнал действий (релиз 1.2.0, ADR-0021): только по праву «Журнал действий», ib.work не нужен.
  { path: '/audit', title: 'Журнал', icon: 'journal', perm: 'audit.view', group: 'foot' },
  // Настройки: сотрудники ИБ и те, кто ведёт настройки или пользователей (служебный администратор, ADR-0036).
  { path: '/settings', title: 'Настройки', icon: 'settings', perm: ['ib.work', 'settings.manage', 'users.manage'], service: true, group: 'foot' },
];

/** service — служебная учётная запись (/auth/me): видит только пункты с service (backend закрывает остальное). */
export function canSee(item: NavItem, permissions: readonly string[], service = false): boolean {
  if (isKiosk(permissions)) return item.kiosk === true;
  if (service) return item.service === true;
  if (item.also && !permissions.includes(item.also)) return false;
  if (item.perm === undefined) return true;
  const any = typeof item.perm === 'string' ? [item.perm] : item.perm;
  return any.some((p) => permissions.includes(p));
}

export function visibleNav(permissions: readonly string[], service = false): NavItem[] {
  return NAV.filter((item) => canSee(item, permissions, service));
}

/**
 * Путь, на который вернуть после входа (from — путь страницы, с которой отправили на вход; его задаёт ссылка).
 * Только внутренний путь портала: «//host» и «/\\host» браузер и роутер могут понять как другой сайт.
 */
export function safeReturnPath(from: unknown): string | null {
  if (typeof from !== 'string' || !from.startsWith('/') || from === '/login') return null;
  if (from.startsWith('//') || from.includes('\\') || [...from].some((c) => c < ' ')) return null;
  return from;
}

/** Куда вести после входа: первый доступный раздел. */
export function homePath(permissions: readonly string[], service = false): string {
  return visibleNav(permissions, service)[0]?.path ?? (service ? '/settings' : '/documents');
}
