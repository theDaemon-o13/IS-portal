import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { TaskViews } from '../../api/tasks';
import { useHotkey } from '../../components/hotkeys';
import { useMediaQuery } from '../../components/DetailPanel';
import { activeCount, DUE_OPTIONS, EMPTY, isDefault, MODULES, plaques, quickViews, toggle, type Mode, type SavedView, type TaskFilters } from './filters';

export interface Option { id: string; label: string; count?: number; muted?: boolean }

/** Кнопка-фильтр с выпадающей панелью: закрывается щелчком мимо и Esc, фокус возвращается на кнопку. */
export function FilterPop({ label, active, children, testid, wide = false }: { label: ReactNode; active: boolean; children: (close: () => void) => ReactNode; testid?: string; wide?: boolean }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return undefined;
    const onDown = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      setOpen(false);
      box.current?.querySelector('button')?.focus();
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey, true);
    };
  }, [open]);
  return (
    <div className="fpop" ref={box}>
      <button type="button" className={`btn sm fbtn${active ? ' on' : ''}`} aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen((o) => !o)} data-testid={testid}>
        {label}
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true"><path d="M6 9l6 6 6-6" /></svg>
      </button>
      {open && <div className={`pop fpop-p${wide ? ' wide' : ''}`} role="dialog" aria-label={typeof label === 'string' ? label : undefined}>{children(() => setOpen(false))}</div>}
    </div>
  );
}

/** Множественный выбор с числами: нулевые — внизу и серым; поиск по названию от 8 значений. */
function MultiList({ options, selected, onToggle, empty }: { options: Option[]; selected: readonly string[]; onToggle: (id: string) => void; empty: string }) {
  const [q, setQ] = useState('');
  const shown = options
    .filter((o) => !q.trim() || o.label.toLocaleLowerCase('ru').includes(q.trim().toLocaleLowerCase('ru')))
    .sort((a, b) => Number(!!a.muted) - Number(!!b.muted));
  return (
    <>
      {options.length >= 8 && <input className="inp sm fpop-q" type="search" placeholder="Найти" aria-label="Найти в списке" value={q} onChange={(e) => setQ(e.target.value)} autoFocus />}
      <div className="fpop-list" role="group">
        {shown.map((o) => (
          <label key={o.id} className={`fpop-o${o.muted ? ' muted' : ''}`}>
            <input type="checkbox" checked={selected.includes(o.id)} onChange={() => onToggle(o.id)} />
            <span className="fpop-l">{o.label}</span>
            {o.count !== undefined && <span className="mono fpop-n">{o.count.toLocaleString('ru-RU')}</span>}
          </label>
        ))}
        {shown.length === 0 && <div className="hint">{empty}</div>}
      </div>
    </>
  );
}

export interface FilterBarProps {
  f: TaskFilters;
  set: (f: TaskFilters) => void;
  mode: Mode;
  views?: TaskViews;
  /** Числа чипов «Из разделов» (1.18.0). */
  modules?: { module: string; count: number }[];
  /** Есть категория «Оперплан» — виден её вид. */
  operPlan?: boolean;
  /** Страница раздела (1.18.0): сохранённых видов нет, они — у «Задач». */
  embedded?: boolean;
  search: string;
  onSearch: (v: string) => void;
  sources: Option[];
  people: Option[];
  chains: Option[];
  automations: Option[];
  priorities: Option[];
  names: Parameters<typeof plaques>[1];
  saved: SavedView[];
  onSaveView: () => void;
  onApplyView: (v: SavedView) => void;
  onDeleteView: (v: SavedView) => void;
  archivedTotal?: number;
  extra?: ReactNode;
}

/**
 * Панель фильтров «Задач» (1.16.0, п. 6.2): быстрые виды с числами с сервера, поиск (/), кнопки «Источник»,
 * «Исполнитель», «Срок», «Цепочка», «+ Фильтр», строка снимаемых плашек, «Сбросить», «Сохранить как вид», «Виды».
 * На 375 px фильтры — в нижней панели «Фильтры (N)», быстрые виды остаются сверху.
 */
