-- 1.20.0, ADR-0063: правка утверждённого графика дежурств без новой подписи — причина у применённой так версии.
-- Влияние на данные: одна новая пустая колонка duty_schedules.amend_reason (NULL — обычная версия), существующие
-- строки не переписываются (0 изменённых, 0 удалённых). Откат на 1.19.0 без отката базы: старый код колонку не читает
-- и показывает такую версию как обычную утверждённую.

-- AlterTable
ALTER TABLE "duty_schedules" ADD COLUMN "amend_reason" TEXT;

-- Причина бывает только у применённой версии и не пустая; применить можно только изменение, не первую версию.
ALTER TABLE "duty_schedules"
  ADD CONSTRAINT "duty_schedules_amend_check" CHECK ("amend_reason" IS NULL
    OR ("status" IN ('approved', 'superseded') AND "previous_id" IS NOT NULL AND btrim("amend_reason") <> ''));

-- Прежний триггер 20261217090000_duty с одной добавленной проверкой: причина утверждённой версии не меняется.
CREATE OR REPLACE FUNCTION "duty_schedules_guard"() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status IN ('approved', 'superseded') THEN
      RAISE EXCEPTION 'duty schedule % is %: cannot be deleted', OLD.id, OLD.status USING ERRCODE = 'check_violation';
    END IF;
    RETURN OLD;
  END IF;
  IF OLD.status IN ('approved', 'superseded') AND (
       NEW.period_start <> OLD.period_start OR NEW.period_end <> OLD.period_end OR NEW.series_id <> OLD.series_id
    OR NEW.team <> OLD.team OR NEW.version_no <> OLD.version_no OR NEW.imported <> OLD.imported
    OR NEW.approver_title <> OLD.approver_title OR NEW.approver_name <> OLD.approver_name
    OR NEW.prepared_by_name <> OLD.prepared_by_name OR NEW.approved_on IS DISTINCT FROM OLD.approved_on
    OR NEW.previous_id IS DISTINCT FROM OLD.previous_id OR NEW.source_file_id IS DISTINCT FROM OLD.source_file_id
    OR NEW.amend_reason IS DISTINCT FROM OLD.amend_reason
    OR (NEW.scan_file_id IS DISTINCT FROM OLD.scan_file_id AND OLD.scan_file_id IS NOT NULL)
    OR NOT (NEW.status = OLD.status OR (OLD.status = 'approved' AND NEW.status = 'superseded'))) THEN
    RAISE EXCEPTION 'duty schedule % is %: only supersede and scan are allowed', OLD.id, OLD.status
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
