#!/usr/bin/env bash
# Изолированная проверка выбора вложений. Запуск: bash scripts/backup_source_test.sh
# Linux с /proc, Bash, GNU coreutils, findutils, diffutils и tar. Все данные учебные.
set -euo pipefail
umask 077
root="$(cd "$(dirname "$0")/.." && pwd -P)"
tmp="$(mktemp -d /tmp/backup-source-test.XXXXXXXX)"
trap 'rm -rf -- "$tmp"' EXIT
cd "$tmp"
mkdir bin
# Дочерний процесс видит только эти команды и заглушку, без клиента Docker,
# доступа к реальным службам, ключей, настроек установки и внешнего хранилища.
for tool in bash sh awk stat cp mv rm mkdir rmdir id find sha256sum tar gzip cat \
            grep date dirname basename mktemp tr realpath readlink chmod sort \
            sed cut head tail wc touch ln du numfmt; do
  ln -s "$(type -P "$tool")" "bin/$tool"
done

cat > bin/docker <<'MOCK'
#!/usr/bin/env bash
set -euo pipefail
unexpected() {
  printf 'Неизвестный вызов: %s\n' "$*" >> "$BASE/unexpected"
  exit 99
}
case "$*" in
  'compose '*)
    shift
    case "$MODE" in
      production) overlay=prod ;;
      staging) overlay=staging ;;
      local) overlay='' ;;
    esac
    if [[ -n "$overlay" ]]; then
      [[ "$1 $2 $3 $4" == "-f docker-compose.base.yml -f docker-compose.$overlay.yml" ]] || unexpected "$@"
      shift 4
    fi
    case "$*" in
      "ps --all --quiet $SERVICE")
        echo ps >> "$BASE/trace"
        if [[ "$CONTAINER" == container-replaced ]] && grep -Fxq blue_uploads "$BASE/trace"; then
          echo replaced >> "$BASE/trace"
          echo container-green
        else
          cat "$BASE/ids"
        fi ;;
      'exec -T db psql '*)
        # Диалог с backup_dump_snapshot, без настоящей БД.
        while IFS= read -r line; do
          case "$line" in
            'SELECT pg_export_snapshot();') echo 000A-000B-1 ;;
            'SELECT '*count*) echo '1|2|3' ;;
            '\q') break ;;
          esac
        done ;;
      'exec -T db pg_dump '*)
        [[ "$*" == *'--snapshot=000A-000B-1'* ]] || unexpected "$@"
        echo 'учебная база' ;;
      'exec -T db pg_restore --list') grep -Fxq 'учебная база' ;;
      *) unexpected "$@" ;;
    esac ;;
  'inspect --format '*)
    [[ "${!#}" == "$CONTAINER" ]] || unexpected "$@"
    echo inspect >> "$BASE/trace"
    cat "$BASE/inspect" ;;
  'volume ls '*)
    # Первый глобальный том принадлежит другой установке.
    echo global >> "$BASE/trace"
    printf '%s\n' foreign_uploads blue_uploads green_uploads ;;
  "run --rm --network none --volumes-from $CONTAINER:ro alpine:3.20 tar czf - -C /app/uploads .")
    # Моделируем --volumes-from: read-only источник задаёт контейнер,
    # а не первый похожий том. Переданные команды не исполняем.
    case "$CONTAINER" in
      container-blue|container-replaced) volume=blue_uploads ;;
      container-green|container-specific) volume=green_uploads ;;
      container-interrupted)
        echo interrupted >> "$BASE/trace"
        printf 'незавершённый архив'
        exit 42 ;;
      *) unexpected "$@" ;;
    esac
    echo "$volume" >> "$BASE/trace"
    tar czf - -C "$BASE/$volume" . ;;
  *) unexpected "$@" ;;
esac
MOCK
chmod +x bin/docker

