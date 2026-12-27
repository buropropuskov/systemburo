#!/usr/bin/env bash
# Восстановление системы из резервной копии.
#
#   ./scripts/restore.sh [local|staging|production] <файл выгрузки базы> [архив вложений] [архив бланков]
#
# Операция необратима: текущее содержимое базы заменяется содержимым копии.
# Поэтому она требует явного подтверждения и выполняется при остановленном
# прикладном сервере, под режимом технических работ - чтобы пользователи видели
# объяснение, а не ошибки.
#
# Переданные файловые архивы заменяют весь соответствующий набор (нужен python3).
# Порядок обратный снятию: сначала база, потом файлы. Проверка счётчиков идёт до
# запуска приложения: пустая база обнаруживается до того, как в неё начнут писать.
#
# Зашифрованные копии (.age) расшифровываются закрытым ключом, путь к которому
# передаётся в AGE_IDENTITY. На сервере этот ключ не хранится - его приносит
# оператор на время восстановления.
set -euo pipefail
umask 077

ENVIRONMENT="${1:-}"
DB_ARCHIVE="${2:-}"
UPLOADS_ARCHIVE="${3:-}"
BLANKS_ARCHIVE="${4:-}"
cd "$(dirname "$0")/.."

usage() {
  cat >&2 <<'EOF'
Использование:
  ./scripts/restore.sh [local|staging|production] <файл выгрузки базы> [архив вложений] [архив бланков]

Переменные окружения:
  CONFIRM=yes       пропустить запрос подтверждения (для неинтерактивного запуска)
  AGE_IDENTITY=путь закрытый ключ age, если копия зашифрована
  RESTORE_STATE_DIR=путь отдельный закрытый каталог состояния этого контура
  RESTORE_SOURCE=current подтверждён доступ к исходной БД или к журналу текущего повтора
  RESTORE_SOURCE=independent полный комплект с отметкой и отдельный журнал
EOF
}

case "$ENVIRONMENT" in
  local)      COMPOSE=(docker compose) ;;
  staging)    COMPOSE=(docker compose -f docker-compose.base.yml -f docker-compose.staging.yml) ;;
  production) COMPOSE=(docker compose -f docker-compose.base.yml -f docker-compose.prod.yml) ;;
  *) usage; exit 1 ;;
esac
SERVICES=(backend frontend nginx)
SERVER=(backend ./server)
if [ "$ENVIRONMENT" = local ]; then
  SERVICES=(go-backend frontend)
  SERVER=(go-backend go run ./cmd/server)
fi

if [ -z "$DB_ARCHIVE" ] || [ ! -f "$DB_ARCHIVE" ]; then
  echo "Файл выгрузки базы не найден: ${DB_ARCHIVE:-не указан}" >&2
  usage
  exit 1
fi

if [ ! -f .env ]; then
  echo "Файл параметров .env не найден в $(pwd)" >&2
  exit 1
fi
set -a; . ./.env; set +a
DB_NAME="${DB_NAME:-auto_registry}"
DB_USER="${DB_USER:-postgres}"
AGE_IDENTITY="${AGE_IDENTITY:-}"
if [[ "${RESTORE_SOURCE:-}" != current && "${RESTORE_SOURCE:-}" != independent ]]; then
  echo 'Укажите источник журнала: RESTORE_SOURCE=current или RESTORE_SOURCE=independent.' >&2
  exit 1
