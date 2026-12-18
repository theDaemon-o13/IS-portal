// Каркас (1.16.0, «Дизайн v2»): меню слева (224 px, сворачивается в полосу иконок), справа — верхняя панель и страница.
// До 860 px меню выезжает по кнопке «Меню» поверх затемнения; закрывается переходом, Esc и щелчком мимо.
// Ctrl K — поиск и команды; C — «Создать».
import { useEffect, useRef, useState } from 'react';
import { Outlet, useLocation, useNavigate } from 'react-router-dom';
import type { Me } from '../api/client';
import { isKiosk } from '../nav';
import { CommandPalette, createActions } from './CommandPalette';
import { HotkeysHelp } from './HotkeysHelp';
import { useHotkey } from './hotkeys';
import { ScrollControls } from './ScrollControls';
import { Sidebar } from './Sidebar';
import { Topbar } from './Topbar';

const COLLAPSE_KEY = 'ibportal.menu.collapsed';
function loadCollapsed(): boolean {
  try {
    return window.localStorage.getItem(COLLAPSE_KEY) === '1';
  } catch {
    return false;
  }
}

export function Shell({ me }: { me: Me }) {
  const [menu, setMenu] = useState(false);
  const [collapsed, setCollapsed] = useState(loadCollapsed);
  const [palette, setPalette] = useState(false);
  const [help, setHelp] = useState(false);
  const back = useRef<HTMLElement | null>(null);
  const loc = useLocation();
  const navigate = useNavigate();
  const tools = !isKiosk(me.permissions);
  useEffect(() => setMenu(false), [loc.pathname, loc.search]);
  useEffect(() => {
    if (!menu) return undefined;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setMenu(false); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [menu]);
  const toggleCollapsed = () => setCollapsed((c) => {
    try {
      window.localStorage.setItem(COLLAPSE_KEY, c ? '0' : '1');
    } catch {
      // без хранилища — просто не запомнится
    }
    return !c;
  });
  const openPalette = () => {
    back.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setPalette(true);
  };
  const closePalette = () => {
    setPalette(false);
    window.setTimeout(() => back.current?.focus(), 0);
  };
  useHotkey('ctrl+k', () => (palette ? closePalette() : openPalette()), { inInputs: true, inModals: palette, enabled: tools && !me.service });
  const create = createActions(me)[0];
  useHotkey('c', () => { if (create) navigate(create.to); }, { enabled: tools && !!create });
  useHotkey('?', () => setHelp(true), { enabled: tools && !me.service && !help });
  return (
    <div className={`app${menu ? ' menu-open' : ''}${collapsed ? ' rail-collapsed' : ''}`}>
      <Sidebar me={me} collapsed={collapsed} onCollapse={toggleCollapsed} />
      {menu && <div className="menu-scrim" role="presentation" onClick={() => setMenu(false)} />}
      <div className="main-col">
        <Topbar me={me} menuOpen={menu} onMenu={() => setMenu((x) => !x)} onPalette={openPalette} />
        <main className="stage">
          <Outlet context={me} />
        </main>
      </div>
      <ScrollControls />
      {palette && <CommandPalette me={me} onClose={closePalette} />}
      {help && <HotkeysHelp onClose={() => setHelp(false)} />}
    </div>
  );
}