scenario() (
  local name=$1 mode=$2 expected=$3 code=0
  local base="$tmp/$name" service=backend container="container-$name"
  if [[ "$mode" == local ]]; then service=go-backend; fi
  mkdir -p "$base"/{scripts,archive,work}
  cd "$base"
  cp "$root/scripts/backup.sh" "$root/scripts/backup-snapshot.sh" scripts/
  printf 'бланк\n' > archive/blank.txt
  for source in foreign_uploads blue_uploads green_uploads uploads 'bind/uploads'; do
    mkdir -p "$source/sub"
    printf '%s\n' "$source" > "$source/marker.txt"
    printf '%s\n' "$source" > "$source/sub/документ с пробелами"
  done
  cat > .env <<ENV
BACKUP_DIR=$base/backups
BACKUP_OPERATOR_GROUP=''
BACKUP_UPLOADS_MODE=daily
BACKUP_ALLOW_UNENCRYPTED=yes
ARCHIVE_HOST_PATH=./archive
ENV
  : > trace
  printf '%s\n' "$container" > ids
  printf 'workdir\t"/app"\n' > inspect
  if [[ "$name" == wrong_path ]]; then
    printf 'path\t"UPLOAD_PATH=/app/files"\n' >> inspect
  elif [[ "$mode" != local ]]; then
    printf 'path\t"UPLOAD_PATH=/app/uploads"\n' >> inspect
  fi
  mount_row() {
    printf 'mount\t"%s"\t"%s"\t"%s"\n' "$@" >> inspect
  }
  case "$name" in
    blue|green) mount_row /app/uploads volume "${name}_uploads" ;;
    replaced|interrupted) mount_row /app/uploads volume blue_uploads ;;
    bind)
      printf 'UPLOAD_HOST_PATH=%s/bind/uploads\n' "$base" >> .env
      mount_row /app/uploads bind "$base/bind/uploads" ;;
    app|relative|specific)
      mount_row /app bind "$base"
      if [[ "$name" == relative ]]; then printf 'path\t"UPLOAD_PATH=./uploads"\n' >> inspect; fi
      if [[ "$name" == specific ]]; then mount_row /app/uploads volume green_uploads; fi ;;
    wrong_parent) mount_row /app bind "$base/bind" ;;
    absent) : > ids ;;
    multiple) echo another-container >> ids ;;
    missing) mount_row /app/archive bind "$base/archive" ;;
    mismatch) mount_row /app/other volume blue_uploads ;;
    wrong_path) mount_row /app/uploads bind "$base/uploads" ;;
    wrong_bind)
      printf 'UPLOAD_HOST_PATH=%s/uploads\n' "$base" >> .env
      mount_row /app/uploads bind "$base/bind/uploads" ;;
    duplicate)
      mount_row /app/uploads volume blue_uploads
      mount_row /app/uploads volume foreign_uploads ;;
    nested)
      mount_row /app/uploads volume green_uploads
      mount_row /app/uploads/sub volume foreign_uploads ;;
    unsupported) mount_row /app/uploads tmpfs transient ;;
    missing_dir) mount_row /app/uploads bind "$base/missing/uploads" ;;
    *) exit 2 ;;
  esac

  env -i PATH="$tmp/bin" HOME="$base" TMPDIR="$base/work" LC_ALL=C.UTF-8 \
    BASE="$base" SERVICE="$service" MODE="$mode" CONTAINER="$container" \
    DOCKER_HOST="unix://$base/absent.sock" bash scripts/backup.sh "$mode" fixture \
    </dev/null > output 2>&1 || code=$?

  fail() {
    echo "Ошибка сценария $name ($code): $1" >&2
    cat output trace >&2
    if [[ -f unexpected ]]; then cat unexpected >&2; fi
    exit 1
  }
  [[ ! -e unexpected ]] || fail 'неожиданная команда вместо проверки источника'
  grep -Fxq ps trace || fail 'нет проверки выбранной установки'
  if grep -Fxq global trace; then fail 'запрошен общий список томов'; fi
  if [[ "$name" != absent && "$name" != multiple ]]; then
    grep -Fxq inspect trace || fail 'нет проверки контейнера'
  fi
  if [[ "$expected" == reject ]]; then
    [[ "$code" != 0 ]] || fail 'при неизвестном источнике объявлен успех'
    grep -Eq '"result": *"failed"' backups/status.json || fail 'нет отметки об отказе'
    [[ -z "$(find backups/{daily,weekly,monthly} -mindepth 1 -print -quit)" ]] || fail 'опубликована частичная копия'
    case "$name" in
      replaced) grep -Fxq replaced trace || fail 'не проверена смена контейнера после упаковки' ;;
      interrupted) grep -Fxq interrupted trace || fail 'не проверен обрыв записи архива' ;;
      *) if grep -q '_uploads$' trace; then fail 'начато чтение неподтверждённого тома'; fi ;;
    esac
  else
    [[ "$code" == 0 ]] || fail 'создание копии'
    grep -Eq '"result": *"success"' backups/status.json || fail 'нет отметки об успехе'
    shopt -s nullglob
    local archives=(backups/daily/buro-uploads-*.tar.gz)
    [[ "${#archives[@]}" == 1 ]] || fail 'ожидался один архив вложений'
    mkdir extracted
    tar xzf "${archives[0]}" -C extracted
    diff -r --no-dereference "$expected" extracted || fail 'вложены чужие или лишние файлы'
  fi
  printf 'OK %s\n' "$name"
)

scenario blue staging blue_uploads
scenario green production green_uploads
scenario bind production bind/uploads
scenario app local uploads
scenario relative local uploads
scenario specific local green_uploads
scenario wrong_parent local reject
for test_case in absent multiple missing mismatch wrong_path wrong_bind duplicate nested unsupported missing_dir replaced interrupted; do
  scenario "$test_case" staging reject
done
