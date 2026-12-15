#!/usr/bin/env bash
# Только временная установка, локальные сертификаты и заглушки внешних команд.
set -euo pipefail
unset PUBLIC_HOST
root=$(cd "$(dirname "$0")/.." && pwd)
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
cd "$tmp"
mkdir scripts nginx bin
cp "$root"/scripts/{check-public-host,init-env,init-tls}.sh scripts/
cp "$root/nginx/public-host.sh" nginx/
touch docker-compose.prod.yml
export PATH="$tmp/bin:$PATH"
printf '#!/bin/sh\nexit 0\n' > bin/docker
chmod +x bin/docker
export ARCHIVE_AGE_RECIPIENT=fixture ARCHIVE_AGE_IDENTITY=fixture
host=site.example.test
check() { bash scripts/check-public-host.sh "$@"; }
reject() {
    if "$@" > /dev/null 2>&1; then
        echo 'Неверные настройки были приняты' >&2
        exit 1
    fi
}
for bad in '' localhost 127.0.0.1 '*.example.test' 'a b' 'a:b' 'https://site.test' '.site' 'a..b' 'a-.b' 'a;b' $'a\nb'; do
    reject check staging "$bad"
done
# При обновлении установка может получить имя из параметра поставки.
echo 'KEEP=1' > .env
reject check staging
[[ $(check staging "$host") == "$host" ]]
[[ $(cat .env) == KEEP=1 ]]
mv .env old.env
bash scripts/init-env.sh staging "$host" >/dev/null
[[ $(check staging) == "$host" ]]
reject check staging other.example.test
reject check production
mv .env staging.env
bash scripts/init-env.sh production "$host" >/dev/null
echo 'Имена новой и прежней установки проверены'

issue_cert() {
    openssl req -new -x509 -nodes -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 \
        -days 1 -subj "/CN=$1" -addext "subjectAltName=DNS:$1" \
        -keyout "$2.key" -out "$2.pem" 2>/dev/null
}
issue_cert "$host" good
issue_cert other.example.test other
bash scripts/init-tls.sh import good.pem good.key >/dev/null
[[ $(check production) == "$host" ]]
sha256sum nginx/certs/{fullchain,privkey}.pem > hashes
reject bash scripts/init-tls.sh import other.pem other.key
reject bash scripts/init-tls.sh import good.pem other.key
reject bash scripts/init-tls.sh self other.example.test
sha256sum --status -c hashes
echo 'Отказ сохранил оба исходных файла'

# Имитируем несколько выпусков без обращения к удостоверяющему центру.
mkdir -p live/{aaa,"$host"}
cp other.pem live/aaa/fullchain.pem
cp other.key live/aaa/privkey.pem
issue_cert "$host" renewed
cp renewed.pem "live/$host/fullchain.pem"
cp renewed.key "live/$host/privkey.pem"
touch -d '1 minute ago' nginx/certs/fullchain.pem
sed -i "s|/etc/letsencrypt/live/|$tmp/live/|g" scripts/init-tls.sh
cat > bin/certbot <<'EOF'
#!/bin/sh
test "$1 $2 $3" = "renew --cert-name site.example.test"
EOF
chmod +x bin/certbot
bash scripts/init-tls.sh renew >/dev/null
cmp renewed.pem nginx/certs/fullchain.pem
cmp renewed.key nginx/certs/privkey.pem
echo 'Продлён сертификат указанного сайта'
