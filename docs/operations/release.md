# Release: the number, the notes and the npm package

The launcher `apps/cli` is published as `@zernio/madison` (`npx @zernio/madison`). The workflow `.github/workflows/publish-cli.yml` does it. The images and the GitHub release are made by `release.yml`, on the same tag.

## Choose the number

- **Patch** (`0.1.0` to `0.1.1`): fixes, and small changes of a page that is there.
- **Minor** (`0.1.1` to `0.2.0`): something new that a person can do, or a new page.
- An update that needs a step by hand is a minor release at least, and its notes say the step in bold under "How to update". A step by hand is anything after `npx @zernio/madison@latest update` without which Madison does not work as before: a new required setting, a login again, a command for the data.

## Only releases go to the public repository

`zernio-dev/madison` gets a commit only as the export of a release. Nothing goes there between two releases: no fix of the README, no picture, no rule, no fix of a dependency. A pull request is not merged there either: its change comes into the development repository, and goes out with the next release.

**One exception: the website.** A change of `apps/landing/` needs no release. It goes there as an export that changes only that folder: no number, no tag, no notes, no images, no npm package, no deploy of the app. The website must not promise something that the live app does not have yet: such a text waits for the release. So does a change that needs a new package, because the lock file goes out only with a release.

## One version

The tag `vX.Y.Z`, `MADISON_VERSION` in `compose.yaml` and the published package version are the same number. The launcher downloads the tag of its own version, and compose starts the images of that version. These places name it too: `apps/server/package.json` (a backup names it, for the way back after an update), `packages/core/madison/version.ts` (the web app compares it with the newest release), the client name in `apps/server/src/guard.ts` and in two tests, and the commands in `README.md` and `docs/user/self-hosting.md`. `publish-cli.yml` sets the package version (`npm pkg set version`), so `apps/cli/package.json` stays at `0.0.0` in git.

`node scripts/release/version-check.mjs` finds each place that differs, and checks the notes. `ci.yml` runs it on every push. `release.yml` and `publish-cli.yml` run it with the tag, and stop on a problem.

## The notes

One text, `docs/releases/vX.Y.Z.md`, is also the text of the GitHub release. It has the form of [`docs/releases/template.md`](../releases/template.md). A part that has nothing in it goes.

- **A highlight** is something that a person can do now, or a new look of a page. The most important one is first. There are at most seven. Each one is a change of the full changelog too.
- **A change** is one thing that a person who runs Madison can notice. It has one line in the full changelog. A commit that only finishes or corrects a change of the same release has no line of its own. A commit with two such things has two lines. A change of tests, of the CI or of the hosted service only has no line.
- **The numbers** are counted, never guessed: the first line has the number of lines of the full changelog, and "Plus N more" is that number without the highlights. The check counts them again.
- **The author of a public pull request** is named only as `by @login in https://github.com/zernio-dev/madison/pull/N`, and only when `CREDITS` in `scripts/release/version-check.mjs` has that login and number. No other person is named.
- **A picture** goes with each highlight that is a new page, a new look or a new way to do a thing. A small change of a page has no picture. A picture shows demo data only: no real account, name, address or id. All pictures of a release have the same size. They are in `docs/releases/images/vX.Y.Z/`, each up to 400 kB, and the notes use the full address of the tag, because a GitHub release does not know the folders of the repository.
- **Words:** simple, for a person who uses Madison. No name of a person, no name of an internal service, no number of an issue. A security fix says what changed, not how the fault worked.

## What runs, and when

| Start                                                                                                        | What it does                                                                                                                                                                                                              |
| ------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A tag `v*`, switch off                                                                                       | Tests the launcher, runs `npm publish --dry-run`, then packs the package and runs it with npx (`--version` must be the release). Nothing is published.                                                                    |
| A start by hand (`workflow_dispatch`, input `version`)                                                       | The same dry run. It never publishes.                                                                                                                                                                                     |
| A tag `v*` in `zernio-dev/madison`, with the repository variable `MADISON_PUBLISH_NPM` set to exactly `true` | The same checks first (job `check`), then the job `publish` in the environment `npm`, after the yes of its reviewer: it reads the switch again, installs npm 11.6.0, and runs `npm publish --access public --provenance`. |

What tests a release:

