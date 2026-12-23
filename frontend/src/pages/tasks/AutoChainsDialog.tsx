import type { Me } from '../../api/client';
import type { AutoSource } from '../../api/tasks';
import { Overlay } from '../../components/Overlay';
import { CleanupSection } from './CleanupSection';
import { SystemDiscoverSection } from './SystemDiscoverSection';

/** Кто собирает цепочки автозадач и чистит их: «Задачи: постановка другим» или «Настройки», вместе с ib.work. */
export const canTidyAuto = (me: Me) => me.permissions.includes('ib.work') && (me.permissions.includes('tasks.assign') || me.permissions.includes('settings.manage'));

/** «Цепочки и очистка» (1.18.0): по группам — в «Уязвимостях», по реестрам — во вкладке «Задачи» реестра. */
export function AutoChainsDialog({ source, onClose }: { source: AutoSource; onClose: () => void }) {
  return (
    <Overlay>
      <div className="backdrop" role="presentation">
        <div className="modal panel discover-dialog" role="dialog" aria-modal="true" aria-labelledby="ac-title" data-testid="auto-chains"
          onKeyDown={(e) => { if (e.key === 'Escape') onClose(); }}>
          <h2 id="ac-title">{source === 'vuln_group' ? 'Автозадачи «Уязвимостей»: цепочки и очистка' : 'Автозадачи реестров: цепочки и очистка'}</h2>
          {source === 'register' && <p className="hint">Действует на все реестры, кроме «Уязвимостей».</p>}
          <SystemDiscoverSection source={source} />
          <CleanupSection source={source} />
          <div className="row end"><button className="btn" type="button" autoFocus onClick={onClose}>Закрыть</button></div>
        </div>
      </div>
    </Overlay>
  );
}