fi
if [[ "${RESTORE_STATE_DIR:-}" != /* || ! -d "$RESTORE_STATE_DIR" || -L "$RESTORE_STATE_DIR" ||
      ! -O "$RESTORE_STATE_DIR" || "$(stat -c %a -- "$RESTORE_STATE_DIR")" != 700 ]]; then
  echo 'RESTORE_STATE_DIR должен быть отдельным абсолютным каталогом текущего оператора с правами 700.' >&2
  exit 1
fi
exec 9>"$RESTORE_STATE_DIR/restore.lock"
flock -n 9 || { echo 'В этом контуре уже выполняется восстановление.' >&2; exit 1; }
if [[ -e "$RESTORE_STATE_DIR/files.pending" || -L "$RESTORE_STATE_DIR/files.pending" ]]; then
  echo 'Предыдущее переключение файлов не завершено. Проверьте оба каталога и отметку files.pending до повторного запуска.' >&2
  exit 1
fi
JOURNAL_DIR="$RESTORE_STATE_DIR/pending"
JOURNAL_FILE="$JOURNAL_DIR/destruction-log.csv"

echo "Контур:        $ENVIRONMENT"
echo "База данных:   $DB_NAME"
echo "Выгрузка базы: $DB_ARCHIVE"
echo "Архив файлов:  ${UPLOADS_ARCHIVE:-не указан, файлы останутся текущими}"
echo "Архив бланков: ${BLANKS_ARCHIVE:-не указан}"
echo
echo "Текущее содержимое базы будет заменено. Отменить это нельзя."
if [[ -n "$UPLOADS_ARCHIVE$BLANKS_ARCHIVE" ]]; then
  if ! python3 -I -c 'import sys; sys.exit(sys.version_info < (3, 8))' 2>/dev/null; then
    echo 'Для проверки файловых архивов требуется Python 3.8 или новее на сервере восстановления.' >&2
    exit 1
  fi
  . ./scripts/restore-files.sh
  echo "Переданные архивы заменят соответствующие каталоги целиком. Более поздние файлы в них не останутся."
fi

if [ "${CONFIRM:-}" != "yes" ]; then
  printf 'Введите ВОССТАНОВИТЬ для продолжения: '
  read -r answer
  if [ "$answer" != "ВОССТАНОВИТЬ" ]; then
    echo "Отменено." >&2
    exit 1
  fi
fi

# Восстановление идёт минутами, и без отсчёта непонятно, работает оно или зависло.
# Шаги нумеруются, у каждого печатается время выполнения.
STEP_NO=0
# Оба файловых архива необязательны. Сброс входов обязателен при замене БД.
STEP_TOTAL=8
[ -z "$UPLOADS_ARCHIVE" ] || STEP_TOTAL=$((STEP_TOTAL + 1))
[ -z "$BLANKS_ARCHIVE" ] || STEP_TOTAL=$((STEP_TOTAL + 1))
STEP_STARTED=0
step() {
  if [ "$STEP_STARTED" -ne 0 ]; then
    echo "      готово за $(( $(date +%s) - STEP_STARTED )) с"
  fi
  STEP_NO=$(( STEP_NO + 1 ))
  STEP_STARTED=$(date +%s)
  echo
  echo "[$STEP_NO/$STEP_TOTAL] $1"
}

WORK_DIR="$(mktemp -d)"
JOURNAL_STAGING=""
cleanup() {
  if declare -F finish_restore_files >/dev/null; then
    finish_restore_files rollback || echo 'Не удалось вернуть файлы. Не запускайте службы до ручной проверки каталогов.' >&2
  fi
  rm -rf "$WORK_DIR"
  if [ -n "$JOURNAL_STAGING" ]; then rm -rf "$JOURNAL_STAGING"; fi
  if [[ "$RESTORE_SOURCE" == current && -f "$JOURNAL_FILE" ]]; then
    printf 'Сохранённый журнал уничтожения: %s\n' "$JOURNAL_FILE" >&2
  fi
}
trap cleanup EXIT

# Прерваться посреди восстановления - худший исход: службы остановлены, режим
# технических работ включён, и без подсказки человек остаётся с выключенной
# системой. Поднимать её автоматически нельзя (база может быть неполной), поэтому
# печатаем точные команды.
on_failure() {
  echo >&2
  echo "ВОССТАНОВЛЕНИЕ ПРЕРВАНО." >&2
  echo "До проверки восстановленной базы и журнала не запускайте службы вручную." >&2
  echo "Устраните причину и повторите восстановление с тем же дампом и каталогом состояния." >&2
}
trap on_failure ERR

# Расшифровка. Отдельным шагом, чтобы дальше работать с обычным файлом независимо
# от того, была копия зашифрована или нет.
decrypt_if_needed() {
  local src="$1" out="$2"
  case "$src" in
    *.age)
      if [ -z "$AGE_IDENTITY" ]; then
        echo "Копия зашифрована, но AGE_IDENTITY не задан" >&2
        exit 1
      fi
      if command -v age >/dev/null 2>&1; then
        age -d -i "$AGE_IDENTITY" -o "$out" "$src"
      else
        docker run --rm -i -v "$(realpath "$AGE_IDENTITY")":/key:ro alpine:3.20 sh -c \
          'apk add --no-cache -q age && age -d -i /key' < "$src" > "$out"
      fi
      ;;
    *) cp "$src" "$out" ;;
  esac
}

original_files=("$DB_ARCHIVE" "$UPLOADS_ARCHIVE" "$BLANKS_ARCHIVE")
if [[ "$RESTORE_SOURCE" == independent ]]; then
  CHECKPOINT="${DB_ARCHIVE%/*}/checkpoint-${DB_ARCHIVE##*/}"
  if [[ "$DB_ARCHIVE" != */* ]]; then CHECKPOINT="checkpoint-$DB_ARCHIVE"; fi
  if [[ ! -s "$CHECKPOINT" || ! -f "$UPLOADS_ARCHIVE" || ! -f "$BLANKS_ARCHIVE" ]]; then
    echo 'Для независимого восстановления нужны база, вложения, бланки и отметка комплекта.' >&2
    exit 1
  fi
  for component in DB_ARCHIVE UPLOADS_ARCHIVE BLANKS_ARCHIVE; do
    original="${!component}"
    staged="$WORK_DIR/$component-${original##*/}"
    cp -- "$original" "$staged"
    printf -v "$component" '%s' "$staged"
  done
fi

decrypt_if_needed "$DB_ARCHIVE" "${WORK_DIR}/db.dump"
if [ -n "$UPLOADS_ARCHIVE" ]; then
  decrypt_if_needed "$UPLOADS_ARCHIVE" "${WORK_DIR}/uploads.tar.gz"
  prepare_restore_files uploads
fi

if [ -n "$BLANKS_ARCHIVE" ]; then
  decrypt_if_needed "$BLANKS_ARCHIVE" "${WORK_DIR}/blanks.tar.gz"
  prepare_restore_files blanks
fi

if [[ "$RESTORE_SOURCE" == independent ]]; then
  db_digest="$(sha256sum < "$DB_ARCHIVE")"
  uploads_digest="$(sha256sum < "$UPLOADS_ARCHIVE")"
  blanks_digest="$(sha256sum < "$BLANKS_ARCHIVE")"
  "${COMPOSE[@]}" run --rm --no-deps -T \
    -e DESTRUCTION_JOURNAL_RECOVERY_DSN -e DESTRUCTION_JOURNAL_INSTALLATION -e DESTRUCTION_JOURNAL_KEY \
    "${SERVER[@]}" destruction restore-journal-export "$(cat "$CHECKPOINT")" \
    "${db_digest%% *}" "${uploads_digest%% *}" "${blanks_digest%% *}" > "$WORK_DIR/independent-journal.csv"
  JOURNAL_FILE="$WORK_DIR/independent-journal.csv"
fi

step "Включаю режим технических работ"
# Пользователи должны видеть объяснение, а не ошибки подключения. Ключи те же,
# что использует служба режима работ; снимается он scripts/maintenance-off.sh.
# Сбой здесь не отменяет восстановление, но и не проглатывается молча: оператор
# должен знать, что люди увидят ошибки вместо объяснения.
if ! "${COMPOSE[@]}" exec -T db sh -c 'psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"' <<'SQL'
INSERT INTO system_settings (key, value, type) VALUES
  ('maintenance.enabled', 'true', 'bool'),
  ('maintenance.message', 'Идёт восстановление данных из резервной копии', 'string')
ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value;
SQL
then
  echo "ПРЕДУПРЕЖДЕНИЕ: режим технических работ включить не удалось, пользователи увидят ошибки" >&2
fi

step "Останавливаю прикладной сервер"
"${COMPOSE[@]}" stop "${SERVICES[@]}"

step "Восстанавливаю базу данных"

# База пересоздаётся целиком, а не чистится ключом --clean. Причина: журналы
# запросов и обращений к персональным данным разбиты на разделы по датам, а снять
# ключ с раздела нельзя - он унаследован от родительской таблицы. На такой базе
# --clean выдаёт по ошибке на каждый раздел (их десятки) и возвращает ненулевой код,
# из-за чего восстановление обрывается на полпути, оставив систему выключенной.
"${COMPOSE[@]}" exec -T db psql -U "$DB_USER" -d postgres -v ON_ERROR_STOP=1 \
  -c "SELECT pg_terminate_backend(pid) FROM pg_stat_activity
      WHERE datname = '${DB_NAME}' AND pid <> pg_backend_pid();" >/dev/null

# Журнал из дампа старше уничтожений, совершённых после снятия копии.
# Экспорт выполняется после остановки приложения и до удаления текущей базы.
JOURNAL_COLUMNS='id, entity_type, entity_id, action, basis, application_number, subject_anchors, rows, files, actor_id, actor_note, created_at, replays, replayed_at'
archive_hash="$(sha256sum < "${WORK_DIR}/db.dump")"
restore_id="$(printf '%s\n' "$(pwd -P)" "$ENVIRONMENT" "$DB_NAME" "$archive_hash")"
if [[ "$RESTORE_SOURCE" == independent ]]; then
  echo '== Использую подтверждённые записи независимого журнала'
elif [ -e "$JOURNAL_DIR" ]; then
  if [[ ! -f "$JOURNAL_FILE" || ! -f "$JOURNAL_DIR/restore-id" ||
        "$(cat "$JOURNAL_DIR/restore-id")" != "$restore_id" ]]; then
    echo 'Сохранённый журнал относится к другой операции или повреждён.' >&2
    exit 1
  fi
  (cd "$JOURNAL_DIR" && sha256sum -c --status journal.sha256)
  echo '== Использую журнал, сохранённый до первой замены базы'
else
  echo "== Сохраняю актуальный журнал уничтожения"
  JOURNAL_STAGING="$(mktemp -d "$RESTORE_STATE_DIR/.capture.XXXXXXXX")"
  "${COMPOSE[@]}" exec -T db psql -X -U "$DB_USER" -d "$DB_NAME" -v ON_ERROR_STOP=1 \
    -c "COPY (SELECT ${JOURNAL_COLUMNS} FROM public.destruction_log ORDER BY id) TO STDOUT WITH (FORMAT csv)" \
    > "$JOURNAL_STAGING/destruction-log.csv"
  printf '%s\n' "$restore_id" > "$JOURNAL_STAGING/restore-id"
  (cd "$JOURNAL_STAGING" && sha256sum destruction-log.csv > journal.sha256)
  mv -T -- "$JOURNAL_STAGING" "$JOURNAL_DIR"
  JOURNAL_STAGING=""
fi
"${COMPOSE[@]}" exec -T db psql -U "$DB_USER" -d postgres -v ON_ERROR_STOP=1 \
  -c "DROP DATABASE IF EXISTS ${DB_NAME};" -c "CREATE DATABASE ${DB_NAME};" >/dev/null
# pv рисует полосу по объёму выгрузки. Его отсутствие не повод ставить пакет на
# рабочий сервер - тогда идёт обычный отсчёт времени шага.
if command -v pv >/dev/null 2>&1; then
  pv "${WORK_DIR}/db.dump" | "${COMPOSE[@]}" exec -T db \
    pg_restore -U "$DB_USER" -d "$DB_NAME" --no-owner
else
  echo "      идёт восстановление, обычно занимает минуту-две..."
  "${COMPOSE[@]}" exec -T db pg_restore -U "$DB_USER" -d "$DB_NAME" --no-owner \
    < "${WORK_DIR}/db.dump"
fi

if [ -n "$UPLOADS_ARCHIVE" ]; then
  step "Восстанавливаю загруженные файлы"
  switch_restore_files uploads
fi
if [ -n "$BLANKS_ARCHIVE" ]; then
  step "Восстанавливаю архив бланков"
  switch_restore_files blanks
fi

step "Проверяю восстановленное до запуска приложения"
# Сырую таблицу psql оператор читает плохо: подписи по-английски, рамки, лишние
# строки. Берём только числа и печатаем их словами.
COUNTS="$("${COMPOSE[@]}" exec -T db psql -U "$DB_USER" -d "$DB_NAME" -At -F' ' -c \
  "SELECT (SELECT count(*) FROM users), (SELECT count(*) FROM applications),
          (SELECT count(*) FROM system_tables);" | tr -d '\r')"
echo "   Учётные записи:  $(echo "$COUNTS" | awk '{print $1}')"
echo "   Заявки:          $(echo "$COUNTS" | awk '{print $2}')"
echo "   Таблицы постов:  $(echo "$COUNTS" | awk '{print $3}')"

step "Применяю уничтожения заново по журналу"
echo "== Объединяю восстановленный и актуальный журналы"
"${COMPOSE[@]}" exec -T db psql -X -U "$DB_USER" -d "$DB_NAME" -v ON_ERROR_STOP=1 \
  -c 'BEGIN' \
  -c 'CREATE TEMP TABLE current_destruction_log (LIKE public.destruction_log) ON COMMIT DROP' \
  -c "\\copy current_destruction_log (${JOURNAL_COLUMNS}) FROM STDIN WITH (FORMAT csv)" \
  -c "DO \$journal\$
      BEGIN
        IF EXISTS (
          SELECT 1 FROM current_destruction_log live
          JOIN public.destruction_log saved USING (id)
          WHERE (to_jsonb(live) - 'replays' - 'replayed_at')
                IS DISTINCT FROM (to_jsonb(saved) - 'replays' - 'replayed_at')
        ) THEN
          RAISE EXCEPTION 'Идентификаторы записей журнала совпали, но содержимое различается';
        END IF;
      END \$journal\$" \
  -c "INSERT INTO public.destruction_log (${JOURNAL_COLUMNS})
      SELECT ${JOURNAL_COLUMNS} FROM current_destruction_log
      ON CONFLICT (id) DO UPDATE SET
        replays = GREATEST(destruction_log.replays, EXCLUDED.replays),
        replayed_at = GREATEST(destruction_log.replayed_at, EXCLUDED.replayed_at)" \
  -c "SELECT setval(pg_get_serial_sequence('public.destruction_log', 'id'),
      GREATEST((SELECT max(id) FROM public.destruction_log),
               nextval(pg_get_serial_sequence('public.destruction_log', 'id'))))" \
  -c 'COMMIT' < "$JOURNAL_FILE" >/dev/null
if [[ -n "$UPLOADS_ARCHIVE$BLANKS_ARCHIVE" ]]; then
  # До повтора уничтожений убираем временные данные. После него нельзя
  # возвращать старый набор и тем самым отменять выполненные решения.
  finish_restore_files commit
fi
# Копия, снятая до уничтожения, возвращает и то, что оператор обязан был уничтожить.
# Закон допускает держать копии ограниченный срок при условии, что после
# восстановления удаления применяются заново, - здесь это условие и исполняется.
#
# Шаг стоит ЗДЕСЬ, до запуска системы, а не отдельной командой, о которой надо
# помнить: восстанавливают в спешке, и такой шаг пропускают первым. Пока приложение
# остановлено, команда идёт разовым контейнером - тем же приёмом, что миграции.
#
# Код возврата снимается явно, а не оставляется set -e: у команды их три (0 - снято
# или снимать было нечего, 1 - сбой, 3 - вернулось то, что автоматически не снять), и
# каждый требует своего. Сбой ниже поднимается обратно общему обработчику, так что
# || здесь ничего не проглатывает.
REPLAY_CODE=0
"${COMPOSE[@]}" run --rm -T "${SERVER[@]}" destruction replay -apply || REPLAY_CODE=$?

if [ "$REPLAY_CODE" -ne 0 ] && [ "$REPLAY_CODE" -ne 3 ]; then
  echo >&2
  echo "Повторное применение уничтожений завершилось с ошибкой (код ${REPLAY_CODE})." >&2
  on_failure
  exit "$REPLAY_CODE"
fi

# Код 3 допускает ручной запуск после сверки журнала, поэтому и в этом
# случае сначала закрываем доступ по состоянию на момент старого снимка.
# Для восстановления старой БД используйте текущую версию приложения.
step "Завершаю прежние входы и снимаю доверие к устройствам"
"${COMPOSE[@]}" exec -T db psql -X -q -U "$DB_USER" -d "$DB_NAME" -v ON_ERROR_STOP=1 -v VERBOSITY=terse <<'RESET_SQL'
BEGIN;
SET LOCAL search_path = pg_catalog, pg_temp;
CREATE TEMP TABLE restore_access (
  owner_id bigint NOT NULL, had_session boolean NOT NULL,
  had_personal boolean NOT NULL, had_push boolean NOT NULL
) ON COMMIT DROP;
DO $reset$
BEGIN
  IF to_regclass('public.notifications') IS NULL THEN
    RAISE EXCEPTION 'В копии нет таблицы уведомлений. Запуск системы остановлен.';
  END IF;
  -- Штатное поле модели Notification нужно до первого запуска AutoMigrate.
  ALTER TABLE public.notifications ADD COLUMN IF NOT EXISTS projection_ref jsonb;

  -- У прежних версий могли быть только refresh-токены. В новых версиях
  -- используем оба срока сеанса, как liveSessionTokens в auth_session.go.
  IF to_regclass('public.refresh_tokens') IS NOT NULL THEN
    IF to_regclass('public.auth_sessions') IS NOT NULL THEN
      INSERT INTO restore_access
      SELECT s.user_id, true, bool_or(s.is_personal), false
      FROM public.auth_sessions s
      WHERE s.expires_at > now() AND (s.is_personal OR
        s.last_activity_at + (s.idle_minutes::bigint + s.grace_minutes) * interval '1 minute' > now())
        AND EXISTS (SELECT 1 FROM public.refresh_tokens r
          WHERE r.user_id = s.user_id AND r.family_id = s.family_id
            AND NOT r.is_revoked AND r.expires_at > now())
      GROUP BY s.user_id;
    ELSE
      INSERT INTO restore_access
      SELECT DISTINCT user_id, true, false, false FROM public.refresh_tokens
      WHERE user_id IS NOT NULL AND NOT is_revoked AND expires_at > now();
    END IF;
  END IF;

  IF to_regclass('public.user_devices') IS NOT NULL THEN
    INSERT INTO restore_access
    SELECT user_id, false, bool_or(is_personal), bool_or(push_enabled)
    FROM public.user_devices WHERE revoked_at IS NULL AND (is_personal OR push_enabled)
    GROUP BY user_id;
  END IF;
  IF to_regclass('public.push_subscriptions') IS NOT NULL THEN
    IF EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'public.push_subscriptions'::regclass
               AND attname = 'device_id' AND attnum > 0 AND NOT attisdropped) THEN
      -- Между миграцией и первым входом устройство ещё не привязано.
      -- Подписки после явного отключения или прежнего сброса сюда не входят.
      INSERT INTO restore_access
      SELECT DISTINCT user_id, false, false, true FROM public.push_subscriptions
      WHERE user_id IS NOT NULL AND device_id IS NULL AND coalesce(binding_version, '') = '';
    ELSE
      INSERT INTO restore_access
      SELECT DISTINCT user_id, false, false, true FROM public.push_subscriptions
      WHERE user_id IS NOT NULL;
    END IF;
  END IF;

  -- Одно событие на владельца только в ленту. Нет рассылки по адресам
  -- из копии. В уведомление не попадают ключи, названия и число устройств.
  INSERT INTO public.notifications (user_id, type, title, message, projection_ref, is_read, created_at)
  SELECT a.owner_id, 'device_access_reset', 'Система восстановлена из резервной копии',
    'Проверьте настройки устройств и уведомлений',
    jsonb_build_object('v', 1, 'type', 'device_access_reset', 'facts',
      jsonb_build_object('had_session', bool_or(a.had_session),
                         'had_personal', bool_or(a.had_personal),
                         'had_push', bool_or(a.had_push))), false, now()
  FROM restore_access a JOIN public.users u ON u.id = a.owner_id
  GROUP BY a.owner_id;

  IF to_regclass('public.refresh_tokens') IS NOT NULL THEN
    UPDATE public.refresh_tokens SET is_revoked = true, revoked_at = now()
    WHERE is_revoked IS NOT TRUE;
  END IF;
  IF to_regclass('public.auth_sessions') IS NOT NULL THEN
    DELETE FROM public.auth_sessions;
  END IF;
  -- Восстановленная копия не подтверждает текущего владельца браузера.
  -- Сохраняем историю лимита отправки, но не разрешаем использовать старое письмо.
  IF to_regclass('public.login_code_challenges') IS NOT NULL THEN
    UPDATE public.login_code_challenges SET used_at = now() WHERE used_at IS NULL;
  END IF;
  IF to_regclass('public.user_devices') IS NOT NULL THEN
    UPDATE public.user_devices SET is_personal = false,
      show_details_after_logout = false, trusted_until = NULL;
    IF EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'public.user_devices'::regclass
               AND attname IN ('login_code_verified_at', 'login_code_valid_until')
               AND attnum > 0 AND NOT attisdropped) THEN
      UPDATE public.user_devices SET login_code_verified_at = NULL, login_code_valid_until = NULL;
    END IF;
  END IF;
  IF to_regclass('public.browser_devices') IS NOT NULL THEN
    UPDATE public.browser_devices SET binding_version = gen_random_uuid()::text;
  END IF;
  -- Без device_id вход сам по себе не активирует старый адрес. Отличаем
  -- такие записи от подписок до появления устройств с пустой версией.
  -- В старых схемах паузу установит InitializeDeviceBindings до доставки.
  IF EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = to_regclass('public.push_subscriptions')
             AND attname = 'paused' AND attnum > 0 AND NOT attisdropped) THEN
    -- У старой подписки оставляем возможность первой привязки при совпадении
    -- владельца и ключей после входа. У остальных сохраняем явный признак сброса.
    UPDATE public.push_subscriptions SET paused = true, device_id = NULL,
      binding_version = CASE WHEN device_id IS NULL AND coalesce(binding_version, '') = ''
                             THEN '' ELSE 'restore' END,
      family_id = NULL;
  ELSIF EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = to_regclass('public.push_subscriptions')
                AND attname = 'device_id' AND attnum > 0 AND NOT attisdropped) THEN
    -- Частичная миграция: InitializeDeviceBindings ставит на паузу только
    -- подписки без привязки. Оставлять здесь старые привязки нельзя.
    RAISE EXCEPTION 'Неполная схема подписок устройств. Запуск системы остановлен.';
  END IF;
