#!/usr/bin/env bash
# Two complete Pletyvo servers side by side, to try federation by hand.
#
#   A: backend http://a.localhost:3101, web app http://a.localhost:5101
#   B: backend http://b.localhost:3102, web app http://b.localhost:5102
#
# Usage (from anywhere):
#   scripts/federation-dev.sh setup     create the databases and the env files
#   scripts/federation-dev.sh up        setup if needed, build, start the four processes
#   scripts/federation-dev.sh seed      sign up alice on A and bob on B
#   scripts/federation-dev.sh status    which processes run, and who each backend says it is
#   scripts/federation-dev.sh restart   rebuild the backend and restart both backends
#   scripts/federation-dev.sh logs a|b  follow a backend's log
#   scripts/federation-dev.sh down      stop the four processes
#   scripts/federation-dev.sh reset     down, then drop the databases, Redis keys and every generated file
#
# Needs the Postgres and Redis containers of compose-dev.yaml (override the
# names with PG_CONTAINER and REDIS_CONTAINER). Everything generated lives in
# apps/backend/var/federation-dev/, which git ignores. The servers set
# FEDERATION_ALLOW_INSECURE=true: development only, never in production.
set -euo pipefail

backend_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
frontend_dir="$(cd "$backend_dir/../frontend" && pwd)"
var_dir="$backend_dir/var/federation-dev"
pg="${PG_CONTAINER:-backend-postgres-1}"
redis="${REDIS_CONTAINER:-backend-redis-1}"
password='pletyvo-dev-password'

api_port() { if [ "$1" = a ]; then echo 3101; else echo 3102; fi; }
web_port() { if [ "$1" = a ]; then echo 5101; else echo 5102; fi; }

die() { echo "federation-dev: $*" >&2; exit 1; }

write_env() {
  local s=$1 env="$var_dir/$1.env"
  [ -f "$env" ] && return
  local api web
  api=$(api_port "$s")
  web=$(web_port "$s")
  # Every variable is set, empty where unused, so an apps/backend/.env of
  # the developer's own can't leak into these servers.
  cat > "$env" <<EOF
NODE_ENV=development
PORT=$api
DB_HOST=localhost
DB_PORT=5432
DB_USER=pletyvo
DB_PASSWORD=pletyvo
DB_NAME=pletyvo_$s
DB_SSL=false
DB_RUN_MIGRATIONS=true
REDIS_URL=redis://localhost:6379
REDIS_PREFIX=pletyvo-$s:
INSTANCE_DOMAIN=$s.localhost:$api
INSTANCE_URL=http://$s.localhost:$api
INSTANCE_NAME=Pletyvo $(echo "$s" | tr a-z A-Z) (dev)
JWT_ACCESS_KEY=$(openssl rand -base64 32)
ACCESS_TOKEN_TTL=15m
REFRESH_TOKEN_TTL=7d
REFRESH_FAMILY_TTL=30d
FRONTEND_ORIGIN=http://$s.localhost:$web
TRUST_PROXY=
MEDIA_STORAGE=local
MEDIA_DIR=./var/federation-dev/$s/media
MEDIA_PUBLIC_URL=
S3_ENDPOINT=
S3_REGION=us-east-1
S3_BUCKET=
S3_ACCESS_KEY_ID=
S3_SECRET_ACCESS_KEY=
S3_FORCE_PATH_STYLE=false
S3_PREFIX=
DEFAULT_LOCALE=en
ALLOW_NEW_USERS=true
REQUIRE_EMAIL_CONFIRMATION=false
SMTP_HOST=
SMTP_PORT=587
SMTP_USER=
SMTP_PASSWORD=
SMTP_FROM=
HCAPTCHA_SITE_KEY=
HCAPTCHA_SECRET=
VAPID_PUBLIC_KEY=
VAPID_PRIVATE_KEY=
VAPID_SUBJECT=
FEDERATION_ALLOW_INSECURE=true
EOF
}

