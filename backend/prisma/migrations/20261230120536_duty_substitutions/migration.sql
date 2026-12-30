-- 1.20.0, ADR-0062: замены в утверждённом графике дежурств — отдельные строки поверх графика.
-- Влияние на данные: одна новая пустая таблица и функция-триггер; существующие таблицы и строки не меняются
-- (0 изменённых, 0 удалённых). Откат на 1.19.0 без отката базы: старый код таблицу не читает и снова показывает
-- дежурных по утверждённому графику; строки замен сохраняются.

-- CreateTable
CREATE TABLE "duty_substitutions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "series_id" UUID NOT NULL,
    "schedule_id" UUID NOT NULL,
    "date" DATE NOT NULL,
    "shift_type_id" UUID NOT NULL,
    "from_user_id" UUID NOT NULL,
    "to_user_id" UUID NOT NULL,
    "comment" TEXT NOT NULL DEFAULT '',
    "rest_hours" DECIMAL(5,1),
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "cancelled_at" TIMESTAMPTZ(3),
    "cancelled_by" UUID,
    "cancel_reason" TEXT,

    CONSTRAINT "duty_substitutions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "duty_substitutions_series_date_idx" ON "duty_substitutions"("series_id", "date");

-- CreateIndex
CREATE INDEX "duty_substitutions_date_idx" ON "duty_substitutions"("date");

-- AddForeignKey
ALTER TABLE "duty_substitutions" ADD CONSTRAINT "duty_substitutions_schedule_id_fkey" FOREIGN KEY ("schedule_id") REFERENCES "duty_schedules"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "duty_substitutions" ADD CONSTRAINT "duty_substitutions_shift_type_id_fkey" FOREIGN KEY ("shift_type_id") REFERENCES "duty_shift_types"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "duty_substitutions" ADD CONSTRAINT "duty_substitutions_from_user_id_fkey" FOREIGN KEY ("from_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "duty_substitutions" ADD CONSTRAINT "duty_substitutions_to_user_id_fkey" FOREIGN KEY ("to_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "duty_substitutions" ADD CONSTRAINT "duty_substitutions_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "duty_substitutions" ADD CONSTRAINT "duty_substitutions_cancelled_by_fkey" FOREIGN KEY ("cancelled_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- CHECK-ограничения
ALTER TABLE "duty_substitutions"
  ADD CONSTRAINT "duty_substitutions_users_check" CHECK ("from_user_id" <> "to_user_id"),
  ADD CONSTRAINT "duty_substitutions_cancel_check" CHECK (
    ("cancelled_at" IS NULL AND "cancelled_by" IS NULL AND "cancel_reason" IS NULL)
    OR ("cancelled_at" IS NOT NULL AND "cancelled_by" IS NOT NULL AND "cancel_reason" IS NOT NULL));

-- На смену человека действует одна замена.
CREATE UNIQUE INDEX "duty_substitutions_active_uq"
  ON "duty_substitutions" ("series_id", "date", "shift_type_id", "from_user_id") WHERE "cancelled_at" IS NULL;

-- Строка не правится и не удаляется: только отмена, один раз.
CREATE FUNCTION "duty_substitutions_guard"() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'duty substitution % cannot be deleted', OLD.id USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.cancelled_at IS NOT NULL OR NEW.cancelled_at IS NULL
    OR (to_jsonb(NEW) - 'cancelled_at' - 'cancelled_by' - 'cancel_reason')
       <> (to_jsonb(OLD) - 'cancelled_at' - 'cancelled_by' - 'cancel_reason') THEN
    RAISE EXCEPTION 'duty substitution %: only a single cancel is allowed', OLD.id USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER "duty_substitutions_guard" BEFORE UPDATE OR DELETE ON "duty_substitutions"
  FOR EACH ROW EXECUTE FUNCTION "duty_substitutions_guard"();
REVOKE DELETE, TRUNCATE ON "duty_substitutions" FROM ibportal_app;
