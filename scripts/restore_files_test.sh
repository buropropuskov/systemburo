#!/usr/bin/env bash
# Запуск в одноразовой Linux-среде: bash scripts/restore_files_test.sh
# Проверяем файловую часть реального local-сценария под временным корнем.
# Из окружения установки ничего не берём. Вместо БД и служб — запись команд.
set -euo pipefail
umask 077
root="$(cd "$(dirname "$0")/.." && pwd -P)"
tmp="$(mktemp -d /tmp/restore-files-test.XXXXXXXX)"
trap 'rm -rf -- "$tmp"' EXIT
cd "$tmp"
mkdir bin fixtures

# В PATH дочернего процесса нет настоящих docker, psql и pg_restore.
for tool in bash sh python3 awk stat cp rm mkdir rmdir chown id find sha256sum tar gzip \
            cat grep date dirname basename flock mktemp tr realpath readlink chmod sort \
            sed cut head tail wc touch cmp diff; do
  ln -s "$(type -P "$tool")" "bin/$tool"
done
real_mv="$(type -P mv)"
cat > bin/docker <<'MOCK'
#!/usr/bin/env bash
set -euo pipefail
case "$*" in
  *' db sh -c '*) cat >/dev/null; echo maintenance >> "$TRACE" ;;
  *' stop '*) echo stop >> "$TRACE" ;;
  *' pg_restore '*) cat >/dev/null; echo restore >> "$TRACE" ;;
  *' destruction replay -apply') echo replay >> "$TRACE" ;;
  *' psql '*'-At '*) echo '1 1 1' ;;
  *' psql '*'-c '*) cat >/dev/null ;;
  *' psql '*) cat >/dev/null; echo reset >> "$TRACE" ;;
  *' start '*) echo start >> "$TRACE" ;;
  *) echo unexpected >> "$TRACE"; exit 99 ;;