- **Before the export,** in the private repository: `scripts/release/launch trial --go` puts the exact public tree on the private branch `release-tree/<hash of the tree>`, and starts the full set on it. `update-test` runs on `main`.
- **After the export of the same tree,** in public: `ci`, `release` and `publish-cli`. They hold what can fail only there. Another tree gets the full set there too. `launch` decides it by the hash. A difference only in `docs/releases/` counts as the same tree.
- **On the tag:** `release.yml` publishes the images that the run on the public `main` tested, or builds and tests them again. `cloud-deploy.yml` starts too, and waits for the approval of the environment `production`. A run that waits holds the place of all tags: a start by hand waits until the owner has approved or rejected the first one.
- **Each night** at 01:23 UTC, in the private repository: `e2e`, `compose` and `backup`, when `main` changed since the last green night. A red night run is repaired first, the next morning.

A tag must be on `main`, or the run stops. The dry run adds `--provenance` only in `zernio-dev/madison`, the public repository.

`prepack` (`apps/cli/release-files.mjs`) writes the SHA-256 of each file that an install takes from this commit into the package, as `src/release-files.json`. The launcher compares the archive of the tag with it before it changes anything. The dry run checks that the list is in the package.

`prepublishOnly` stops a `npm publish` by hand that is a mistake: it needs `MADISON_PUBLISH=1`. The workflow sets it, and only a first publish by hand sets it on purpose.

## A red deploy of the hosted app

`cloud-deploy` in `zernio-dev/madison` deletes the built app from its run when the deploy has ended. So after a red deploy use **Re-run all jobs**, not "Re-run failed jobs": that one does not find the built app, and stops before it changes anything. The new run needs the approval again.

## The way back of the hosted app

The whole release goes back, never only the app: an older app shows an ad change that waits in Madison as staged, while the newer workspace Worker still sends it.

A version with `"max_concurrency": 1` in `apps/scheduler/wrangler.jsonc` runs one check at a time, and its code is not made for more. `wrangler deploy` puts the code live first, and changes that setting after it. So an older version that is deployed in one step runs with several checks at a time for a moment, or for longer when the second part fails. The way back to such a version has two deploys:

1. Deploy the code that is live, with one check at a time: `max_concurrency` 1 in `apps/scheduler/wrangler.jsonc`, and `HOURLY_MS` and `DAILY_MS` twice as long in `apps/scheduler/src/cloud/dispatch.ts`. In the public repository this is a release of its own; in a private repository that deploys from `main`, a push. Often this is enough, and step 2 is not needed. Not while many daily checks wait (for most workspaces they begin at 06:00 UTC, and go on for some hours): the messages that wait already were planned for more places, so new people wait too.
2. Check in Cloudflare that the consumer of the queue `madison-sweeps` has a concurrency of 1, and wait 15 minutes: no check that began before runs longer. Then deploy the older version from the repository that deploys. The public one: `gh workflow run cloud-deploy.yml -R zernio-dev/madison --ref <older tag> -f replaces=<the commit of step 1>`. A private one: push a revert to `main`. Look in the log that the run deployed: one that says `none (build only)` changed nothing.

Never do this:

- Deploy the older tag or a revert, or run an older deploy again, without step 1.
- Go back to an older version of the scheduler in the Cloudflare dashboard, or with `wrangler rollback`: that changes the code only, and the queue goes on with several checks at a time.

A version whose own `max_concurrency` is more than 1 needs one deploy only.

## How it logs in to npm

With npm trusted publishing (OIDC): no token is stored. The trusted publisher on npm names the environment `npm`. The job has `id-token: write`, and npm makes the provenance. `--provenance` needs a public repository, so a real publish runs only in `zernio-dev/madison`. https://docs.npmjs.com/trusted-publishers

The tag makes the GitHub release as a pre-release. The job `newest`, after the publish, waits until npm gives out the file of the package, and then makes it the newest release. Madison shows **Update to** for the newest release only, so nobody sees an update that cannot be installed yet.

After a release, `npx @zernio/madison@X.Y.Z --version` prints its version. npm lists a new version one or more minutes before it serves its file: until then the command answers 404. Do not publish again. Wait until `npm view @zernio/madison version` names it and `curl -sIL -o /dev/null -w '%{http_code}' https://registry.npmjs.org/@zernio/madison/-/madison-X.Y.Z.tgz` says 200. Start the install test and the update test only when the job `newest` is green: until then `install.sh` installs the version before. Announce the release only after both are green.
