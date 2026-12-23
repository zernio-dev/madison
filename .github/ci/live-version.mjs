#!/usr/bin/env node
// Before a deploy of the hosted app (cloud-deploy.yml): which version is live, and may this run replace it? It reads only.
//
// Two repositories can deploy the same app, and GitHub's concurrency groups count per repository, so GitHub does not keep them apart. Each
// deploy writes `<repository>@<commit>` into the app Worker's variable MADISON_DEPLOYED_FROM. A run goes on by itself only when the live
// version came from its own repository and is in the history of its commit. Everything else needs a person, who starts the run by hand and
// gives the live commit as `replaces`: a change of the repository, and a way back to an older version. A deploy in between makes that
// commit wrong, and the run stops.
//
// Run: node .github/ci/live-version.mjs   (CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID, GITHUB_REPOSITORY, GITHUB_SHA, REPLACES)
//      node .github/ci/live-version.mjs --owner   only: `other=true` in GITHUB_OUTPUT when the live version is of another repository, else
//      `other=false` (cloud-db-setup.yml)
import { spawnSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';

import { cloudflareApi } from '../../scripts/cloud/hyperdrive.mjs';

const APP_WORKER = 'madison';
const MARKER = 'MADISON_DEPLOYED_FROM';
/** The one repository that deployed before the marker was there. */
const FIRST_REPOSITORY = 'zernio-dev/madison-dev';
/** Cloudflare's code for "This Worker does not exist on your account". Another 404, of a wrong account for example, is an error. */
const NO_WORKER = 10007;
const SHAPE = /^([A-Za-z0-9._-]+\/[A-Za-z0-9._-]+)@([0-9a-f]{40})$/;

/** The live version: `{ repository, commit }`, `null` for a Worker without the marker, `undefined` when there is no Worker yet. */
export async function readLiveVersion(api, wait = sleep) {
  for (let attempt = 1; ; attempt++) {
    try {
      const { bindings } = await api('GET', `/workers/scripts/${APP_WORKER}/settings`);
      if (!Array.isArray(bindings)) throw new Error('Cloudflare gave no bindings of the app Worker');
      const marker = bindings.find((binding) => binding.name === MARKER);
      if (!marker) return null;
      const [, repository, commit] = SHAPE.exec(marker.text ?? '') ?? [];
      if (!commit) throw new Error(`${MARKER} of the app Worker is not <repository>@<commit>`);
      return { repository, commit };
    } catch (error) {
      if (error.status === 404 && error.codes?.includes(NO_WORKER)) return undefined;
      if (attempt === 3) throw error;
      await wait(2_000 * attempt);
    }
  }
}

/** Does another repository deploy the app? */
export const isOfAnother = (live, repository) => live !== undefined && (live?.repository ?? FIRST_REPOSITORY) !== repository;

/** Whether the run may deploy, and why. `contains(commit)`: is that commit in the history of this one? */
export function mayDeploy({ live, repository, commit, replaces, contains }) {
  if (live === undefined)
    return replaces ? { ok: false, why: 'no version is live, so there is none to replace' } : { ok: true, why: 'no version is live yet' };
  if (live === null) {
    if (replaces) return { ok: false, why: 'the live version does not say which commit it is, so `replaces` cannot be checked' };
    return repository === FIRST_REPOSITORY
      ? { ok: true, why: `the live version does not say where it came from, so it is from ${FIRST_REPOSITORY}` }
      : { ok: false, why: `the live version does not say where it came from: ${FIRST_REPOSITORY} must deploy once more first` };
  }
  const now = `live now is ${live.repository}@${live.commit}`;
  // Before `replaces`: a run that got red after the app Worker is live itself, and a re-run keeps its `replaces`.
  if (live.repository === repository && live.commit === commit) return { ok: true, why: `${now}, the same commit` };
  if (replaces)
    return replaces === live.commit
      ? { ok: true, why: `${now}, which this run replaces by hand` }
      : { ok: false, why: `${now}, and \`replaces\` names another commit` };
  if (isOfAnother(live, repository))
    return {
      ok: false,
      why: `${now}: another repository deploys the app. To change that, start a run by hand with replaces=${live.commit}`,
    };
  return contains(live.commit)
    ? { ok: true, why: `${now}, which is in the history of this commit` }
    : {
        ok: false,
        why: `${now}, which is not in the history of this commit. For a way back, start a run by hand with replaces=${live.commit}`,
      };
}

/** A commit that this checkout does not have is not in the history either. */
const inHistory = (commit) => (ancestor) =>
  spawnSync('git', ['merge-base', '--is-ancestor', ancestor, commit], { stdio: 'ignore' }).status === 0;

if (import.meta.main) {
  const { CLOUDFLARE_API_TOKEN: token, CLOUDFLARE_ACCOUNT_ID: accountId, GITHUB_REPOSITORY: repository, GITHUB_SHA: commit } = process.env;
  const fetchImpl = (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(15_000) });
  try {
    if (!repository || !commit) throw new Error('GITHUB_REPOSITORY and GITHUB_SHA must be set');
    const live = await readLiveVersion(cloudflareApi({ token, accountId, fetchImpl }));
    if (process.argv[2] === '--owner') {
      const other = isOfAnother(live, repository);
      appendFileSync(process.env.GITHUB_OUTPUT, `other=${other}\n`);
      console.log(other ? `${live?.repository ?? FIRST_REPOSITORY} deploys the app` : 'No other repository deploys the app');
    } else {
      const replaces = process.env.REPLACES?.trim() ?? '';
      const { ok, why } = mayDeploy({ live, repository, commit, replaces, contains: inHistory(commit) });
      console.log(ok ? `Goes on: ${why}` : `::error::Nothing was changed: ${why}`);
      if (!ok) process.exitCode = 1;
    }
  } catch (error) {
    console.log(
      `::error::Nothing was changed: the live version could not be read (${error instanceof Error ? error.message : String(error)})`,
    );
    process.exitCode = 1;
  }
}
