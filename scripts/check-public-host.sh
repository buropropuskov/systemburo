#!/usr/bin/env bash
# Общие проверки перед запуском и установкой сертификата. Не исполняем .env.
set -euo pipefail

select_public_host() {
    local supplied="${1:-}" configured="${PUBLIC_HOST:-}" entry
    if [[ -f .env ]]; then
        local -a entries=()
        mapfile -t entries < <(grep -E '^[[:space:]]*(export[[:space:]]+)?PUBLIC_HOST[[:space:]]*=' .env || :)
        if (( ${#entries[@]} > 1 )); then
            echo 'Оставьте одну строку PUBLIC_HOST в .env.' >&2
            exit 1
        fi
        entry="${entries[0]:-}"
        if [[ -n "$entry" ]]; then
            if [[ "$entry" != PUBLIC_HOST=* ]]; then
                echo 'Используйте формат PUBLIC_HOST=имя без пробелов и кавычек.' >&2
                exit 1
            fi
            entry="${entry#PUBLIC_HOST=}"
            entry="${entry%$'\r'}"
            if [[ -n "$entry" && -n "$configured" && "$entry" != "$configured" ]]; then
                echo 'PUBLIC_HOST в окружении и .env различаются.' >&2
                exit 1
            fi
            configured="${entry:-$configured}"
        fi
    fi
    if [[ -n "$configured" && -n "$supplied" && "$configured" != "$supplied" ]]; then
        echo 'Указанное имя сайта не совпадает с PUBLIC_HOST.' >&2
        exit 1
    fi
    export PUBLIC_HOST="${configured:-$supplied}"
    sh nginx/public-host.sh --check
}

check_certificate() {
    local chain="$1" key="$2" cert_pub key_pub result
    if [[ ! -s "$chain" || ! -s "$key" ]]; then
        echo 'Нужны сертификат и ключ. Для первого запуска используйте init-tls.sh self или import.' >&2
        exit 1
    fi
    # В некоторых версиях OpenSSL проверка имени возвращает 0 даже при несовпадении.
    if ! result=$(LC_ALL=C openssl x509 -in "$chain" -noout -checkhost "$PUBLIC_HOST") ||
       [[ "$result" != "Hostname $PUBLIC_HOST does match certificate" ]] ||
       ! openssl x509 -in "$chain" -noout -ext subjectAltName | grep 'DNS:' >/dev/null ||
       ! openssl x509 -in "$chain" -noout -checkend 0 >/dev/null ||
       ! openssl verify -partial_chain -trusted "$chain" -purpose sslserver "$chain" >/dev/null; then
        echo 'Проверьте срок действия сертификата и соответствие имени PUBLIC_HOST.' >&2
        exit 1
    fi
    cert_pub=$(openssl x509 -in "$chain" -noout -pubkey)
    key_pub=$(openssl pkey -in "$key" -passin pass: -pubout)
    if [[ -z "$cert_pub" || "$cert_pub" != "$key_pub" ]]; then
        echo 'Ключ не соответствует сертификату.' >&2
        exit 1
    fi
}

if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then
    select_public_host "${2:-}"
    case "${1:-}" in
        production) check_certificate nginx/certs/fullchain.pem nginx/certs/privkey.pem ;;
        staging) ;;
        *) echo 'Укажите staging или production.' >&2; exit 1 ;;
    esac
    printf '%s\n' "$PUBLIC_HOST"
fi
