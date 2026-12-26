#!/usr/bin/env bash
# Подключается restore.sh только для переданных архивов.
declare -A restore_targets=() restore_roots=()
declare -a restore_switched=()
restore_slot=".restore-$(python3 -I -c 'import secrets; print(secrets.token_hex(16))')"

# compose run использует текущую конфигурацию, а start — уже созданный
# контейнер. Проверяем оба источника. Значения остальных настроек не выводим.
check_restore_mounts() {
  "${COMPOSE[@]}" config --format json | python3 -I -c '
import json, sys
def refuse():
    sys.exit("Пути действующего сервера расходятся с настройками восстановления.")

mounts, project = sys.argv[1].rsplit(" ", 1)
actual = json.loads(mounts)
config = json.load(sys.stdin)
service = config["services"]["backend"]
if project != config.get("name"):
    refuse()
for key, dest in (("UPLOAD_PATH", "/app/uploads"), ("ARCHIVE_PATH", "/app/archive")):
    if service["environment"].get(key) != dest:
        refuse()
    before = [v for v in actual if v["Destination"] == dest]
    after = [v for v in service["volumes"] if v["target"] == dest]
    if len(before) != 1 or len(after) != 1:
        refuse()
    old, new = before[0], after[0]
    if (new.get("read_only") or not old["RW"] or old["Type"] != new["type"]
            or any(v["target"].startswith(dest + "/") for v in service["volumes"])):
        refuse()
    if new["type"] == "volume":
        if (new.get("volume", {}).get("subpath") or
                old["Name"] != config["volumes"][new["source"]]["name"]):
            refuse()
    elif new["type"] != "bind" or old["Source"] != new["source"]:
        refuse()
' "$1"
}

