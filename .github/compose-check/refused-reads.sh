#!/usr/bin/env bash
# Prints every call that the fake Zernio API refused (a log line that starts with a 4xx status), except ONE: the check of the
# sign-in sends a wrong key once on purpose (.github/compose-check/chat.mjs), and the first run asks Zernio about it. A second
# such call, or any other refused call, is printed. Used as: refused=$(.github/compose-check/refused-reads.sh); if [ -n "$refused" ]; then ...
# A failure of `docker compose logs` fails this script (set -e): only a log with no refused line is quiet.
set -euo pipefail
logs=$(docker compose logs --no-log-prefix fake-zernio)
printf '%s\n' "$logs" | { grep '^4' || true; } | awk '!skipped && $0 == "401 GET /v2/account-health?platform=googleads&limit=1" { skipped = 1; next } { print }'
