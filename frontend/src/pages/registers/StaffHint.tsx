import { Link } from 'react-router-dom';
import { EXTERNAL_STAFF } from './logic';

/** Кого можно выбрать в поле «Сотрудник ИБ» и «Сотрудник другой структуры» (ADR-0060). */
export function StaffHint({ external }: { external: boolean }) {
  return (
    <div className="hint" data-testid="staff-hint">
      {external
        ? <>Люди без входа в портал — из справочника <Link to={`/settings/catalogs?c=${EXTERNAL_STAFF}`}>«Сотрудники других структур»</Link>. Задачи и уведомления им не приходят.</>
        : 'Пользователи портала с доступом к разделам ИБ.'}
    </div>
  );
}
