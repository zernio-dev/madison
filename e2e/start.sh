#!/usr/bin/env bash
# Starts Madison the way a new person does, from this clean checkout: scripts/setup with no questions, then compose, with the fake Zernio
# API and the fake model (.github/compose-check). Needs FAKE_ZERNIO_KEY, and COMPOSE_FILE with the four files below, in the environment.
#   e2e/start.sh                 builds both images, and starts
#   e2e/start.sh --save <file>   only builds both images, into this file
#   e2e/start.sh --load <file>   starts with the images of this file
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
how="${1:-}" file="${2:-}"
case "$how:$#" in :0 | --save:2 | --load:2) ;; *) echo "usage: e2e/start.sh [--save <file> | --load <file>]" >&2; exit 2 ;; esac
: "${FAKE_ZERNIO_KEY:?}"
: "${COMPOSE_FILE:?}"

# The same questions as docs/user/self-hosting.md, answered by the environment. Setup takes only a real-looking Claude token, so the login
# that the fake model takes is added to .env after it.
export MADISON_COMPANY_NAME="${MADISON_COMPANY_NAME:-Example Co}"
scripts/setup --yes --no-start
test -z "$(git -C company remote)"
# The reset of the suite works on this repository only: it must be company/ itself, not the checkout around it.
test "$(git -C company rev-parse --show-toplevel)" = "$(cd company && pwd -P)"
# The last line of a name in .env counts.
grep -qE '^CRON_SECRET=.{32,}$' .env || echo "CRON_SECRET=$(openssl rand -hex 32)" >> .env
echo "CLAUDE_CODE_OAUTH_TOKEN=fake-login" >> .env
# Madison itself gets no Zernio key: a person types it on the login page, as the compose check does.
if docker compose -f compose.yaml config | grep -qF "$FAKE_ZERNIO_KEY"; then echo "::error::Madison has a Zernio key already"; exit 1; fi

# The services and the fake Zernio API answer on this computer.
if [ "$how" = --load ]; then zstd -dc "$file" | docker load
else docker compose build; fi
if [ "$how" = --save ]; then
  docker save madison-web madison-agent | zstd -T0 -3 -q -o "$file"
  ls -lh "$file"
  exit 0
fi
docker compose up -d --no-build --wait --wait-timeout 300
docker compose ps --all
git -C company rev-parse HEAD > e2e/.baseline
