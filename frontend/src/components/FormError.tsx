// Ошибка действия — на месте, рядом с кнопкой или в форме (1.18.1): всплывающее сообщение гаснет раньше, чем его
// прочитают, и закрывает форму. `skip` — коды, у которых в форме уже есть своя плашка («перечитать»).
import { ApiError } from '../api/client';

export function FormError({ error, text = 'Не удалось выполнить действие', skip = [] }: { error: unknown; text?: string; skip?: readonly string[] }) {
  if (!error || (error instanceof ApiError && skip.includes(error.code))) return null;
  return <p className="form-error" role="alert">{typeof error === 'string' ? error : error instanceof Error ? error.message : text}</p>;
}