export function FilterBar(p: FilterBarProps) {
  const { f, set } = p;
  const searchRef = useRef<HTMLInputElement>(null);
  useHotkey('/', () => searchRef.current?.focus());
  const narrow = useMediaQuery('(max-width: 640px)');
  const [sheet, setSheet] = useState(false);
  const n = activeCount(f);
  const fmt = (x?: number) => (x === undefined ? '' : x.toLocaleString('ru-RU'));
  const pl = plaques(f, p.names);

  const buttons = (
    <>
      <FilterPop label={f.sources.length ? `Источник · ${f.sources.length}` : 'Источник'} active={f.sources.length > 0} testid="f-source">
        {() => <MultiList options={p.sources} selected={f.sources} onToggle={(id) => set({ ...f, sources: toggle(f.sources, id) })} empty="Источников нет" />}
      </FilterPop>
      <FilterPop label={f.assignees.length ? `Исполнитель · ${f.assignees.length}` : 'Исполнитель'} active={f.assignees.length > 0} testid="f-assignee">
        {() => <MultiList options={[{ id: 'none', label: 'Без исполнителя' }, ...p.people]} selected={f.assignees} onToggle={(id) => set({ ...f, assignees: toggle(f.assignees, id) })} empty="Никого не нашлось" />}
      </FilterPop>
      <FilterPop label={f.due ? `Срок: ${DUE_OPTIONS.find((o) => o.key === f.due)?.label}` : 'Срок'} active={!!f.due} testid="f-due">
        {(close) => (
          <div className="fpop-list" role="radiogroup" aria-label="Срок">
            {[{ key: '', label: 'Любой' }, ...DUE_OPTIONS].map((o) => (
              <label key={o.key} className="fpop-o">
                <input type="radio" name="due" checked={f.due === o.key} onChange={() => { set({ ...f, due: o.key as TaskFilters['due'] }); close(); }} />
                <span className="fpop-l">{o.label}</span>
              </label>
            ))}
          </div>
        )}
      </FilterPop>
      <FilterPop label={f.chainId ? 'Цепочка · 1' : 'Цепочка'} active={!!f.chainId} testid="f-chain" wide>
        {(close) => (
          <div className="fpop-list">
            <button type="button" className="opt" onClick={() => { set({ ...f, chainId: '' }); close(); }}>Все цепочки</button>
            {p.chains.map((c) => (
              <button key={c.id} type="button" className={`opt${f.chainId === c.id ? ' act' : ''}`} aria-pressed={f.chainId === c.id} onClick={() => { set({ ...f, chainId: c.id }); close(); }}>
                <span className="fpop-l">{c.label}</span>
              </button>
            ))}
          </div>
        )}
      </FilterPop>
      <FilterPop label="+ Фильтр" active={!!f.automationId || !!f.priorityId} testid="f-more" wide>
        {(close) => (
          <div className="fpop-list">
            <div className="fpop-h">Приоритет</div>
            {p.priorities.map((o) => (
              <button key={o.id} type="button" className={`opt${f.priorityId === o.id ? ' act' : ''}`} aria-pressed={f.priorityId === o.id}
                onClick={() => { set({ ...f, priorityId: f.priorityId === o.id ? '' : o.id }); close(); }}>{o.label}</button>
            ))}
            {p.automations.length > 0 && <div className="fpop-h">Правило автоматизации</div>}
            {p.automations.map((o) => (
              <button key={o.id} type="button" className={`opt${f.automationId === o.id ? ' act' : ''}`} aria-pressed={f.automationId === o.id}
                onClick={() => { set({ ...f, automationId: f.automationId === o.id ? '' : o.id }); close(); }}>
                <span className="fpop-l">{o.label}</span><span className="mono fpop-n">{fmt(o.count)}</span>
              </button>
            ))}
          </div>
        )}
      </FilterPop>
      <button type="button" className={`btn sm fbtn arch-btn${f.archived ? ' on' : ''}`} aria-pressed={f.archived} onClick={() => set({ ...f, archived: !f.archived, status: '' })}>
        Архив{p.archivedTotal !== undefined ? <span className="mono"> {fmt(p.archivedTotal)}</span> : null}
      </button>
    </>
  );

  return (
    <div className="fbar" aria-label="Фильтры задач">
      <div className="fbar-r1">
        <div className="filters qviews" role="group" aria-label="Быстрые виды">
          {quickViews(f.scope, !!p.operPlan).map((v) => (
            <button key={v.key || 'all'} type="button" aria-pressed={f.view === v.key} data-view={v.key || 'all'} onClick={() => set({ ...f, view: v.key })}>
              {v.label} <span className="count">{fmt(p.views ? p.views[(v.key || 'all') as keyof TaskViews] : undefined)}</span>
            </button>
          ))}
        </div>
        <div className="fbar-search">
          <input ref={searchRef} className="inp" type="search" placeholder="Номер, задача или цепочка" aria-label="Поиск задач" value={p.search} onChange={(e) => p.onSearch(e.target.value)} />
          <kbd className="kbd" aria-hidden="true">/</kbd>
        </div>
      </div>
      {f.scope === 'modules' && (
        <div className="filters qmods" role="group" aria-label="Откуда задача">
          {[{ key: '' as const, label: 'Все разделы' }, ...MODULES].map((m) => (
            <button key={m.key || 'all'} type="button" aria-pressed={f.module === m.key} data-module={m.key || 'all'} onClick={() => set({ ...f, module: m.key })}>
              {m.label} <span className="count">{fmt(m.key ? p.modules?.find((x) => x.module === m.key)?.count : p.modules?.reduce((s, x) => s + x.count, 0))}</span>
            </button>
          ))}
        </div>
      )}
      <div className="fbar-r2">
        {narrow ? (
          <button type="button" className={`btn sm fbtn${n ? ' on' : ''}`} aria-expanded={sheet} onClick={() => setSheet(true)}>Фильтры{n ? ` (${n})` : ''}</button>
        ) : buttons}
        {!p.embedded && <FilterPop label={`Виды${p.saved.length ? ` · ${p.saved.length}` : ''}`} active={false} testid="f-views" wide>
          {(close) => (
            <div className="fpop-list">
              {p.saved.length === 0 && <div className="hint">Сохраните набор фильтров кнопкой «Сохранить как вид»</div>}
              {p.saved.map((v) => (
                <div key={v.id} className="fpop-view">
                  <button type="button" className="opt" onClick={() => { p.onApplyView(v); close(); }}>
                    <span className="fpop-l">{v.name}</span><span className="hint">{v.mode === 'board' ? 'доска' : 'список'}</span>
                  </button>
                  <button type="button" className="btn ghost sm" aria-label={`Удалить вид «${v.name}»`} onClick={() => p.onDeleteView(v)}>×</button>
                </div>
              ))}
            </div>
          )}
        </FilterPop>}
        {p.extra}
      </div>
      {(pl.length > 0 || !isDefault(f)) && (
        <div className="fbar-chips" aria-label="Выбранные фильтры">
          {pl.map((x) => (
            <span key={x.key} className="plaque">
              {x.label}
              <button type="button" aria-label={`Снять: ${x.label}`} onClick={() => set(x.without)}>×</button>
            </span>
          ))}
          <button type="button" className="btn sm link" onClick={() => { p.onSearch(''); set({ ...EMPTY, scope: f.scope, sort: f.sort, dir: f.dir }); }}>Сбросить</button>
          {!p.embedded && <button type="button" className="btn sm link" onClick={p.onSaveView}>Сохранить как вид</button>}
        </div>
      )}
      {narrow && sheet && (
        <div className="backdrop sheet-bd" role="presentation" onMouseDown={(e) => { if (e.target === e.currentTarget) setSheet(false); }}>
          <div className="sheet" role="dialog" aria-modal="true" aria-label="Фильтры">
            <div className="sheet-h"><h2>Фильтры</h2><button type="button" className="btn ghost sm" onClick={() => setSheet(false)}>Готово</button></div>
            <div className="sheet-b">{buttons}</div>
          </div>
        </div>
      )}
    </div>
  );
}
