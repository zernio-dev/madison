#!/usr/bin/env bash
# Starts a hosted Madison as the cloud runs it, on a CI runner, for the browser suite of cloud chats (*.spec.ts here): the built app
# Worker, the workspace Worker (its Durable Object, and its sandbox container in Docker) and the scheduler Worker, which only makes
# Madison's alerts here (configs.mjs), under one `wrangler dev`, with a local Postgres and a local R2. Everything outside is a fake,
# and there is no real key: .github/fake-internet, fake-google, fake-model, fake-zernio.
#
# It needs Docker, sudo, and the app built before (`pnpm --filter @madison/web cloud:build`). It is for a runner that is thrown away: it
# opens port 443 to programs without root, turns IPv6 off for new network interfaces, and gives the sandbox container
# more rights than Docker does by itself (./docker).
# Its logs are in e2e/.cloud-chat/logs. The suite reads e2e/.cloud-chat/url when it is up.
set -euo pipefail
if [ "${GITHUB_ACTIONS:-}" != true ]; then echo "cloud-chat/start.sh runs on a CI runner only" >&2; exit 1; fi
cd "$(dirname "${BASH_SOURCE[0]}")/../.."
HERE="$PWD/e2e/cloud-chat"
WORK="$PWD/e2e/.cloud-chat"
mkdir -p "$WORK/logs"
: "${FAKE_ZERNIO_KEY:?}"

# Each sandbox that starts or ends adds or removes a network interface here. With IPv6 it gets an address of its own, and Chromium cuts its
# open requests when an address of the computer changes (net::ERR_NETWORK_CHANGED). The log shows both kinds of change.
sudo sysctl -q net.ipv6.conf.default.disable_ipv6=1
nohup ip -tshort -oneline monitor link address > "$WORK/logs/network.log" 2>&1 < /dev/null &

# Made-up values, new in each run.
random() { openssl rand -hex "${1:-32}"; }
ACCOUNT_ID="$(random 16)"
GATEWAY_TOKEN="$(random)"
R2_ACCESS_KEY_ID="$(random 16)"
R2_SECRET_ACCESS_KEY="$(random)"
MADISON_SECRET_KEY="$(random)"
BETTER_AUTH_SECRET="$(random)"
TURNSTILE_SECRET_KEY="$(random)"
GOOGLE_CLIENT_ID=e2e-google-client
GOOGLE_CLIENT_SECRET="$(random)"
export ACCOUNT_ID GATEWAY_TOKEN R2_ACCESS_KEY_ID R2_SECRET_ACCESS_KEY MADISON_SECRET_KEY BETTER_AUTH_SECRET
export TURNSTILE_SECRET_KEY GOOGLE_CLIENT_ID GOOGLE_CLIENT_SECRET
export AI_GATEWAY_TOKEN="$GATEWAY_TOKEN"
# People log in with Google and with Zernio. The client is the one that the fake Zernio knows (.github/fake-zernio/oauth.mjs).
export MADISON_SIGN_IN=both ZERNIO_LOGIN_CLIENT_ID=e2e-zernio-client ZERNIO_LOGIN_CLIENT_SECRET=e2e-zernio-secret
# Cloudflare's test site key. The browser's widget is a fake too (e2e/lib/google.ts).
export TURNSTILE_SITE_KEY=1x00000000000000000000AA
export BETTER_AUTH_URL=http://127.0.0.1:3100

# --- The database, set up as the cloud's (.github/workflows/cloud-db-setup.yml): the migrations, then the logins of db/roles.ts.
MADISON_WEB_PASSWORD="$(random)"
MADISON_SCHEDULER_PASSWORD="$(random)"
MADISON_STAFF_PASSWORD="$(random)"
export MADISON_WEB_PASSWORD MADISON_SCHEDULER_PASSWORD MADISON_STAFF_PASSWORD
OWNER_PASSWORD="$(random)"
docker run -d --name cloud-chat-postgres -p 127.0.0.1:5432:5432 \
  -e POSTGRES_USER=madison -e POSTGRES_DB=madison -e "POSTGRES_PASSWORD=$OWNER_PASSWORD" mirror.gcr.io/library/postgres:18 > /dev/null
