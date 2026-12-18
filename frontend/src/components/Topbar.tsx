// Верхняя панель (1.16.0, «Дизайн v2»): кнопка «Меню» (узкий экран), поиск по порталу с подсказкой Ctrl K, «Создать» (C),
// колокольчик, тема, профиль, выход. Классы rail-search, bell, me-t сохранены: на них опираются e2e и прежние стили.
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { NavLink, useNavigate } from 'react-router-dom';
import { authApi, type Me } from '../api/client';
import { isKiosk } from '../nav';
import { createActions } from './CommandPalette';
import { shortcutLabel } from './hotkeys';
import { NotificationBell } from './NotificationBell';
import { ThemeSwitch } from './ThemeSwitch';

/** «Создать ▾»: задача и задача из письма; меню закрывается Esc, щелчком мимо и выбором. */
function CreateMenu({ me }: { me: Me }) {
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const actions = createActions(me);
  useEffect(() => {
    if (!open) return undefined;
    const onDown = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { setOpen(false); box.current?.querySelector('button')?.focus(); } };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);
  if (!actions.length) return null;
  return (
    <div className="create" ref={box}>
      <button type="button" className="btn primary create-btn" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((o) => !o)} title="Создать (C)">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
        <span>Создать</span>
      </button>
      {open && (
        <div className="pop create-pop" role="menu" aria-label="Создать">
          {actions.map((a, i) => (
            <button key={a.id} type="button" role="menuitem" className="opt" autoFocus={i === 0} onClick={() => { setOpen(false); navigate(a.to); }}>
              {a.title}{a.id === 'task' && <kbd className="kbd">C</kbd>}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export function initials(fullName: string): string {
  const letters = fullName.replace(/[^\p{L}\s]/gu, ' ').split(/\s+/).filter(Boolean).map((w) => w[0]);
  return (letters.slice(-2).join('') || '?').toUpperCase();
}

export function Topbar({ me, menuOpen, onMenu, onPalette }: { me: Me; menuOpen: boolean; onMenu: () => void; onPalette: () => void }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const kiosk = isKiosk(me.permissions);
  const logout = useMutation({
    mutationFn: authApi.logout,
    onSettled: () => {
      qc.clear();
      navigate('/login', { replace: true });
    },
  });
  return (
    <header className="topbar">
      <button type="button" className="icon-btn rail-toggle" aria-label="Меню" aria-expanded={menuOpen} aria-controls="portal-menu" onClick={onMenu}>
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h16" /></svg>
      </button>
      {/* Поиск — всем, кроме монитора (1.2.0) и служебной учётной записи (ADR-0036): что видно, решает backend. */}
      {!kiosk && !me.service ? (
        <form className="rail-search search" role="search" onSubmit={(e) => {
          e.preventDefault();
          const q = new FormData(e.currentTarget).get('q')?.toString().trim() ?? '';
          if (q.length >= 2) navigate(`/search?q=${encodeURIComponent(q)}`);
        }}>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="M20 20l-3.5-3.5" /></svg>
          <input className="inp" name="q" type="search" minLength={2} placeholder="Поиск по порталу" aria-label="Поиск по порталу" />
          <button type="button" className="kbd search-k" onClick={onPalette} title="Поиск и команды" aria-label={`Поиск и команды, ${shortcutLabel('ctrl+k')}`}>{shortcutLabel('ctrl+k')}</button>
        </form>
      ) : <span className="grow" />}
      <div className="top-tools">
        {!kiosk && <CreateMenu me={me} />}
        {!kiosk && <NotificationBell />}
        <ThemeSwitch />
        {/* «Профиль» и «Мои сессии» (1.10.0). */}
        <NavLink className="me-t" to="/profile" title="Профиль и мои сессии">
          <span className="av" aria-hidden="true">{initials(me.fullName)}</span>
          <span className="me-n"><b title={me.fullName}>{me.fullName}</b><small>{me.login}</small></span>
        </NavLink>
        <button type="button" className="btn sm top-logout" onClick={() => logout.mutate()} disabled={logout.isPending}>Выйти</button>
      </div>
    </header>
  );
}