END
$reset$;
COMMIT;
RESET_SQL

# Код 3 означает: из копии вернулись данные, которые обязаны были остаться
# уничтоженными, а снять их сам проход не может (снос организации идёт только по
# проверенному пакету выгрузки). Напечатать про это предупреждение и тут же открыть
# систему пользователям нельзя - строку в длинном выводе прочитают не всегда, а
# восстанавливают в спешке. Поэтому остановка: система остаётся выключенной под
# режимом технических работ, пока человек не снимет эти данные.
#
# Второго прогона восстановления после этого не нужно: снятая руками организация
# перестаёт находиться, и проход про неё замолчит сам.
if [ "$REPLAY_CODE" -eq 3 ]; then
  echo >&2
  echo "ВОССТАНОВЛЕНИЕ ОСТАНОВЛЕНО: часть уничтожений автоматически не повторяется." >&2
  echo "Из копии вернулись данные, которые должны были остаться уничтоженными - строки" >&2
  echo "с пометкой ТРЕБУЕТ РУК выше. Система НЕ запущена и остаётся в режиме" >&2
  echo "технических работ: пользователи этих данных не увидят." >&2
  echo >&2
  echo "Снимите их (порядок напечатан рядом с каждой строкой), проверьте:" >&2
  echo "  ${COMPOSE[*]} run --rm backend ./server destruction replay" >&2
  echo "и поднимите систему:" >&2
  echo "  ${COMPOSE[*]} start backend frontend nginx" >&2
  echo "  bash scripts/maintenance-off.sh ${ENVIRONMENT}" >&2
  # Свой текст вместо общего on_failure: тот советует проверить состояние базы, а база
  # здесь как раз в порядке - разбираться надо не с ней.
  trap - ERR
  exit 1
fi

step "Запускаю систему"
# start, а не up: up обращается к реестру образов, где нужна авторизация, и
# восстановление падало бы на последнем шаге, оставив систему выключенной.
"${COMPOSE[@]}" start "${SERVICES[@]}"

step "Снимаю режим технических работ"
bash scripts/maintenance-off.sh "$ENVIRONMENT" >/dev/null
if [[ "$RESTORE_SOURCE" == current ]]; then
  rm -- "$JOURNAL_FILE" "$JOURNAL_DIR/restore-id" "$JOURNAL_DIR/journal.sha256"
  rmdir -- "$JOURNAL_DIR"
fi

echo "      готово за $(( $(date +%s) - STEP_STARTED )) с"
echo
echo "Восстановление завершено. Проверьте вход в систему и открытие заявки."
echo "Если числа выше отличаются от ожидаемых, повторите восстановление из другой копии."
