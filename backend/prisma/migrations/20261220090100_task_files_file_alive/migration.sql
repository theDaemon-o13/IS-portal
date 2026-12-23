-- 1.17.0, ADR-0057: к задаче нельзя приложить файл, уже помеченный удалённым, — тот же триггер, что у доказательств
-- (evidence_files_file_alive). Закрывает гонку «часовая очистка пометила файл, пока его прикладывали».
-- Влияние на данные: добавляется триггер на пустую таблицу task_files; изменено 0 строк.
-- Откат на 1.16.0 без отката базы: старый код в task_files не пишет.
CREATE TRIGGER task_files_file_alive
  BEFORE INSERT ON "task_files"
  FOR EACH ROW EXECUTE FUNCTION file_ref_alive();
