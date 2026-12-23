#!/usr/bin/env bash
# Makes ./company as a new user does (AGENTS.md), with the hourly sweep every two minutes so that the check sees one. The
# daily and the weekly sweep are off: they read more than the fake API has, and would start if the job runs at their time.
# A new install has no ad account, so the check chooses two: the ones that the fake Zernio API (.github/fake-zernio) connects.
set -euo pipefail
scripts/setup --company
test "$(grep -cx 'accounts: \[\]' company/madison.yaml)" = 1
sed -i -e '/^accounts: \[\]$/{r .github/compose-check/accounts.yaml' -e 'd}' company/madison.yaml
test "$(grep -cE '^    customerId: ("1234567890"|act_1234567890)$' company/madison.yaml)" = 2
sed -i -e 's|^  hourly: .*|  hourly: "*/2 * * * *"|' -e 's|^  daily: .*|  daily: off|' -e 's|^  weekly: .*|  weekly: off|' company/madison.yaml
test "$(grep -cE '^  (hourly: "\*/2 \* \* \* \*"|daily: off|weekly: off)$' company/madison.yaml)" = 3
git -C company -c user.name=Owner -c user.email=owner@example.com commit -q -am "My company"