for _ in $(seq 60); do
  # Over TCP: on the first start the image runs a temporary server that answers on the socket only.
  if docker exec cloud-chat-postgres pg_isready -q -h 127.0.0.1 -U madison; then break; fi
  sleep 1
done
export MADISON_MIGRATIONS_URL="postgres://madison:$OWNER_PASSWORD@127.0.0.1:5432/madison"
DATABASE_URL="$MADISON_MIGRATIONS_URL" MADISON_MIGRATE_ON_START=1 node packages/core/db/migrate.ts
MADISON_MODE=cloud node packages/core/db/roles.ts
export WEB_DATABASE_URL="postgres://madison_web:$MADISON_WEB_PASSWORD@127.0.0.1:5432/madison"
export SCHEDULER_DATABASE_URL="postgres://madison_scheduler:$MADISON_SCHEDULER_PASSWORD@127.0.0.1:5432/madison"
export STAFF_DATABASE_URL="postgres://madison_staff:$MADISON_STAFF_PASSWORD@127.0.0.1:5432/madison"

# --- The names that the Workers call, and a certificate for them from an authority that only the Workers trust.
# Each on its own loopback address, because both answer on port 443. Not the first ones: a program of the runner had 127.0.0.2:443 once.
GOOGLE_AT=127.77.0.2
INTERNET_AT=127.77.0.3
{
  echo "$GOOGLE_AT oauth2.googleapis.com"
  echo "$GOOGLE_AT challenges.cloudflare.com"
  node .github/fake-internet/server.mjs names | sed "s/^/$INTERNET_AT /"
} > "$WORK/names"
cat /etc/hosts "$WORK/names" > "$WORK/hosts"
(
  cd "$WORK"
  openssl req -x509 -newkey rsa:2048 -nodes -days 2 -subj '/CN=Madison e2e CA' -keyout ca-key.pem -out ca.pem
  openssl req -newkey rsa:2048 -nodes -subj '/CN=fake-internet' -keyout server-key.pem -out server.csr
  awk '{ names = names (NR > 1 ? "," : "") "DNS:" $2 } END { print "subjectAltName=" names }' names > san.ext
  openssl x509 -req -in server.csr -CA ca.pem -CAkey ca-key.pem -CAcreateserial -days 2 -extfile san.ext -out server.pem
) 2> "$WORK/logs/openssl.log"

# --- The fakes, as programs of this computer.
sudo sysctl -q net.ipv4.ip_unprivileged_port_start=443
export CERT="$WORK/server.pem" KEY="$WORK/server-key.pem"
HOST="$GOOGLE_AT" HEALTH_PORT=8080 nohup node .github/fake-google/server.mjs > "$WORK/logs/fake-google.log" 2>&1 &
HOST="$INTERNET_AT" R2_LOCAL="$BETTER_AUTH_URL" nohup node .github/fake-internet/server.mjs > "$WORK/logs/fake-internet.log" 2>&1 &
PORT=4020 CLOUD=1 nohup node .github/fake-model/server.mjs > "$WORK/logs/fake-model.log" 2>&1 &
PORT=4010 HOST=127.0.0.1 KEY="$FAKE_ZERNIO_KEY" nohup node .github/fake-zernio/server.mjs > "$WORK/logs/fake-zernio.log" 2>&1 &

# Each must answer before the Workers start: a fake that could not take its port would show much later, as a login or a chat that hangs.
fake_answers() { # <log> <curl arguments>
  local log="$1"; shift
  for _ in $(seq 30); do
    if curl -s -o /dev/null --max-time 5 "$@"; then return 0; fi
    sleep 1
  done
  echo "::error::The fake $log does not answer"
  cat "$WORK/logs/$log.log"
  sudo ss -ltnp
  exit 1
}
# Any HTTP status is an answer here: only the fake has a certificate of this run's authority.
fake_answers fake-google --cacert "$WORK/ca.pem" --resolve "oauth2.googleapis.com:443:$GOOGLE_AT" https://oauth2.googleapis.com/
fake_answers fake-internet --cacert "$WORK/ca.pem" --resolve "shop.example:443:$INTERNET_AT" https://shop.example/
fake_answers fake-model --fail http://127.0.0.1:4020/health
fake_answers fake-zernio --fail http://127.0.0.1:4010/health