prepare_restore_files() {
  local kind=$1 target backend_id mounts=""
  if [[ "$ENVIRONMENT" != local ]]; then
    backend_id="$("${COMPOSE[@]}" ps --all --quiet backend)"
    [[ -n "$backend_id" && "$backend_id" != *$'\n'* ]] || { echo 'Не определён единственный сервер приложения.' >&2; return 1; }
    mounts="$(docker inspect --format '{{json .Mounts}} {{index .Config.Labels "com.docker.compose.project"}}' "$backend_id")"
    local paths
    paths="$(docker inspect --format '{{range .Config.Env}}{{if or (eq . "UPLOAD_PATH=/app/uploads") (eq . "ARCHIVE_PATH=/app/archive")}}{{println .}}{{end}}{{end}}' "$backend_id")"
    [[ "$paths" == *'UPLOAD_PATH=/app/uploads'* && "$paths" == *'ARCHIVE_PATH=/app/archive'* ]] ||
      { echo 'Проверьте пути вложений и бланков действующего сервера.' >&2; return 1; }
    check_restore_mounts "$mounts"
  else
    # В локальном Compose рабочее дерево смонтировано целиком в /app.
    if [[ ! "${UPLOAD_PATH:-./uploads}" =~ ^(\./|/app/)?uploads/?$ ||
          ! "${ARCHIVE_PATH:-./archive}" =~ ^(\./|/app/)?archive/?$ ]]; then
      echo 'Локальные пути приложения не соответствуют каталогам восстановления.' >&2
      return 1
    fi
  fi
  target="$(python3 -I - "$kind" "$ENVIRONMENT" "$mounts" "$WORK_DIR" "$RESTORE_STATE_DIR" \
    "${UPLOAD_HOST_PATH:-./uploads}" "${ARCHIVE_HOST_PATH:-./archive}" \
    "${original_files[@]}" "${BACKUP_DIR:-}" "${ENTITY_EXPORT_HOST_PATH:-}" "${AGE_IDENTITY:-}" <<'PY'
import gzip, hashlib, json, os, re, sys, tarfile
from pathlib import Path

kind, env, mounts, work, state, uploads, blanks, *protected = sys.argv[1:]
leaf = {"uploads": "uploads", "blanks": "archive"}[kind]
target = Path(uploads if kind == "uploads" else blanks)

def reject():
    sys.exit("Недопустимый путь, тип записи или состав архива при восстановлении файлов.")

def check_separate(a, b):
    a, b = Path(a).resolve(), Path(b).resolve()
    if a == b or a in b.parents or b in a.parents:
        sys.exit("Каталоги вложений и бланков должны быть раздельными и не вложенными друг в друга.")

check_separate(uploads, blanks)
if ".." in target.parts:
    reject()
target = target.absolute()
if env != "local":
    rows, project = mounts.rsplit(" ", 1)
    rows = json.loads(rows)
    roots = {r["Destination"]: r["Source"] for r in rows if r["Destination"] in ("/app/archive", "/app/uploads")}
    if len(roots) != 2:
        reject()
    check_separate(roots["/app/uploads"], roots["/app/archive"])
    for row in rows:
        if row["Destination"] not in roots:
            check_separate(row["Source"], roots["/app/archive"])
            check_separate(row["Source"], roots["/app/uploads"])
    dest = "/app/" + leaf
    if any(row["Destination"].startswith(dest + "/") for row in rows):
        reject()
    selected = [row for row in rows if row["Destination"] == dest and row["RW"]]
    if len(selected) != 1:
        reject()
    mount = selected[0]
    if kind == "uploads" and mount["Type"] == "volume":
        name = mount["Name"]
        if not re.fullmatch(r"[a-z0-9][a-z0-9_.-]*", project) or name != project + "_uploads":
            reject()
        target = None
    elif mount["Type"] != "bind" or Path(mount["Source"]) != target:
        reject()
elif target != Path.cwd() / leaf:
    reject()

if target is not None:
    if (len(target.parts) < 3 or target.resolve() != target
            or not target.is_dir() or not os.access(target, os.W_OK | os.X_OK)
            or any(c in str(target) for c in "\n\r\t\\")):
        reject()
    for path in [work, state, os.getcwd(), *protected]:
        if path:
            resolved = Path(path).resolve()
            if target == resolved or target in resolved.parents:
                reject()

# Не применяем пути, права, владельца и ссылки из tar к рабочему каталогу.
# Файлы записываются только в новый закрытый каталог. Читаем gzip до конца
# для проверки контрольной суммы и отклоняем второй архив за концом первого.
zero_block = bytes(tarfile.BLOCKSIZE)

class StrictTarInfo(tarfile.TarInfo):
    @classmethod
    def fromtarfile(cls, archive):
        # После первого элемента tarfile может принять ошибку заголовка за
        # конец архива. Разрешаем завершить обход только на полном нулевом блоке.
        try:
            return super().fromtarfile(archive)
        except tarfile.EOFHeaderError:
            raise
        except tarfile.HeaderError:
            reject()

stage = Path(work) / kind
root = stage / "new"
root.mkdir(mode=0o700, parents=True)
seen = set()
with gzip.open(stage.with_suffix(".tar.gz"), "rb") as stream, \
        tarfile.open(fileobj=stream, mode="r|", tarinfo=StrictTarInfo) as archive, \
        (stage / "sha256").open("x", encoding="utf-8") as manifest:
    for entry in archive:
        path = Path(entry.name)
        if (path.is_absolute() or ".." in path.parts or path in seen or not entry.name
                or any(c in entry.name for c in "\n\r\\") or entry.size < 0
                or (entry.isdir() and entry.size != 0) or (not entry.isdir() and not path.parts)
                or entry.sparse is not None or entry.type not in (tarfile.DIRTYPE, tarfile.REGTYPE, tarfile.AREGTYPE)
                or (path.parts and (path.parts[0].startswith(".restore-")
                                    or path.parts[0] in {".git", ".env", "lost+found"}))):
            reject()
        seen.add(path)
        out = root / path
        if entry.isdir():
            out.mkdir(mode=0o700, parents=True, exist_ok=True)
            continue
        out.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        space = os.statvfs(root)
        if entry.size > space.f_bavail * space.f_frsize:
            sys.exit("Недостаточно места для проверки файлового архива.")
        digest = hashlib.sha256()
        with archive.extractfile(entry) as src, out.open("xb") as dst:
            while chunk := src.read(1024 * 1024):
                digest.update(chunk)
                dst.write(chunk)
        manifest.write(f"{digest.hexdigest()}  ./{path}\n")
    # Первый блок конца уже прочитан при обходе. За вторым допустимы только
    # целые блоки нулевого заполнения.
    if archive.fileobj.read(tarfile.BLOCKSIZE) != zero_block:
        reject()
    while chunk := archive.fileobj.read(1024 * 1024):
        if len(chunk) % tarfile.BLOCKSIZE or chunk.strip(b"\0"):
            reject()
print(target if target is not None else name)
PY
)"
  restore_targets[$kind]=$target
  restore_roots[$kind]="$(restore_file_action "$kind" check)"
}

