#!/usr/bin/env bash
# Which GitHub environment cloud-deploy.yml deploys with: `environment=production`, or `environment=` for a run that only builds.
# It fails closed. GitHub makes an environment that is missing by itself, without a rule, so a name alone protects nothing:
# - The private dev repository: each push to main, and a run by hand on main, while its repository variable CLOUD_DEPLOY is
#   not set (or `on`). `off`, or any other text, ends that. It is a repository of zernio-dev, is not the public one, and has the
#   repository variable CLOUD_DEV_REPOSITORY with exactly `true`. All three are needed: a fork can set the variable too.
# - zernio-dev/madison: only when its repository variable CLOUD_DEPLOY is exactly `on`; then a published release (not a
#   pre-release) on a tag v*, or a run by hand on such a tag. The commit of the tag must be on main.
# - Anywhere else, a fork too: never.
# In: REPOSITORY, EVENT, REF, PRERELEASE, SWITCH (vars.CLOUD_DEPLOY), DEV_REPOSITORY (vars.CLOUD_DEV_REPOSITORY), GITHUB_SHA.
# Out: the line in GITHUB_OUTPUT.
set -euo pipefail

environment=""
if [[ "$REPOSITORY" == zernio-dev/* ]] && [ "$REPOSITORY" != "zernio-dev/madison" ] && [ "${DEV_REPOSITORY:-}" = "true" ]; then
  if [ "${SWITCH:-on}" = "on" ] && [ "$REF" = "refs/heads/main" ] && { [ "$EVENT" = "push" ] || [ "$EVENT" = "workflow_dispatch" ]; }; then
    environment="production"
  fi
elif [ "$REPOSITORY" = "zernio-dev/madison" ] && [ "${SWITCH:-}" = "on" ] && [[ "$REF" == refs/tags/v* ]] &&
  { { [ "$EVENT" = "release" ] && [ "${PRERELEASE:-}" = "false" ]; } || [ "$EVENT" = "workflow_dispatch" ]; }; then
  # As release.yml: the commit of the tag must be on main.
  git fetch --quiet --no-tags origin main
  if ! git merge-base --is-ancestor "$GITHUB_SHA" FETCH_HEAD; then
    echo "::error::The commit of ${REF#refs/tags/} is not on main: no production deploy"
    exit 1
  fi
  environment="production"
fi
echo "environment=$environment" >> "$GITHUB_OUTPUT"
echo "Deploy with the GitHub environment: ${environment:-none (build only)}"