# --- A second sandbox in a workspace.
# Madison stops the sandbox after each turn, and the next turn starts a new one. In the cloud an intercept of a container ends with it. The
# local runtime (workerd 1.20261210.1) keeps it, and takes the first one that matches: so the refusal of every other host would also take
# the brain mount of the next sandbox, which has a new address each time. Here the mount has one address, which keeps its place before that
# refusal. Each sandbox object has a list of its own, so no two workspaces meet on it.
sandbox_sdk="$(readlink -f infra/worker/node_modules/@cloudflare/sandbox/dist/index.mjs)"
new_address='candidateRouteId: crypto.randomUUID(),'
if [ "$(grep -cF "$new_address" "$sandbox_sdk")" != 1 ]; then
  echo "::error::The Sandbox SDK makes the address of a mount in another way now: look at this part of cloud-chat/start.sh"
  exit 1
fi
sed -i "s/$new_address/candidateRouteId: '00000000-0000-4000-8000-000000000000',/" "$sandbox_sdk"

# --- The Workers.
node "$HERE/configs.mjs" > "$WORK/configs"
app_config="$(sed -n 1p "$WORK/configs")"
workspace_config="$(sed -n 2p "$WORK/configs")"
scheduler_config="$(sed -n 3p "$WORK/configs")"
sudo modprobe fuse || true
ls -l /dev/fuse

# wrangler and the runtime get only these variables (no token of the runner), and their own hosts and resolv.conf: a mount namespace, so
# the browser and the rest of the runner keep theirs.
cp -L /etc/resolv.conf "$WORK/resolv.conf"
run=(env -i "PATH=$PATH" "HOME=$HOME" CI=true
  "NODE_EXTRA_CA_CERTS=$WORK/ca.pem" "WRANGLER_DOCKER_BIN=$HERE/docker" "REAL_DOCKER=$(command -v docker)"
  WRANGLER_SEND_METRICS=false CLOUDFLARE_CF_FETCH_ENABLED=false WRANGLER_LOG_SANITIZE=true "WRANGLER_LOG_PATH=$WORK/logs/wrangler"
  "$PWD/apps/web/node_modules/.bin/wrangler" dev --config "$app_config" --config "$workspace_config" --config "$scheduler_config"
  --ip 127.0.0.1 --port 3100 --persist-to "$WORK/state" --show-interactive-dev-session=false)
# shellcheck disable=SC2016 # the inner shell expands them
nohup sudo unshare --mount bash -c '
  work="$1" uid="$2" gid="$3"; shift 3
  mount --bind "$work/hosts" /etc/hosts
  mount --bind "$work/resolv.conf" "$(readlink -f /etc/resolv.conf)"
  echo $$ > "$work/pid"
  exec setpriv --reuid "$uid" --regid "$gid" --init-groups "$@"
' cloud-chat "$WORK" "$(id -u)" "$(id -g)" "${run[@]}" > "$WORK/logs/wrangler-dev.log" 2>&1 < /dev/null &
wrangler=$!

# The first start builds the sandbox image. Its health answers 200 when the app's database does.
for _ in $(seq 300); do
  if curl -fs --max-time 10 "$BETTER_AUTH_URL/api/health" > /dev/null; then up=1; break; fi
  if ! kill -0 "$wrangler" 2> /dev/null && ! sudo kill -0 "$wrangler" 2> /dev/null; then break; fi
  sleep 2
done
if [ -z "${up:-}" ]; then
  echo "::error::The Workers did not start"
  tail -n 100 "$WORK/logs/wrangler-dev.log"
  exit 1
fi

# The image is built: from here on the Workers can look up no name but the fakes', so no call by name can reach a real provider. (An
# address by number is not stopped here. The sandbox has no Internet of its own: every request of it goes to the Worker's hook.)
echo "nameserver 127.0.0.9" > "$WORK/resolv.conf"
if sudo nsenter --mount --target "$(cat "$WORK/pid")" getent hosts example.com; then
  echo "::error::The Workers can still look up a real name"
  exit 1
fi
sudo nsenter --mount --target "$(cat "$WORK/pid")" getent hosts gateway.ai.cloudflare.com
echo "$BETTER_AUTH_URL" > "$WORK/url"
echo "Madison's Workers answer at $BETTER_AUTH_URL"
