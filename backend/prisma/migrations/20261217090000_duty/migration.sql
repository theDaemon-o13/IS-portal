-- 1.15.0, ADR-0054: «Дежурство SOC» — смены, шаблоны ротации, графики с версиями, назначения, отсутствия, ознакомление.
-- Влияние на данные: шесть новых пустых таблиц и две функции-триггера; существующие таблицы и строки не меняются
-- (0 изменённых, 0 удалённых). Право duty.manage, справочник «Виды отсутствия», смены, шаблон и настройки — шаги seed.
-- Откат на 1.14.0 без отката базы: старый код новых таблиц не читает.

-- CreateTable
CREATE TABLE "duty_shift_types" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "code" TEXT NOT NULL,
    "letter" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "form_name" TEXT NOT NULL,
    "starts_at" TIME(0) NOT NULL,
    "ends_at" TIME(0) NOT NULL,
    "form_caption" TEXT NOT NULL,
    "required" BOOLEAN NOT NULL DEFAULT true,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "version" INTEGER NOT NULL DEFAULT 1,
    "archived_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "duty_shift_types_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "duty_rotation_templates" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "name" TEXT NOT NULL,
    "steps" JSONB NOT NULL,
    "system_key" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "archived_at" TIMESTAMPTZ(3),
    "created_by" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "duty_rotation_templates_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "duty_schedules" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "series_id" UUID NOT NULL,
    "team" TEXT NOT NULL DEFAULT 'soc',
    "period_start" DATE NOT NULL,
    "period_end" DATE NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'draft',
    "version_no" INTEGER NOT NULL DEFAULT 1,
    "previous_id" UUID,
    "imported" BOOLEAN NOT NULL DEFAULT false,
    "template_id" UUID,
    "approver_title" TEXT NOT NULL DEFAULT '',
    "approver_name" TEXT NOT NULL DEFAULT '',
    "prepared_by_name" TEXT NOT NULL DEFAULT '',
    "submitted_at" TIMESTAMPTZ(3),
    "submitted_by" UUID,
    "approved_on" DATE,
    "approved_marked_by" UUID,
    "scan_file_id" UUID,
    "source_file_id" UUID,
    "comment" TEXT NOT NULL DEFAULT '',
    "created_by" UUID,
    "updated_by" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "archived_at" TIMESTAMPTZ(3),

    CONSTRAINT "duty_schedules_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "duty_schedule_members" (
    "schedule_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "sort_order" INTEGER NOT NULL,
    "form_name" TEXT NOT NULL,
    "form_position" TEXT NOT NULL,
    "cycle_phase" INTEGER,

    CONSTRAINT "duty_schedule_members_pkey" PRIMARY KEY ("schedule_id","user_id")
);

-- CreateTable
CREATE TABLE "duty_assignments" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "schedule_id" UUID NOT NULL,
    "date" DATE NOT NULL,
    "user_id" UUID NOT NULL,
    "shift_type_id" UUID NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'auto',
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "duty_assignments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "duty_absences" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "schedule_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "date_from" DATE NOT NULL,
    "date_to" DATE NOT NULL,
    "kind_id" UUID NOT NULL,
    "comment" TEXT NOT NULL DEFAULT '',

    CONSTRAINT "duty_absences_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "duty_acknowledgements" (
    "schedule_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "duty_acknowledgements_pkey" PRIMARY KEY ("schedule_id","user_id")
);

-- CreateIndex
CREATE UNIQUE INDEX "duty_shift_types_code_key" ON "duty_shift_types"("code");

-- CreateIndex
CREATE UNIQUE INDEX "duty_rotation_templates_system_key_key" ON "duty_rotation_templates"("system_key");

-- CreateIndex
CREATE INDEX "duty_schedules_period_idx" ON "duty_schedules"("team", "period_start");

-- CreateIndex
CREATE UNIQUE INDEX "duty_schedules_series_version_key" ON "duty_schedules"("series_id", "version_no");

-- CreateIndex
CREATE INDEX "duty_assignments_schedule_date_idx" ON "duty_assignments"("schedule_id", "date");

-- CreateIndex
CREATE UNIQUE INDEX "duty_assignments_schedule_date_user_key" ON "duty_assignments"("schedule_id", "date", "user_id");

-- CreateIndex
CREATE INDEX "duty_absences_schedule_user_idx" ON "duty_absences"("schedule_id", "user_id");

