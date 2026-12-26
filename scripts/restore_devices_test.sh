#!/usr/bin/env bash
# Проверка порядка и остановки при ошибке. Вместо БД, служб и копии —
# подставная команда, временное дерево и пустой файл. SQL проверяется отдельно.
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
tmp="$(mktemp -d)"
trap 'rm -rf -- "$tmp"' EXIT
cd "$tmp"
mkdir scripts bin
cp "$root/scripts/restore.sh" scripts/
touch .env fixture.dump
printf '%s\n' 'echo off >> "$TRACE"' > scripts/maintenance-off.sh
export PATH="$tmp/bin:$PATH" DOCKER_HOST="unix://$tmp/no-docker.sock"
unset DOCKER_CONTEXT
cat > bin/docker <<'MOCK'
#!/usr/bin/env bash
set -euo pipefail
case "$*" in
  *' stop '*) echo stop >> "$TRACE" ;;
  *' start '*) echo start >> "$TRACE" ;;
  *' pg_restore '*) cat >/dev/null; echo restore >> "$TRACE" ;;
  *' destruction replay -apply') echo replay >> "$TRACE"; exit "$REPLAY" ;;
  *' psql '*'-At '*) echo '1 1 1' ;;
  *' psql '*'-c '*) cat >/dev/null ;;
  *' psql '*)
    [[ "$*" == *'ON_ERROR_STOP=1'* ]]
    cat > "$TRACE.sql"
    grep -q 'device_access_reset' "$TRACE.sql"
    echo reset >> "$TRACE"
    exit "$RESET"
    ;;
  *' db sh -c '*) cat >/dev/null ;;
  *) exit 99 ;;
esac
MOCK
chmod +x bin/docker
[[ "$(command -v docker)" == "$tmp/bin/docker" ]]

scenario() {
  local name=$1 expected=$2 events=$3 code=0
  export REPLAY=$4 RESET=$5 TRACE="$tmp/$name.log"
  mkdir -m 700 "$tmp/$name"
  RESTORE_SOURCE=current RESTORE_STATE_DIR="$tmp/$name" CONFIRM=yes \
    bash scripts/restore.sh local fixture.dump </dev/null > "$tmp/$name.out" 2>&1 || code=$?
  if [[ "$code" != "$expected" || "$(paste -sd ' ' "$TRACE")" != "$events" ]]; then
    cat "$tmp/$name.out" "$TRACE" >&2
    echo "Ошибка сценария $name, код $code" >&2
    exit 1
  fi
}

scenario normal 0 'stop restore replay reset start off' 0 0
scenario failed 2 'stop restore replay reset' 0 2
scenario manual 1 'stop restore replay reset' 3 0
scenario replay_error 1 'stop restore replay' 1 0
echo 'Восстановление проверено на заглушках команд.'
