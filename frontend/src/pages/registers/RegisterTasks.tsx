import { useState } from 'react';
import type { Me } from '../../api/client';
import { AutoChainsDialog, canTidyAuto } from '../tasks/AutoChainsDialog';
import { TasksView } from '../tasks/TasksPage';

/** Вкладка «Задачи» реестра (1.18.0): автозадачи его правил — те же список, доска и карточка, что в «Задачах». */
export function RegisterTasks({ me, registerId }: { me: Me; registerId: string }) {
  const [tidy, setTidy] = useState(false);
  return (
    <>
      <TasksView key={registerId} place={{
        scope: 'registers', registerId, intro: 'Задачи, которые поставили правила этого реестра.',
        actions: canTidyAuto(me) ? <button className="btn" type="button" onClick={() => setTidy(true)}>Цепочки и очистка</button> : undefined,
      }} />
      {tidy && <AutoChainsDialog source="register" onClose={() => setTidy(false)} />}
    </>
  );
}
