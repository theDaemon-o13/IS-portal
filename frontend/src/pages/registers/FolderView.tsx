// Раздел «Другие» целиком или одна папка: карточки реестров по папкам (ADR-0060).
import { Link } from 'react-router-dom';
import type { RegisterFolder, RegisterListItem } from '../../api/registers';
import { folderChain, folderHref, sectionsOf } from './folders';

export function FolderView({ folders, registers, folder, canManage, onNew }: {
  folders: RegisterFolder[]; registers: RegisterListItem[]; folder: RegisterFolder | null; canManage: boolean; onNew: () => void;
}) {
  const sections = sectionsOf(folders, registers, folder?.id ?? null);
  const parents = folderChain(folders, folder?.id ?? null).slice(0, -1);
  return (
    <>
      {folder && (
        <nav className="v-crumbs" aria-label="Путь">
          <Link to="/registers">Другие</Link>
          {parents.map((f) => <span key={f.id}><i>/ </i><Link to={folderHref(f.id)}>{f.name}</Link></span>)}
          <span><i>/ </i>{folder.name}</span>
        </nav>
      )}
      <div className="head">
        <div><h1>{folder?.name ?? 'Другие реестры'}</h1>{!folder && <p>Реестры, у которых нет своего раздела в меню.</p>}</div>
        {canManage && <div className="row"><button className="btn primary" type="button" onClick={onNew}>Создать реестр</button></div>}
      </div>
      {sections.length === 0 && (
        <div className="panel panel-b hint">Реестров пока нет.{canManage ? ' Создайте первый кнопкой «Создать реестр».' : ''} Реестры других разделов портала — в ветке «Системные».</div>
      )}
      {sections.map((s) => (
        <section key={s.folder?.id ?? 'root'} className="reg-sec" aria-label={s.title}>
          {/* У открытой папки название уже в заголовке страницы. */}
          {s.folder?.id !== folder?.id || !folder ? <h2>{s.folder ? <Link to={folderHref(s.folder.id)}>{s.title}</Link> : s.title}</h2> : null}
          {s.registers.length === 0 && <p className="hint">В папке пока нет реестров.</p>}
          {s.registers.length > 0 && (
            <div className="v-tcards">
              {s.registers.map((r) => (
                <Link key={r.id} className="panel v-tcard" to={`/registers#${r.id}/records`}>
                  <h3>{r.name}{r.archived && <> <span className="chip">архив</span></>}</h3>
                  {r.description && <p className="hint" title={r.description}>{r.description}</p>}
                  <div className="v-tstats">
                    <div><b>{r.recordCount}</b><span>записей</span></div>
                    <div><b>{r.fieldCount}</b><span>полей</span></div>
                  </div>
                </Link>
              ))}
            </div>
          )}
        </section>
      ))}
    </>
  );
}
