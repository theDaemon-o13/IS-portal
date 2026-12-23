import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { chainsApi, tkeys } from '../../api/tasks';
import { plural } from './logic';

/**
 * «Задачи: N активных» на странице группы «Уязвимостей» и реестра (1.14.0): панель системной цепочки. Группа — в «Задачах и
 * сроках», реестр — на своей вкладке «Задачи» (1.18.0).
 * Цепочки нет или её задачи не видны пользователю — ссылки нет.
 */
export function SourceTasksLink({ type, id, className = 'btn', page }: { type: 'register' | 'vuln_group'; id: string; className?: string; page?: string }) {
  const q = useQuery({ queryKey: tkeys.chainBySource(type, id), queryFn: () => chainsApi.bySource(type, id), retry: false });
  const c = q.data?.chain;
  if (!c) return null;
  return (
    <Link className={className} to={type === 'vuln_group' ? `/vulns/tasks?chain=${c.id}` : page ? `${page}/tasks?chain=${c.id}` : `/registers?chain=${c.id}#${id}/tasks`} data-testid="source-tasks" title={`Цепочка «${c.title}»: все задачи автоматизаций`}>
      Задачи: {c.active} {plural(c.active, 'активная', 'активные', 'активных')}
    </Link>
  );
}
