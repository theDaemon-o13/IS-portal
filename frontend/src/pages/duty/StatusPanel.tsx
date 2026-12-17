// Статус графика и действия: черновик → на утверждении → утверждён → заменён (docs/specs/duty.md, п. 5).
import type { Schedule } from '../../api/duty';

export function StatusPanel({ s }: { s: Schedule; onApplied: (s: Schedule) => void; onOpen: (id: string) => void; onConflict: () => void }) {
  return (
    <section className="panel duty-status" aria-label="Статус графика">
      <div className="row">
        <span className={`chip duty-st ${s.status}`}>{s.statusLabel}</span>
        <span className="hint">Версия {s.versionNo}{s.imported ? ' · импортирован из файла' : ''}</span>
      </div>
    </section>
  );
}
