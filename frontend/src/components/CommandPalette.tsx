// Поиск и команды по Ctrl K (1.16.0, задание, раздел 3): разделы, действия, задачи, документы и записи реестров.
// Стрелки — выбор, Enter — открыть, Esc — закрыть; фокус возвращается туда, откуда открыли. Что видно — решает backend.
import { useQuery } from '@tanstack/react-query';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import type { Me } from '../api/client';
import { docsApi } from '../api/documents';
import { searchApi } from '../api/search';
import { tasksApi } from '../api/tasks';
import { visibleNav } from '../nav';
import { applyThemeMode, saveThemeMode, THEME_MODES } from '../theme/theme';
import { Icon } from './Icons';
import { Overlay } from './Overlay';

interface Cmd {
  id: string;
  group: string;
  title: string;
  hint?: string;
  run: () => void;
}

const norm = (s: string) => s.toLowerCase().replace(/ё/g, 'е').trim();

function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = window.setTimeout(() => setV(value), ms);
    return () => window.clearTimeout(t);
  }, [value, ms]);
  return v;
}

/** Действия «Создать» — и в палитре, и в меню верхней панели. */
export function createActions(me: Me): { id: string; title: string; to: string }[] {
  if (!me.permissions.includes('ib.work') || me.service) return [];
  return [
    { id: 'task', title: 'Задача', to: '/tasks?create=task' },
    { id: 'mail', title: 'Задача из письма', to: '/tasks?create=mail' },
  ];
}

export function CommandPalette({ me, onClose }: { me: Me; onClose: () => void }) {
  const navigate = useNavigate();
  const listId = useId();
  const [text, setText] = useState('');
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const q = useDebounced(text.trim(), 250);
  const work = me.permissions.includes('ib.work') && !me.service;
  const searching = q.length >= 2;

  const tasks = useQuery({
    queryKey: ['palette', 'tasks', q],
    queryFn: () => tasksApi.board({ archived: false, q, group: false }),
    enabled: work && searching,
    staleTime: 10_000,
  });
  const docs = useQuery({
    queryKey: ['palette', 'docs', q],
    queryFn: () => docsApi.list({ archived: false, q }),
    enabled: !me.service && searching,
    staleTime: 10_000,
  });
  const found = useQuery({
    queryKey: ['palette', 'search', q],
    queryFn: () => searchApi.search(q),
    enabled: !me.service && searching,
    staleTime: 10_000,
  });

  const go = (to: string) => () => {
    onClose();
    navigate(to);
  };

  const commands = useMemo<Cmd[]>(() => {
    const t = norm(text);
    const match = (s: string) => !t || norm(s).includes(t);
    const out: Cmd[] = [];
    for (const a of createActions(me)) if (match(`создать ${a.title}`)) out.push({ id: `create:${a.id}`, group: 'Создать', title: a.title, hint: a.id === 'task' ? 'C' : undefined, run: go(a.to) });
    for (const item of visibleNav(me.permissions, me.service)) {
      if (match(item.title)) out.push({ id: `nav:${item.path}`, group: 'Разделы', title: item.title, run: go(item.path) });
    }
    for (const m of THEME_MODES) {
      if (match(`тема ${m.label}`)) {
        out.push({ id: `theme:${m.mode}`, group: 'Оформление', title: `Тема: ${m.label}`, run: () => {
          applyThemeMode(document.documentElement, m.mode);
          saveThemeMode(window.localStorage, m.mode);
          window.dispatchEvent(new Event('ibportal-theme'));
          onClose();
        } });
      }
    }
    if (searching) {
      const taskItems = (tasks.data?.columns ?? []).flatMap((c) => c.items).slice(0, 6);
      for (const x of taskItems) out.push({ id: `task:${x.id}`, group: 'Задачи', title: `№ ${x.number} · ${x.title}`, hint: x.assignee?.fullName ?? 'не назначена', run: go(`/tasks?task=${x.id}`) });
      for (const d of (docs.data?.items ?? []).slice(0, 5)) out.push({ id: `doc:${d.id}`, group: 'Документы', title: d.title, hint: d.stageName ?? d.statusName ?? undefined, run: go(`/documents?doc=${d.id}`) });
      const hits = [...(found.data?.records.items ?? []), ...(found.data?.evidence.items ?? []), ...(found.data?.chains.items ?? [])].slice(0, 8);
      for (const h of hits) out.push({ id: `hit:${h.kind}:${h.id}`, group: 'Записи и доказательства', title: h.title, hint: h.context, run: go(h.link) });
      out.push({ id: 'search:all', group: 'Поиск', title: `Искать «${q}» по порталу`, hint: 'все результаты', run: go(`/search?q=${encodeURIComponent(q)}`) });
    }
    return out;
    // go и onClose стабильны в пределах открытого окна
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text, q, searching, me, tasks.data, docs.data, found.data]);

  useEffect(() => setActive(0), [text, commands.length]);
  useEffect(() => {
    document.getElementById(`${listId}-${active}`)?.scrollIntoView({ block: 'nearest' });
  }, [active, listId]);

  const loading = searching && (tasks.isFetching || docs.isFetching || found.isFetching);
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActive((a) => Math.min(commands.length - 1, a + 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActive((a) => Math.max(0, a - 1));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      commands[active]?.run();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      onClose();
    }
  };

  let lastGroup = '';
  return (
    <Overlay>
      <div className="backdrop palette-scrim" role="presentation" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
        <div className="palette" role="dialog" aria-modal="true" aria-label="Поиск и команды">
          <div className="palette-in">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="M20 20l-3.5-3.5" /></svg>
            <input ref={inputRef} autoFocus value={text} onChange={(e) => setText(e.target.value)} onKeyDown={onKey}
              placeholder="Задача, документ, запись или действие" aria-label="Что найти или сделать"
              role="combobox" aria-expanded="true" aria-controls={listId} aria-activedescendant={commands.length ? `${listId}-${active}` : undefined} />
            {loading && <span className="spin" aria-label="Ищем…" />}
            <kbd className="kbd">Esc</kbd>
          </div>
          <ul className="palette-list" id={listId} role="listbox" aria-label="Результаты">
            {commands.map((c, i) => {
              const head = c.group !== lastGroup ? c.group : '';
              lastGroup = c.group;
              return (
                <li key={c.id} role="presentation">
                  {head && <div className="palette-g" role="presentation">{head}</div>}
                  <div id={`${listId}-${i}`} role="option" aria-selected={i === active} className={`palette-o${i === active ? ' act' : ''}`}
                    onMouseMove={() => setActive(i)} onClick={() => c.run()}>
                    {c.id.startsWith('nav:') && <Icon name={visibleNav(me.permissions, me.service).find((n) => `nav:${n.path}` === c.id)?.icon ?? 'dash'} />}
                    <span className="palette-t">{c.title}</span>
                    {c.hint && <span className="palette-h">{c.hint}</span>}
                  </div>
                </li>
              );
            })}
            {!commands.length && <li className="palette-empty">{searching && loading ? 'Ищем…' : 'Ничего не нашлось. Попробуйте номер задачи или часть названия.'}</li>}
          </ul>
          <div className="palette-f"><span><kbd className="kbd">↑</kbd> <kbd className="kbd">↓</kbd> выбор</span><span><kbd className="kbd">Enter</kbd> открыть</span></div>
        </div>
      </div>
    </Overlay>
  );
}