setup() {
  mkdir -p "$var_dir"
  local s
  for s in a b; do
    if [ "$(docker exec "$pg" psql -U pletyvo -d postgres -tAc "SELECT 1 FROM pg_database WHERE datname='pletyvo_$s'")" != 1 ]; then
      docker exec "$pg" createdb -U pletyvo "pletyvo_$s"
      echo "created database pletyvo_$s"
    fi
    write_env "$s"
  done
}

alive() { [ -f "$1" ] && kill -0 "$(cat "$1")" 2>/dev/null; }

# Starts `$@` in the background, its pid in $1.pid and its output in $1.log.
launch() {
  local name=$1
  shift
  nohup "$@" > "$var_dir/$name.log" 2>&1 &
  echo $! > "$var_dir/$name.pid"
}

# The pids of everything `$1` started, children first.
descendants() {
  local child
  for child in $(pgrep -P "$1" 2>/dev/null || true); do
    descendants "$child"
    echo "$child"
  done
}

# Stops the process of a pid file: TERM, then waits up to 10 s, then KILL.
stop() {
  local pidfile="$var_dir/$1.pid" pid i
  [ -f "$pidfile" ] || return 0
  pid=$(cat "$pidfile")
  # A pid left in the file may have been reused by an unrelated process by now:
  # only signal one that is still a backend or a vite of ours.
  if kill -0 "$pid" 2>/dev/null && ps -o command= -p "$pid" | grep -Eq 'dist/main\.js|vite'; then
    # The pid may be pnpm's: what it started (vite) has to stop too.
    local pids
    pids="$(descendants "$pid") $pid"
    # shellcheck disable=SC2086
    kill -TERM $pids 2>/dev/null || true
    for i in $(seq 1 100); do
      kill -0 "$pid" 2>/dev/null || break
      sleep 0.1
    done
    kill -0 "$pid" 2>/dev/null && kill -KILL "$pid" 2>/dev/null || true
  fi
  rm -f "$pidfile"
}

wait_for() { # name url [-o /dev/null]
  local name=$1 url=$2 deadline=$((SECONDS + 60)) left
  # A server that takes the connection and then stalls must not hang us: each
  # request gets at most 3 s, and never more than what is left of the 60 s.
  while [ "$SECONDS" -lt "$deadline" ]; do
    left=$((deadline - SECONDS))
    curl -fsS --max-time "$((left < 3 ? left : 3))" -o /dev/null "$url" 2>/dev/null && return 0
    sleep 1
  done
  echo "federation-dev: $name did not answer $url within 60 s; log tail:" >&2
  tail -n 30 "$var_dir/$name.log" >&2
  exit 1
}

start_backend() {
  local s=$1 key unset_args=()
  # Node's --env-file never overrides a variable the shell already exports, so
  # an exported DB_NAME would make both servers share one database. Unsetting
  # every key of the file first makes the file win. (Sourcing it would break
  # on values with spaces, like INSTANCE_NAME.)
  while IFS= read -r key; do unset_args+=(-u "$key"); done \
    < <(grep -Eo '^[A-Za-z_][A-Za-z0-9_]*' "$var_dir/$s.env")
  (cd "$backend_dir" && launch "$s-api" env "${unset_args[@]}" node --enable-source-maps --env-file="var/federation-dev/$s.env" dist/main.js)
}

start_web() {
  local s=$1
  (cd "$frontend_dir" && PLETYVO_API_URL="http://localhost:$(api_port "$s")" \
    PLETYVO_VITE_CACHE_DIR="node_modules/.vite-$s" \
    launch "$s-web" pnpm exec vite --port "$(web_port "$s")" --strictPort)
}

