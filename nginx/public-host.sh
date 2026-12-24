#!/bin/sh
set -eu
export LC_ALL=C

# Только одно DNS-имя. Адрес без протокола, подстановок, порта или пути.
host=${PUBLIC_HOST:-}
case "$host" in
    ''|localhost|*.localhost|*[!a-z0-9.-]*|.*|*.|*..*)
        echo 'Укажите PUBLIC_HOST в виде доменного имени в нижнем регистре.' >&2
        exit 1 ;;
esac
if ! printf '%s\n' "$host" | awk -F '[.]' '
    length > 253 || $NF ~ /^[0-9]+$/ { exit 1 }
    { for (i=1; i<=NF; i++) if (length($i)>63 || $i ~ /^-|-$/) exit 1 }
'; then
    echo 'Некорректное имя сайта в PUBLIC_HOST.' >&2
    exit 1
fi
[ "${1:-}" != --check ] || exit 0
printf 'server_name %s;\n' "$host" > /etc/nginx/server-name.conf