# Одни и те же операции для bind, локальной установки и именованного тома.
# Вспомогательный контейнер видит только один том и один проверенный набор.
restore_file_action() {
  local kind=$1 action=$2 target=${restore_targets[$1]} input=$WORK_DIR/$1
  local runner=(sh -eu -s --)
  if [[ "$target" != /* ]]; then
    runner=(docker run --rm -i --network none --mount "type=volume,source=$target,target=/data"
      --mount "type=bind,source=$input,target=/in,readonly" alpine:3.20 sh -eu -s --)
    target=/data
    input=/in
  fi
  "${runner[@]}" "$action" "$target" "$input" "$restore_slot" "${restore_roots[$kind]:-}" "$ENVIRONMENT" <<'FILES'
umask 077
action=$1 root=$2 input=$3 slot=./$4
fail() { echo 'Проверьте каталог файлов, владельца, свободное место и незавершённое восстановление.' >&2; exit 1; }
[ -d "$root" ] && [ ! -L "$root" ] && [ -w "$root" ] || fail
cd -P "$root"
[ "$root" = "$(pwd -P)" ] && [ "$root" != / ] || fail
identity=$(stat -c '%d:%i:%u:%g' .)
owner=$(stat -c '%u:%g' .)
[ "$6" = local ] || [ "$owner" = 1001:1001 ] || fail
[ "$action" = check ] || [ "$identity" = "$5" ] || fail

# Не переходить на вложенные файловые системы, включая bind с тем же dev.
awk -v prefix="$root/" '{gsub(/\\040/, " ", $5); if (index($5, prefix)==1) exit 1}' /proc/self/mountinfo || fail
if [ "$action" = check ] || [ "$action" = switch ]; then
  for x in ./.restore-* ./.git ./.env ./lost+found; do [ ! -e "$x" ] && [ ! -L "$x" ] || fail; done
  bad=$(find . ! -type d ! -type f -print)
  [ -z "$bad" ] || fail
  if [ ! -s "$input/sha256" ]; then
    existing=$(find . ! -name . -print)
    if [ -n "$existing" ]; then
      echo 'В архиве нет файлов, а целевой каталог не пуст. Замена отменена.' >&2
      exit 1
    fi
  fi
fi
if [ "$action" = check ]; then
  echo "$identity"
  exit 0
fi

move_entries() {
  for entry in "$1"/* "$1"/.[!.]* "$1"/..?*; do
    [ "$entry" != "$slot" ] && [ -e "$entry" ] || continue
    [ ! -e "$2/${entry##*/}" ] || fail
    mv -- "$entry" "$2"
  done
}

verify() {
  if [ -s "$input/sha256" ]; then
    (cd "$1" && sha256sum -c "$input/sha256" >/dev/null)
  fi
}

case "$action" in
  switch)
    mkdir "$slot"
    : > "$slot/owned"
    mkdir "$slot/old" "$slot/new"
    cp -R "$input/new/." "$slot/new/"
    if [ "$owner" != "$(id -u):$(id -g)" ]; then chown -R "$owner" "$slot/new"; fi
    verify "$slot/new"
    move_entries . "$slot/old"
    : > "$slot/installing"
    move_entries "$slot/new" ./
    verify .
    ;;
  rollback|commit)
    if [ ! -d "$slot" ] || [ -L "$slot" ] || [ ! -f "$slot/owned" ]; then
      [ "$action" = rollback ] && exit 0
      fail
    fi
    for sub in "$slot/old" "$slot/new"; do [ ! -L "$sub" ] || fail; done
    if [ "$action" = rollback ]; then
      if [ -f "$slot/installing" ]; then move_entries . "$slot/new"; fi
      if [ -d "$slot/old" ]; then move_entries "$slot/old" ./; fi
    fi
    rm -rf -- "$slot"
    ;;
  *) fail ;;
esac
FILES
}

switch_restore_files() {
  if (( ${#restore_switched[@]} == 0 )); then
    (set -C; printf '%s\n' "$restore_slot" > "$RESTORE_STATE_DIR/files.pending")
  fi
  restore_switched+=("$1")
  restore_file_action "$1" switch
}

finish_restore_files() {
  local i failed=0
  (( ${#restore_switched[@]} > 0 )) || return 0
  local ordered=("${restore_switched[@]}")
  restore_switched=()
  for ((i=${#ordered[@]}-1; i>=0; i--)); do
    restore_file_action "${ordered[i]}" "$1" || failed=1
  done
  (( failed == 0 )) || return 1
  rm -- "$RESTORE_STATE_DIR/files.pending"
}
