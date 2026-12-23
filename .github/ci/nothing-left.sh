#!/usr/bin/env bash
# After the deploy steps of cloud-deploy.yml and before its browser: is a login or a key of the deploy still on the disk of the runner, or
# in the environment of the next steps? Each deploy step takes its own files away when it ends. This is the proof, and a red one stops the
# smoke test: a browser runs after it. It names the kind of a file or the name of a variable, never what is in it. The logs of the database steps go here, because a failed
# connection in them can name the host.
# In: HOME, RUNNER_TEMP, and the checkout as the folder it runs in.
set -euo pipefail

rm -f -- "$RUNNER_TEMP/room-errors.log" "$RUNNER_TEMP/cloud-setup.log" "$RUNNER_TEMP/migrate.log"

left=()
# The secrets for the Workers, and the login to Cloudflare's image store: made with mktemp by the deploy steps.
if compgen -G "$RUNNER_TEMP/*-secrets.*" > /dev/null; then left+=("a file with Worker secrets"); fi
if compgen -G "$RUNNER_TEMP/docker-login.*" > /dev/null; then left+=("the folder of the login to the image store"); fi
if grep -qs 'registry\.cloudflare\.com' "$HOME/.docker/config.json"; then left+=("a login to the image store in the home folder"); fi
# wrangler: no login of its own (it has the token of its step only), no log, and no note of the account.
for folder in "${XDG_CONFIG_HOME:-$HOME/.config}/.wrangler" "$HOME/.wrangler"; do
  if [ -d "$folder/config" ]; then left+=("a login of wrangler"); fi
  if [ -d "$folder/logs" ]; then left+=("a log of wrangler"); fi
done
if compgen -G "node_modules/.cache/wrangler/*" > /dev/null || compgen -G "*/*/node_modules/.cache/wrangler/*" > /dev/null || compgen -G "*/*/.wrangler/cache/*" > /dev/null; then
  left+=("wrangler's note of the account")
fi
# This step has the environment that each later step starts with.
for name in CLOUDFLARE_API_TOKEN CLOUDFLARE_ACCOUNT_ID R2_ACCESS_KEY_ID R2_SECRET_ACCESS_KEY AI_GATEWAY_TOKEN MADISON_MIGRATIONS_URL DATABASE_URL \
  MADISON_SECRET_KEY BETTER_AUTH_SECRET DOCKER_CONFIG GH_TOKEN GITHUB_TOKEN; do
  if [ -n "${!name+set}" ]; then left+=("the variable $name"); fi
done
# The token of the checkout.
if git config --get-regexp '^http\..*\.extraheader$' > /dev/null; then left+=("the token of the checkout"); fi
if compgen -G "$RUNNER_TEMP/git-credentials-*" > /dev/null; then left+=("the token of the checkout"); fi

if [ "${#left[@]}" -gt 0 ]; then
  printf '::error::Still on the runner after the deploy: %s\n' "${left[@]}"
  exit 1
fi
echo "No login and no key of the deploy is left on the disk"