esac
MOCK
cat > bin/mv <<'MOCK'
#!/usr/bin/env bash
set -euo pipefail
# Отказ после первого переноса бланков. Повторные mv для отката не блокируем.
if [[ "$FAULT" == second && "$PWD" == "$CASE_DIR/archive" ]]; then
  for source in "$@"; do
    if [[ "$source" == */.restore-*/new/* ]]; then
      if [[ ! -e "$CASE_DIR/moved" ]]; then
        touch "$CASE_DIR/moved"
      elif [[ ! -e "$CASE_DIR/failed" ]]; then
        [[ -f "$CASE_DIR/uploads/new.txt" && ! -e "$CASE_DIR/uploads/.obsolete" ]]
        touch "$CASE_DIR/failed"
        echo failure >> "$TRACE"
        exit 73
      fi
      break
    fi
  done
fi
exec "$REAL_MV" "$@"
MOCK
chmod +x bin/docker bin/mv

# Одинаковые имена с разным содержимым, скрытые записи, вложенные и пустые
# каталоги. Сравнение деревьев ниже проверяет и состав, и байты, включая точки.
for kind in uploads archive; do
  mkdir -p "fixtures/$kind"/{nested,empty} "fixtures/old-$kind/obsolete"
  printf '%s\n' "$kind" > "fixtures/$kind/new.txt"
  printf '%s\n' "новое $kind" > "fixtures/$kind/common.txt"
  printf '%s\n' "$kind" > "fixtures/$kind/nested/файл с пробелами"
  printf '%s\n' "старое $kind" > "fixtures/old-$kind/common.txt"
  printf '%s\n' "$kind" > "fixtures/old-$kind/.obsolete"
  printf '%s\n' "$kind" > "fixtures/old-$kind/obsolete/.hidden"
  tar czf "fixtures/$kind.tar.gz" -C "fixtures/$kind" .
done
mkdir fixtures/{empty,link,reserved}
ln -s common.txt fixtures/link/alias
touch fixtures/reserved/.restore-test
for item in empty link reserved; do
  tar czf "fixtures/$item.tar.gz" -C "fixtures/$item" .
done
printf 'не архив\n' > fixtures/broken.tar.gz

scenario() (
  local name=$1 input_files=$2 input_forms=$3 expected=$4
  local code=0 expected_files=before-files expected_forms=before-forms
  local here="$tmp/$name"
  mkdir -p "$here"/{state,scripts,work}
  cd "$here"
  cp "$root/scripts/restore.sh" "$root/scripts/restore-files.sh" scripts/
  printf '%s\n' 'echo off >> "$TRACE"' > scripts/maintenance-off.sh
  cp -a "$tmp/fixtures/old-uploads" uploads
  cp -a "$tmp/fixtures/old-archive" archive
  printf 'учебная копия\n' > fixture.dump
  : > trace
  printf '%s\n' 'UPLOAD_HOST_PATH=./uploads' 'ARCHIVE_HOST_PATH=./archive' > .env
  case "$name" in
    pending)
      echo 'не завершено' > state/files.pending ;;
    symlink)
      mv archive original-archive
      ln -s original-archive archive ;;
    unfinished)
      mkdir archive/.restore-pending
      echo 'предыдущая попытка' > archive/.restore-pending/marker ;;
    overlap)
      echo 'ARCHIVE_HOST_PATH=./uploads' >> .env ;;
    nested)
      echo 'ARCHIVE_HOST_PATH=./uploads/obsolete' >> .env ;;
    inside)
      cp "$input_forms" uploads/snapshot.tar.gz
      input_forms="$here/uploads/snapshot.tar.gz" ;;
  esac
  cp -a uploads before-files
  cp -a archive/. before-forms
  local files_id forms_id
  files_id="$(stat -c '%d:%i' uploads/common.txt)"
  forms_id="$(stat -c '%d:%i' archive/common.txt)"

  env -i PATH="$tmp/bin" HOME="$here" TMPDIR="$here/work" LC_ALL=C.UTF-8 \
    DOCKER_HOST="unix://$here/absent.sock" TRACE="$here/trace" CASE_DIR="$here" \
    REAL_MV="$real_mv" FAULT="$expected" RESTORE_STATE_DIR="$here/state" \
    CONFIRM=yes RESTORE_SOURCE=current \
    bash scripts/restore.sh local fixture.dump "$input_files" "$input_forms" \
    </dev/null > output 2>&1 || code=$?

  fail() {
    echo "Ошибка сценария $name ($code): $1" >&2
    cat output trace >&2
    exit 1
  }
  case "$expected" in
    success)
      [[ "$code" == 0 ]] || fail 'не удалось восстановить'
      [[ "$(paste -sd ' ' trace)" == 'maintenance stop restore replay reset start off' ]] || fail 'порядок служб'
      [[ -z "$input_files" ]] || expected_files="$tmp/fixtures/uploads"
      [[ -z "$input_forms" ]] || expected_forms="$tmp/fixtures/archive"
      ;;
    reject)
      [[ "$code" != 0 && ! -s trace ]] || fail 'ожидался отказ до включения режима работ'
      ;;
    second)
      [[ "$code" != 0 && -f failed ]] || fail 'не воспроизведён отказ на втором каталоге'
      [[ "$(paste -sd ' ' trace)" == 'maintenance stop restore failure' ]] || fail 'продолжение после ошибки'
      ;;
    *) fail 'неизвестный сценарий' ;;
  esac
  if [[ "$name" == symlink ]]; then
    [[ -L archive && "$(readlink archive)" == original-archive ]] || fail 'подмена ссылки'
  fi
  if [[ "$name" == pending ]]; then
    [[ -s state/files.pending ]] || fail 'утеряна отметка предыдущей попытки'
  else
    [[ ! -e state/files.pending ]] || fail 'осталась отметка переключения'
  fi
  diff -r --no-dereference "$expected_files" uploads || fail 'состав вложений'
  diff -r --no-dereference "$expected_forms" archive/. || fail 'состав бланков'
  if [[ -z "$input_files" ]]; then
    [[ "$files_id" == "$(stat -c '%d:%i' uploads/common.txt)" ]] || fail 'замена вложений без архива'
  fi
  if [[ -z "$input_forms" ]]; then
    [[ "$forms_id" == "$(stat -c '%d:%i' archive/common.txt)" ]] || fail 'замена бланков без архива'
  fi
  printf 'OK %s\n' "$name"
)

u="$tmp/fixtures/uploads.tar.gz"
b="$tmp/fixtures/archive.tar.gz"
scenario both "$u" "$b" success
scenario uploads_only "$u" '' success
scenario forms_only '' "$b" success
scenario neither '' '' success
scenario pending '' '' reject
scenario rollback "$u" "$b" second
for invalid in broken empty link reserved; do
  scenario "$invalid" "$u" "$tmp/fixtures/$invalid.tar.gz" reject
done
scenario first_broken "$tmp/fixtures/broken.tar.gz" "$b" reject
for unsafe in symlink overlap nested inside unfinished; do
  scenario "$unsafe" "$u" "$b" reject
done

# Сам gzip исправен. После первого файла сломан заголовок пустого файла
# либо отсутствует один из двух обязательных блоков конца tar.
python3 -I - "$tmp/fixtures" <<'PY'
import gzip, sys, tarfile
from pathlib import Path

root = Path(sys.argv[1])
first = tarfile.TarInfo("first.txt")
first.size = 1
prefix = first.tobuf() + b"x".ljust(tarfile.BLOCKSIZE, b"\0")
last = tarfile.TarInfo("empty.txt").tobuf()
zero = bytes(tarfile.BLOCKSIZE)
for name, tail in (
    ("bad_last_header", b"X" + last[1:] + zero * 2),
    ("missing_tar_end", last),
    ("short_tar_end", last + zero),
):
    (root / (name + ".tar.gz")).write_bytes(gzip.compress(prefix + tail))
PY
for invalid in bad_last_header missing_tar_end short_tar_end; do
  scenario "$invalid" "$u" "$tmp/fixtures/$invalid.tar.gz" reject
done

# Модель двух источников. Работающий сервер и одноразовый запуск для
# повтора удалений должны использовать один том и один каталог бланков.
(
  . "$root/scripts/restore-files.sh"
  COMPOSE=(compose_fixture)
  compose_fixture() {
    [[ "$*" == "config --format json" ]] || exit 99
    cat <<JSON
{"name":"test","volumes":{"uploads":{"name":"$volume"}},"services":{"backend":{
  "environment":{"UPLOAD_PATH":"/app/uploads","ARCHIVE_PATH":"$path"},
  "volumes":[{"type":"volume","source":"uploads","target":"/app/uploads"},
             {"type":"bind","source":"$forms","target":"/app/archive"}]}}}
JSON
  }
  mounts='[{"Destination":"/app/uploads","Type":"volume","Name":"test_uploads","RW":true},
           {"Destination":"/app/archive","Type":"bind","Source":"/srv/forms","RW":true}] test'
  volume=test_uploads path=/app/archive forms=/srv/forms
  check_restore_mounts "$mounts"
  for field in volume path forms; do
    if (printf -v "$field" '%s' other; check_restore_mounts "$mounts") 2>/dev/null; then
      echo "Не обнаружено расхождение $field" >&2
      exit 1
    fi
  done
  echo 'OK mounts'
)