-- AddForeignKey
ALTER TABLE "duty_rotation_templates" ADD CONSTRAINT "duty_rotation_templates_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "duty_schedules" ADD CONSTRAINT "duty_schedules_previous_id_fkey" FOREIGN KEY ("previous_id") REFERENCES "duty_schedules"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "duty_schedules" ADD CONSTRAINT "duty_schedules_template_id_fkey" FOREIGN KEY ("template_id") REFERENCES "duty_rotation_templates"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "duty_schedules" ADD CONSTRAINT "duty_schedules_submitted_by_fkey" FOREIGN KEY ("submitted_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "duty_schedules" ADD CONSTRAINT "duty_schedules_approved_marked_by_fkey" FOREIGN KEY ("approved_marked_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "duty_schedules" ADD CONSTRAINT "duty_schedules_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "duty_schedules" ADD CONSTRAINT "duty_schedules_updated_by_fkey" FOREIGN KEY ("updated_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "duty_schedules" ADD CONSTRAINT "duty_schedules_scan_file_id_fkey" FOREIGN KEY ("scan_file_id") REFERENCES "files"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "duty_schedules" ADD CONSTRAINT "duty_schedules_source_file_id_fkey" FOREIGN KEY ("source_file_id") REFERENCES "files"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "duty_schedule_members" ADD CONSTRAINT "duty_schedule_members_schedule_id_fkey" FOREIGN KEY ("schedule_id") REFERENCES "duty_schedules"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "duty_schedule_members" ADD CONSTRAINT "duty_schedule_members_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "duty_assignments" ADD CONSTRAINT "duty_assignments_schedule_id_fkey" FOREIGN KEY ("schedule_id") REFERENCES "duty_schedules"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "duty_assignments" ADD CONSTRAINT "duty_assignments_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "duty_assignments" ADD CONSTRAINT "duty_assignments_shift_type_id_fkey" FOREIGN KEY ("shift_type_id") REFERENCES "duty_shift_types"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "duty_absences" ADD CONSTRAINT "duty_absences_schedule_id_fkey" FOREIGN KEY ("schedule_id") REFERENCES "duty_schedules"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "duty_absences" ADD CONSTRAINT "duty_absences_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "duty_absences" ADD CONSTRAINT "duty_absences_kind_id_fkey" FOREIGN KEY ("kind_id") REFERENCES "catalog_items"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "duty_acknowledgements" ADD CONSTRAINT "duty_acknowledgements_schedule_id_fkey" FOREIGN KEY ("schedule_id") REFERENCES "duty_schedules"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "duty_acknowledgements" ADD CONSTRAINT "duty_acknowledgements_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- CHECK-ограничения
ALTER TABLE "duty_shift_types"
  ADD CONSTRAINT "duty_shift_types_times_check" CHECK ("starts_at" <> "ends_at"),
  ADD CONSTRAINT "duty_shift_types_letter_check" CHECK (char_length("letter") = 1);
ALTER TABLE "duty_rotation_templates"
  ADD CONSTRAINT "duty_rotation_templates_steps_check"
    CHECK (jsonb_typeof("steps") = 'array' AND jsonb_array_length("steps") BETWEEN 1 AND 31);
ALTER TABLE "duty_schedules"
  ADD CONSTRAINT "duty_schedules_status_check" CHECK ("status" IN ('draft', 'pending', 'approved', 'superseded')),
  ADD CONSTRAINT "duty_schedules_period_check" CHECK ("period_start" <= "period_end"
    AND date_trunc('month', "period_start") = date_trunc('month', "period_end")),
  ADD CONSTRAINT "duty_schedules_approved_check" CHECK ("status" NOT IN ('approved', 'superseded') OR "approved_on" IS NOT NULL);
ALTER TABLE "duty_assignments"
  ADD CONSTRAINT "duty_assignments_source_check" CHECK ("source" IN ('auto', 'manual'));
ALTER TABLE "duty_absences"
  ADD CONSTRAINT "duty_absences_dates_check" CHECK ("date_from" <= "date_to");

-- В серии не больше одной утверждённой и не больше одной открытой (черновик или на утверждении) версии.
CREATE UNIQUE INDEX "duty_schedules_series_approved_uq" ON "duty_schedules" ("series_id") WHERE "status" = 'approved';
CREATE UNIQUE INDEX "duty_schedules_series_open_uq" ON "duty_schedules" ("series_id")
  WHERE "status" IN ('draft', 'pending') AND "archived_at" IS NULL;

-- Версия на утверждении, утверждённая и заменённая: состав, назначения и отсутствия не меняются.
CREATE FUNCTION "duty_schedule_locked_guard"() RETURNS trigger AS $$
DECLARE st TEXT;
BEGIN
  SELECT status INTO st FROM duty_schedules WHERE id = COALESCE(NEW.schedule_id, OLD.schedule_id);
  IF st IN ('pending', 'approved', 'superseded') THEN
    RAISE EXCEPTION 'duty schedule % is %: content is locked', COALESCE(NEW.schedule_id, OLD.schedule_id), st
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN COALESCE(NEW, OLD);
END $$ LANGUAGE plpgsql;
CREATE TRIGGER "duty_assignments_locked" BEFORE INSERT OR UPDATE OR DELETE ON "duty_assignments"
  FOR EACH ROW EXECUTE FUNCTION "duty_schedule_locked_guard"();
CREATE TRIGGER "duty_absences_locked" BEFORE INSERT OR UPDATE OR DELETE ON "duty_absences"
  FOR EACH ROW EXECUTE FUNCTION "duty_schedule_locked_guard"();
CREATE TRIGGER "duty_members_locked" BEFORE INSERT OR UPDATE OR DELETE ON "duty_schedule_members"
  FOR EACH ROW EXECUTE FUNCTION "duty_schedule_locked_guard"();

-- У утверждённой и заменённой версии меняются только status (approved → superseded), scan_file_id (один раз, из NULL),
-- version, updated_*, archived_at. Удалить такую версию нельзя.
CREATE FUNCTION "duty_schedules_guard"() RETURNS trigger AS $$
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
    OR (NEW.scan_file_id IS DISTINCT FROM OLD.scan_file_id AND OLD.scan_file_id IS NOT NULL)
    OR NOT (NEW.status = OLD.status OR (OLD.status = 'approved' AND NEW.status = 'superseded'))) THEN
    RAISE EXCEPTION 'duty schedule % is %: only supersede and scan are allowed', OLD.id, OLD.status
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER "duty_schedules_guard" BEFORE UPDATE OR DELETE ON "duty_schedules"
  FOR EACH ROW EXECUTE FUNCTION "duty_schedules_guard"();
