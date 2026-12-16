#!/usr/bin/env bash
# Проверка локального production-стека через Caddy (docs/deployment.md, «Локальная проверка»).
# Стек уже поднят командой up из той же инструкции. Скрипт проверяет HTTPS, перенаправление с http,
# атрибуты cookie за прокси, регистрацию и вход, затем пересоздаёт контейнеры (down без -v, up)
# и входит тем же автором: так видно, что данные остались в томе.
#
# Запуск из корня репозитория: bash infra/prod/smoke-local.sh <файл окружения>
# Пароль и значения cookie остаются в памяти и во временном каталоге, который удаляется при выходе.
# В базе стенда остаётся автор smoke-<случайное>@example.test.
set -euo pipefail

env_file=${1:?Usage: bash infra/prod/smoke-local.sh <файл окружения>}
dir=$(cd "$(dirname "$0")" && pwd)
# Пути хоста в виде C:/...: в Git Bash их одинаково понимают Docker и curl.
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
if command -v cygpath >/dev/null; then
  env_file=$(cygpath -m "$env_file") dir=$(cygpath -m "$dir") tmp=$(cygpath -m "$tmp")
fi
compose=(docker compose --env-file "$env_file" -f "$dir/compose.yaml" -f "$dir/compose.local.yaml")
base=https://localhost:29443
timeout=${SMOKE_TIMEOUT:-180}

fail() { echo "smoke: FAILED: $*" >&2; exit 1; }

# Корневой сертификат локального CA Caddy: curl проверяет цепочку, без -k.
# MSYS_NO_PATHCONV: Git Bash в Windows не переписывает путь внутри контейнера.
MSYS_NO_PATHCONV=1 "${compose[@]}" exec -T edge cat /data/caddy/pki/authorities/local/root.crt >"$tmp/root.crt"
# curl в Windows (Schannel) проверяет отзыв, а у локального CA нет точки отзыва; цепочку проверяет --cacert.
tls=(--cacert "$tmp/root.crt")
if [[ "$(curl -V)" == *Schannel* ]]; then tls+=(--ssl-no-revoke); fi
req() { curl -sS --max-time 10 "${tls[@]}" "$@"; }

wait_health() {
  local deadline=$((SECONDS + timeout))
  until req -f -o /dev/null "$base/api/health" 2>/dev/null; do
    ((SECONDS < deadline)) || fail "нет ответа $base/api/health за ${timeout} с"
    sleep 2
  done
}

# Код, тип и нужный текст в теле.
page() {
  local path=$1 type=$2 text=$3 out
  out=$(req -w '\n%{http_code} %{content_type}' "$base$path")
  [[ "${out##*$'\n'}" == "200 $type"* && "$out" == *"$text"* ]] || fail "$path: ${out##*$'\n'}"
  echo "$path: ${out##*$'\n'}"
}

# Атрибуты cookie из заголовков ответа, значение скрыто.
cookie_attrs() {
  grep -i "^set-cookie: $2=" "$1" | tr -d '\r' | sed -E 's/^[Ss]et-[Cc]ookie: ([^=]+)=[^;]*/\1=<скрыто>/' \
    || fail "нет Set-Cookie $2"
}

xsrf() { awk '$6 == "XSRF-TOKEN" { print $7 }' "$tmp/jar"; }

# Тело запроса через stdin: пароль не попадает в аргументы процесса curl.
post() {
  printf '%s' "$2" | req -o /dev/null -w '%{http_code}' -b "$tmp/jar" -c "$tmp/jar" -D "$tmp/headers" \
    -H 'content-type: application/json' -H "x-xsrf-token: $(xsrf)" --data-binary @- "$base$1"
}

login() {
  rm -f "$tmp/jar"
  req -o /dev/null -c "$tmp/jar" -D "$tmp/csrf-headers" "$base/api/auth/csrf"
  local code
  code=$(post /api/auth/login "$credentials")
  [[ "$code" == 200 ]] || fail "вход: $code"
  echo "вход: 200"
}

wait_health
page /api/health application/json '"status":"UP"'
page / text/html '<div id="root">'
page /surveys text/html '<div id="root">'
redirect=$(curl -sS --max-time 10 -o /dev/null -w '%{http_code} %{redirect_url}' http://localhost:29173/surveys)
[[ "$redirect" == "308 https://localhost:29443/surveys" ]] || fail "перенаправление: $redirect"
echo "http://localhost:29173/surveys: $redirect"
req -o /dev/null -D "$tmp/page-headers" "$base/"
grep -i '^strict-transport-security:' "$tmp/page-headers" | tr -d '\r'
if grep -qi '^server:' "$tmp/page-headers"; then fail "заголовок Server не скрыт"; fi

login="smoke-$(od -An -N6 -tx1 /dev/urandom | tr -d ' \n')@example.test"
password=$(od -An -N18 -tx1 /dev/urandom | tr -d ' \n')
credentials="{\"login\":\"$login\",\"password\":\"$password\"}"

req -o /dev/null -c "$tmp/jar" -D "$tmp/csrf-headers" "$base/api/auth/csrf"
cookie_attrs "$tmp/csrf-headers" XSRF-TOKEN
code=$(post /api/auth/register "$credentials")
[[ "$code" == 201 ]] || fail "регистрация: $code"
echo "регистрация: 201"
login
cookie_attrs "$tmp/headers" JSESSIONID
cookie_attrs "$tmp/headers" XSRF-TOKEN
code=$(req -o /dev/null -w '%{http_code}' -b "$tmp/jar" "$base/api/auth/me")
[[ "$code" == 200 ]] || fail "/api/auth/me: $code"
echo "/api/auth/me: 200"

echo "пересоздание контейнеров: down без -v, up --wait"
"${compose[@]}" down >/dev/null
"${compose[@]}" up -d --wait >/dev/null || { "${compose[@]}" ps -a; fail "up после пересоздания"; }
wait_health
login
users=$("${compose[@]}" exec -T db psql -U surveys -d surveys -tAc 'select count(*) from users')
echo "авторов в базе после пересоздания: $users"
echo "smoke: OK"