up() {
  local s p
  mkdir -p "$var_dir"
  for s in a b; do
    for p in "$(api_port "$s")" "$(web_port "$s")"; do
      if ! alive "$var_dir/$s-api.pid" && ! alive "$var_dir/$s-web.pid" && lsof -ti "tcp:$p" -sTCP:LISTEN >/dev/null 2>&1; then
        die "port $p is already taken"
      fi
    done
  done
  for s in a b; do
    if alive "$var_dir/$s-api.pid" || alive "$var_dir/$s-web.pid"; then
      die "server $s already runs: use status, restart or down"
    fi
  done
  setup
  (cd "$backend_dir/../.." && pnpm --filter backend build)
  for s in a b; do start_backend "$s"; done
  for s in a b; do start_web "$s"; done
  for s in a b; do
    wait_for "$s-api" "http://$s.localhost:$(api_port "$s")/.well-known/nodeinfo"
    wait_for "$s-web" "http://$s.localhost:$(web_port "$s")/"
  done
  echo
  echo "A: backend http://a.localhost:3101  web http://a.localhost:5101"
  echo "B: backend http://b.localhost:3102  web http://b.localhost:5102"
}

register() { # server username email
  local s=$1 api code
  api=$(api_port "$s")
  code=$(curl -sS -o /dev/null -w '%{http_code}' -X POST "http://localhost:$api/api/v1/auth/register" \
    -H "Origin: http://$s.localhost:$(web_port "$s")" -H 'Content-Type: application/json' \
    -d "{\"email\":\"$3\",\"password\":\"$password\",\"username\":\"$2\",\"locale\":\"en\"}")
  case "$code" in
    201) echo "created $2 on $s" ;;
    202) die "$s waits for an emailed code (REQUIRE_EMAIL_CONFIRMATION): set it to false in $var_dir/$s.env" ;;
    409) echo "$2 already exists on $s" ;;
    *) die "registering $2 on $s answered HTTP $code" ;;
  esac
}

seed() {
  register a alice alice@a.test
  register b bob bob@b.test
  echo
  echo "alice@a.test on http://a.localhost:5101, bob@b.test on http://b.localhost:5102"
  echo "password for both: $password"
}

status() {
  local s kind
  for s in a b; do
    for kind in api web; do
      if alive "$var_dir/$s-$kind.pid"; then
        echo "$s-$kind: running (pid $(cat "$var_dir/$s-$kind.pid"))"
      else
        echo "$s-$kind: stopped"
      fi
    done
    echo "$s name: $(curl -fsS --max-time 3 "http://$s.localhost:$(api_port "$s")/.well-known/nodeinfo" 2>/dev/null \
      | jq -r '.links[0].href' | xargs curl -fsS --max-time 3 2>/dev/null | jq -r '.metadata.nodeName' 2>/dev/null || echo unreachable)"
  done
}

restart() {
  local s
  for s in a b; do stop "$s-api"; done
  (cd "$backend_dir/../.." && pnpm --filter backend build)
  for s in a b; do start_backend "$s"; done
  for s in a b; do wait_for "$s-api" "http://$s.localhost:$(api_port "$s")/.well-known/nodeinfo"; done
  echo "backends restarted"
}

down() {
  local s kind
  for s in a b; do
    for kind in web api; do stop "$s-$kind"; done
  done
  echo "stopped"
}

reset() {
  local s
  down
  for s in a b; do
    docker exec "$pg" dropdb -U pletyvo --if-exists --force "pletyvo_$s"
    # Deletes every key of this server's prefix. KEYS is fine for a dev Redis.
    docker exec "$redis" redis-cli EVAL \
      "for _, k in ipairs(redis.call('KEYS', ARGV[1])) do redis.call('DEL', k) end return 0" \
      0 "pletyvo-$s:*" >/dev/null
  done
  rm -rf "$var_dir"
  echo "databases, Redis keys and generated files removed"
}

case "${1:-}" in
  setup) setup ;;
  up) up ;;
  seed) seed ;;
  status) status ;;
  restart) restart ;;
  logs)
    case "${2:-}" in
      a | b) tail -f "$var_dir/$2-api.log" ;;
      *) die "usage: logs a|b" ;;
    esac
    ;;
  down) down ;;
  reset) reset ;;
  *) die "usage: $0 setup|up|seed|status|restart|logs a|b|down|reset" ;;
esac
