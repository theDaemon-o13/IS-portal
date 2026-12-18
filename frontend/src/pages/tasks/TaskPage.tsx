// Отдельная страница задачи (1.16.0, задание п. 6.5): своя ссылка, то же содержимое, что у боковой панели.
import { Link, useNavigate, useOutletContext, useParams } from 'react-router-dom';
import type { Me } from '../../api/client';
import { TaskDrawer } from './TaskDrawer';

export function TaskPage() {
  const me = useOutletContext<Me>();
  const { id = '' } = useParams();
  const navigate = useNavigate();
  return (
    <>
      <div className="head">
        <div>
          <nav className="crumbs" aria-label="Путь"><Link to="/tasks">Задачи</Link></nav>
        </div>
        <div className="row">
          <Link className="btn" to={`/tasks?task=${encodeURIComponent(id)}`}>Открыть в списке</Link>
        </div>
      </div>
      <div className="task-page">
        <TaskDrawer key={id} id={id} page canDelete={me.permissions.includes('tasks.delete')} onClose={() => navigate('/tasks')}
          onOpenTask={(next) => navigate(`/tasks/item/${next}`)} />
      </div>
    </>
  );
}
