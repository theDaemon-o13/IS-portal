# План релиза 1.15.0: Дежурство SOC

Задание: `docs/tasks/1.15.0-soc-duty.md` (текст владельца от 17.12.2026). Спецификация: `docs/specs/duty.md`. Ветка `release/1.15.0` от `v1.14.0` (последний выпущенный тег, после него ничего не начато). **Код — после подтверждения.**

Новых npm-зависимостей и расширений PostgreSQL нет. Новый код права — только `duty.manage` (согласован заданием). `deploy/`, тома, `.env` и сертификаты не трогаются.

## 1. Что есть в коде и как это использовать

| Нужно | Есть | Решение |
|---|---|---|
| Справочник смен с временем, подписями и флагом | `catalog_items`: значение, цвет, `system_key`, архив; колонок под время и подписи нет | ★ Отдельная таблица `duty_shift_types`. В «Справочниках» — отдельный пункт «Смены SOC» со своим редактором (`settings.manage`), архив вместо удаления, как у справочников. Добавлять колонки в `catalog_items` ради одного справочника не стоит |
| Виды отсутствия | механизм справочников | Новый справочник `duty_absence_kinds` в `catalogs` (seed: Отпуск, Командировка, Больничный, Другое) |
| Дежурные | `workUsersWhere()` в `lib/work-users.ts` | Только через него: служебных нет, отключённых нет |
| Должность для формы | `users.position` | По умолчанию — из прошлого графика, иначе текст `duty.form.defaultPosition` («Мутахассиси навбатдор»): в профилях должность по-русски |
| Производственный календарь | `work_calendar_days` (праздник / рабочий перенос) + `work_week`; сокращённых дней нет | Подсветка выходных и праздников — есть. Норма — см. вопрос 4 |
| Часовой пояс | `lib/today.ts` (`APP_TZ`, Asia/Dushanbe) | Новый `lib/duty-time.ts`: дата-время смены по `APP_TZ`; тесты на границах 21:59/22:00, 09:59/10:00 |
| Файлы | `files`, `uploadFile`, проверка типа по содержимому, `fileRefs` для прав | Скан и исходный файл импорта — ссылки `scan_file_id`, `source_file_id`; `fileRefs` дополняется графиками (просмотр — `ib.work`) |
| Excel | exceljs 4.4.0 (стили, объединения, `diagonal` в границах, цвета темы `{ theme, tint }`) | Хватает. Цвет отдыха — `{ theme: 5, tint: 0.5999938962981048 }` (в теме Office — #F8CBAD) |
| Настройки | `app_settings`; «Параметры портала» только супер-администратору | Ключи `duty.form` и `duty.rules` пишет свой маршрут раздела по `duty.manage` |
| Права | `PERMISSIONS`, `SYSTEM_ROLES`, `PERMISSION_GRANTS` | `duty.manage` в список; новая установка — в «Начальнике ИБ»; обновление — шаг seed `rbac.permissions.v1_15_0` → `ib_head` |
| Служебная учётная запись | модули с `config.service` | Модуль `duty` в группу не входит: 403 `SERVICE_ACCOUNT`, пункта меню нет |
| Дашборд | раскладка по ключам элементов, неизвестные ключи `mergeLayout` отбрасывает | Элемент `duty.now`. Откат безопасен: 1.14.0 отбросит неизвестный ключ |
| Монитор | `monitor_slides.kind` с CHECK, 1.14.0 отдаёт вид строгим `z.enum` | ★ Не новый вид слайда, а полоса «Дежурный SOC» над слайдами. Новый вид потребовал бы расширить CHECK, и 1.14.0 после отката отвечал бы 500 на список слайдов (вопрос 5) |
| Шаблоны ротации | — | Таблица `duty_rotation_templates` (seed — системный «Ночь → сутки отдыха → День → 2 суток отдыха»): шаблон — данные с историей, его выбирают в мастере |

## 2. Схема и миграция

Одна миграция `duty`: только новые таблицы, ограничения, индексы и защитный триггер. Существующие таблицы не меняются. Право `duty.manage`, справочник видов отсутствия, смены, шаблон и настройки — шаги seed с отметками в `seed_markers`.

```sql
-- 1.15.0, ADR-0054: «Дежурство SOC».
-- Влияние на данные: семь новых пустых таблиц; существующие таблицы и строки не меняются (0 изменённых, 0 удалённых).
-- Откат на 1.14.0 без отката базы: старый код новых таблиц не читает.

CREATE TABLE "duty_shift_types" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "code" TEXT NOT NULL,
  "letter" TEXT NOT NULL,                 -- Н, Д
  "name" TEXT NOT NULL,                   -- Ночь, День
  "form_name" TEXT NOT NULL,              -- Шаб, Рӯз
  "starts_at" TIME(0) NOT NULL,
  "ends_at" TIME(0) NOT NULL,
  "form_caption" TEXT NOT NULL,           -- «8сШаб\n4сРӯз», «12сРӯз»
  "required" BOOLEAN NOT NULL DEFAULT true,
  "sort_order" INTEGER NOT NULL DEFAULT 0,
  "version" INTEGER NOT NULL DEFAULT 1,
  "archived_at" TIMESTAMPTZ(3),
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(3) NOT NULL,
  CONSTRAINT "duty_shift_types_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "duty_shift_types_times_check" CHECK ("starts_at" <> "ends_at"),
  CONSTRAINT "duty_shift_types_letter_check" CHECK (char_length("letter") = 1)
);
CREATE UNIQUE INDEX "duty_shift_types_code_key" ON "duty_shift_types" ("code");

CREATE TABLE "duty_rotation_templates" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "name" TEXT NOT NULL,
  "steps" JSONB NOT NULL,                 -- ["night","day",null,null]: код смены или null по столбцам дат
  "system_key" TEXT,
  "version" INTEGER NOT NULL DEFAULT 1,
  "archived_at" TIMESTAMPTZ(3),
  "created_by" UUID,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(3) NOT NULL,
  CONSTRAINT "duty_rotation_templates_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "duty_rotation_templates_steps_check" CHECK (jsonb_typeof("steps") = 'array' AND jsonb_array_length("steps") BETWEEN 1 AND 31)
);
CREATE UNIQUE INDEX "duty_rotation_templates_system_key_key" ON "duty_rotation_templates" ("system_key");

CREATE TABLE "duty_schedules" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "series_id" UUID NOT NULL,              -- id первой версии серии
  "team" TEXT NOT NULL DEFAULT 'soc',     -- фаза 2: графики других команд
  "period_start" DATE NOT NULL,
  "period_end" DATE NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'draft', -- draft | pending | approved | superseded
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
  CONSTRAINT "duty_schedules_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "duty_schedules_status_check" CHECK ("status" IN ('draft', 'pending', 'approved', 'superseded')),
  CONSTRAINT "duty_schedules_period_check" CHECK ("period_start" <= "period_end"
    AND date_trunc('month', "period_start") = date_trunc('month', "period_end")),
  CONSTRAINT "duty_schedules_approved_check" CHECK ("status" NOT IN ('approved', 'superseded') OR "approved_on" IS NOT NULL)
);
CREATE UNIQUE INDEX "duty_schedules_series_version_key" ON "duty_schedules" ("series_id", "version_no");
-- В серии не больше одной утверждённой и не больше одной открытой (черновик или на утверждении) версии.
CREATE UNIQUE INDEX "duty_schedules_series_approved_uq" ON "duty_schedules" ("series_id") WHERE "status" = 'approved';
CREATE UNIQUE INDEX "duty_schedules_series_open_uq" ON "duty_schedules" ("series_id") WHERE "status" IN ('draft', 'pending') AND "archived_at" IS NULL;
CREATE INDEX "duty_schedules_period_idx" ON "duty_schedules" ("team", "period_start");

CREATE TABLE "duty_schedule_members" (
  "schedule_id" UUID NOT NULL,
  "user_id" UUID NOT NULL,
  "sort_order" INTEGER NOT NULL,
  "form_name" TEXT NOT NULL,              -- «Тестов А»
  "form_position" TEXT NOT NULL,          -- «Мутахассиси навбатдор»
  "cycle_phase" INTEGER,
  CONSTRAINT "duty_schedule_members_pkey" PRIMARY KEY ("schedule_id", "user_id")
);

CREATE TABLE "duty_assignments" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "schedule_id" UUID NOT NULL,
  "date" DATE NOT NULL,
  "user_id" UUID NOT NULL,
  "shift_type_id" UUID NOT NULL,
  "source" TEXT NOT NULL DEFAULT 'auto',
  "version" INTEGER NOT NULL DEFAULT 1,
  CONSTRAINT "duty_assignments_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "duty_assignments_source_check" CHECK ("source" IN ('auto', 'manual'))
);
CREATE UNIQUE INDEX "duty_assignments_schedule_date_user_key" ON "duty_assignments" ("schedule_id", "date", "user_id");
CREATE INDEX "duty_assignments_schedule_date_idx" ON "duty_assignments" ("schedule_id", "date");

CREATE TABLE "duty_absences" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "schedule_id" UUID NOT NULL,
  "user_id" UUID NOT NULL,
  "date_from" DATE NOT NULL,
  "date_to" DATE NOT NULL,
  "kind_id" UUID NOT NULL,
  "comment" TEXT NOT NULL DEFAULT '',
  CONSTRAINT "duty_absences_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "duty_absences_dates_check" CHECK ("date_from" <= "date_to")
);
CREATE INDEX "duty_absences_schedule_user_idx" ON "duty_absences" ("schedule_id", "user_id");

CREATE TABLE "duty_acknowledgements" (
  "schedule_id" UUID NOT NULL,
  "user_id" UUID NOT NULL,
  "at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "duty_acknowledgements_pkey" PRIMARY KEY ("schedule_id", "user_id")
);

-- Внешние ключи (все ON DELETE RESTRICT): schedules → schedules (previous_id), duty_rotation_templates, users
-- (submitted_by, approved_marked_by, created_by, updated_by), files (scan_file_id, source_file_id);
-- members, assignments, absences, acknowledgements → duty_schedules, users; assignments → duty_shift_types;
-- absences.kind_id → catalog_items; rotation_templates.created_by → users.

-- Утверждённая и заменённая версии, а также версия на утверждении не меняются: состав, назначения, отсутствия.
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
-- У утверждённой и заменённой версии меняются только status (approved → superseded), version, updated_*, archived_at.
CREATE FUNCTION "duty_schedules_guard"() RETURNS trigger AS $$
BEGIN
  IF OLD.status IN ('approved', 'superseded') AND (
       NEW.period_start <> OLD.period_start OR NEW.period_end <> OLD.period_end OR NEW.series_id <> OLD.series_id
    OR NEW.version_no <> OLD.version_no OR NEW.approver_title <> OLD.approver_title OR NEW.approver_name <> OLD.approver_name
    OR NEW.prepared_by_name <> OLD.prepared_by_name OR NEW.approved_on IS DISTINCT FROM OLD.approved_on
    OR (NEW.scan_file_id IS DISTINCT FROM OLD.scan_file_id AND OLD.scan_file_id IS NOT NULL)  -- скан — один раз
    OR NOT (NEW.status = OLD.status OR (OLD.status = 'approved' AND NEW.status = 'superseded'))) THEN
    RAISE EXCEPTION 'duty schedule % is %: only supersede is allowed', OLD.id, OLD.status USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER "duty_schedules_guard" BEFORE UPDATE ON "duty_schedules" FOR EACH ROW EXECUTE FUNCTION "duty_schedules_guard"();
```

Скан после утверждения («приложить позже», вопрос 8): триггер разрешает поставить `scan_file_id` у утверждённой версии один раз — из NULL в значение.

**Влияние на данные:** семь новых пустых таблиц и функции-триггеры; 0 изменённых и 0 удалённых строк в существующих таблицах. Seed добавляет: строку `permissions` (`duty.manage`), строку `role_permissions` у «Начальника ИБ» (один раз), строку `catalogs` (`duty_absence_kinds`) и 4 значения, 2 смены, 1 шаблон, 2 ключа `app_settings`. Откат на 1.14.0 без отката базы: старый код новых таблиц не читает; `duty.manage` отбрасывается (`collectPermissions` знает только свои коды; «Роли и права» выбирают права по списку кодов); справочник «Виды отсутствия» в «Справочниках» 1.14.0 виден как обычный — безвредно. Проверю так же, как в 1.14.0: код `v1.14.0` в отдельном worktree на базе с новой схемой.

## 3. Модуль и API (backend, `modules/duty`)

- `lib/duty-time.ts` — интервал смены, часы и ночные часы, «сейчас» по `APP_TZ`.
- `duty/generator.ts` — шаблон, фаза, заполнение и перезаполнение (чистые функции).
- `duty/checks.ts` — `checkSchedule` (покрытие, отдых, отсутствия, часы, норма) и подбор замены.
- `duty/service.ts` — серии и версии, назначения, отсутствия, статусы, ознакомление, разница версий.
- `duty/import.ts` и `duty/export-form.ts`, `duty/export-analysis.ts` — Excel.
- `duty/now.ts` — «сейчас на смене / ближайшая» для раздела, дашборда и монитора.
- Маршруты `/duty/*`: `ib.work` на всё; правка, мастер, импорт, статусы, настройки — ещё `duty.manage` (`requireAllPerms`). Справочник смен — в `catalogs` (`settings.manage`).
- Утверждённую версию API не меняет: ★ **409 `SCHEDULE_LOCKED`** (график существует, мешает его состояние; 403 — только про права).

## 4. Интерфейс (frontend, `pages/duty`)

Эталон — макет в `docs/design/duty/`, **его пока нет в репозитории** (вопрос 1). До макета верстаю по спецификации в стиле «Океан»: `DetailPanel`, `Select`, `ChipScroller`, токены. Отклонения от макета перечислю, когда он появится.

- `/duty` — вкладки серий, карточки, сетка с половинами, «Покрытие», «Смен / Часов / Ночных», «Что исправить», «По дням», плашка ознакомления, «Мои дежурства».
- `/duty/new` — мастер: период → ротация → дежурные и порядок (перетаскивание и «выше / ниже») → подписи → предпросмотр 8 дней и итог проверок.
- Экран утверждения: статус, отправка, возврат, отметка с датой и сканом, разница версий, ознакомление, выгрузки.
- Настройки раздела: тексты формы, порог отдыха, ночные часы, полоса на мониторе, шаблоны ротации.
- Меню: «Дежурство SOC» (`ib.work`, без `service`).

## 5. Вопросы владельцу (по умолчанию — ★)

1. **Макет.** `docs/design/duty/` в репозитории нет. ★ Верстаю по спецификации; когда положите скриншоты, сверю и допишу отклонения в план. Если макет нужен до начала сетки, скажите — начну с backend.
2. **`duty.manage` по умолчанию.** ★ Только «Начальник ИБ» (новая установка и шаг seed для существующих). «Супер-администратору» не даю: график — работа отдела, а не настройка портала.
3. **«Смены SOC» в «Справочниках»** правит `settings.manage`, то есть и служебный «Администратор портала». ★ Так и оставляю: время смен — настройка, а не данные банка. Если нужно закрыть от служебного — справочник уйдёт в настройки раздела (`duty.manage`).
4. **Норма часов.** Календарь знает праздники и переносы, но не сокращённые дни. ★ Показываю ориентир: рабочие дни × 8 ч минус 1 ч за рабочий день перед праздником (ТК РТ), с подписью «по календарю, для сменного графика — ориентир». Точная норма при суммированном учёте — фаза 2 вместе с табелем. Если ориентир не нужен — уберу.
5. **Монитор.** ★ Полоса «Дежурный SOC» над слайдами, включается в настройках раздела. Отдельный слайд требует расширить CHECK `monitor_slides.kind`, и 1.14.0 после отката отвечал бы 500 на список слайдов. Слайдом — следующим релизом, когда откат на 1.14.0 станет не нужен.
6. **Скриншот выгрузки в LibreOffice.** На машине разработчика LibreOffice не установлен. Установка — не npm-зависимость, но это скачивание программы. ★ Прошу разрешения поставить LibreOffice (cask) или прислать скриншот самому. Без него — эталонные тесты по ячейкам и сверка в Numbers.
7. **Отсутствие в форме.** ★ Как в задании: заливка отдыха, без отдельной пометки. Если нужна пометка — предложу «О» мелким шрифтом в строке дня.
8. **Скан после утверждения.** ★ Разрешаю приложить скан к утверждённой версии позже, один раз, с записью в журнал. Остальное в утверждённой версии не меняется.
9. **Команды.** ★ Колонка `team` со значением `soc` уже сейчас: графики других команд в фазе 2 не потребуют миграции таблиц, только справочник команд и право на команду.
10. **Цвет отдыха.** ★ Тема 5 с осветлением 60 % — в теме Office по умолчанию это #F8CBAD. Если в утверждённом файле другое осветление, назовите значение — поменяю константу.

## 6. Расхождения задания с кодом

- Справочник смен с атрибутами в механизм `catalog_items` не ложится — отдельная таблица (п. 1).
- Новый вид слайда ломает откат — полоса на мониторе (вопрос 5).
- Норма при сменном графике по календарю считается только ориентировочно (вопрос 4).
- «Ночь на 1-е начинается 31-го в 22:00»: это время принадлежит прошлому месяцу и его графику. Покрытие 22:00–24:00 последнего дня периода даёт следующий график — справка, не ошибка (спецификация, п. 2.3).

## 7. Коммиты (после подтверждения)

1. Справочник смен и модель: миграция, seed (право, грант, смены, виды отсутствия, шаблон, настройки), `lib/duty-time.ts`.
2. API графика и проверки: серии, назначения, отсутствия, `checkSchedule`, подбор замены.
3. Сетка и правка: `/duty`, половины, клавиатура, «По дням», «Что исправить», «Мои дежурства».
4. Мастер и генератор.
5. Импорт Excel.
6. Статусы, версии, разница, ознакомление, скан.
7. Выгрузки: форма и анализ.
8. Карточка на дашборде и полоса на мониторе.
9. Документация: спецификация, concept, CLAUDE.md, руководство, ADR-0054, CHANGELOG, VERSION.
10. Выпуск: verification, предпроверки, сообщение для DevOps.

## 8. Тесты

По списку задания (п. 13):
- **unit:** `duty-time` (12 и 8 ч; 12 и 0 ч; границы 21:59/22:00 и 09:59/10:00 по +05; ночь на 1-е с 22:00 31-го); генератор (4 человека закрывают все сутки, отдых 24/48 ч, 24 ч подряд не бывает, продолжение = непрерывный расчёт, период 21–31); проверки.
- **db:** покрытие и двойная смена блокируют отправку, в том числе прямым запросом; отдых D/D+1 и стык с прошлым графиком; отсутствие блокирует назначение; подбор замены; «Перезаполнить» не трогает ручные; утверждённая версия — 409 и триггер; версия N+1, `superseded`, разница; сброс ознакомления; импорт вымышленной формы (4 человека, 11 дней, старое и исправленное написание, без сопоставления — не применяется); выгрузка-эталон на 11 и 31 день (значения, объединения, ширины, высоты, заливки, диагональ, шрифты, печать); анализ — строка на смену; права (`duty.manage` — 403, без `ib.work` — 403, служебный — 403 и нет в списке дежурных); 409 при одновременной правке.
- **Фикстура импорта** `backend/test/fixtures/duty-form-2026-12.xlsx` генерируется скриптом из вымышленных данных.
- **Откат:** код `v1.14.0` на схеме 1.15.0.
- **e2e:** создать график мастером, поправить ячейку клавиатурой, подобрать замену, отправить, отметить утверждённым со сканом, выгрузить, ознакомиться.
- **Скриншоты:** три экрана и «По дням», обе темы, 1440 и 375 px — `docs/design/duty/screens/`.

## 9. Фаза 2 (не в этом релизе)

- Обмен сменами по заявке дежурного с согласованием.
- Уведомления на почту (сейчас портал писем не отправляет).
- Табель фактически отработанного времени и сверка с нормой при суммированном учёте.
- Выгрузка в PDF файлом.
- Графики других команд: справочник команд, право на команду. Модель готова (`team`), API и экран — нет.
- Слайд «Дежурный SOC» на мониторе вместо полосы (вопрос 5).

## 10. Отклонения при реализации

- Миграция `duty` создаёт **семь** таблиц (`duty_acknowledgements` в первом подсчёте не учтена); в комментарии применённого файла осталось «шесть» — файл не правится (CLAUDE.md, 3.1), верное число — в CHANGELOG и ADR-0054.
- Вторая миграция `duty_file_refs`: `file_active_refs` учитывает скан и исходный файл импорта, иначе фоновая очистка помечала бы их удалёнными через сутки.
- Полоса монитора считается мимо минутного кэша `GET /monitor`: смена 22:00 / 10:00 и выключение в настройках видны сразу.
- Импорт пишет версию черновиком и в той же транзакции переводит в «Утверждён» — так проходят триггеры защиты.
- Справочник смен (`/duty/shift-types`, `settings.manage`) открыт в «Настройках раздела», а не в «Справочниках»: у справочника свои колонки, общий экран справочников их не показывает.
- Макета `docs/design/duty/` нет; экраны свёрстаны по спецификации, скриншоты — `docs/design/duty/screens/`.
