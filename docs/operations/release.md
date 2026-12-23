# Release: the number, the notes and the npm package

The launcher `apps/cli` is published as `@zernio/madison` (`npx @zernio/madison`). The workflow `.github/workflows/publish-cli.yml` does it. The images and the GitHub release are made by `release.yml`, on the same tag.

## Choose the number

- **Patch** (`0.1.0` to `0.1.1`): fixes, and small changes of a page that is there.
- **Minor** (`0.1.1` to `0.2.0`): something new that a person can do, or a new page.
- An update that needs a step by hand is a minor release at least, and its notes say the step in bold under "How to update". A step by hand is anything after `npx @zernio/madison@latest update` without which Madison does not work as before: a new required setting, a login again, a command for the data.

## Only releases go to the public repository

`zernio-dev/madison` gets a commit only as the export of a release. Nothing goes there between two releases: no fix of the README, no picture, no rule, no fix of a dependency. A pull request is not merged there either: its change comes into the development repository, and goes out with the next release.

## One version

The tag `vX.Y.Z`, `MADISON_VERSION` in `compose.yaml` and the published package version are the same number. The launcher downloads the tag of its own version, and compose starts the images of that version. These places name it too: `apps/server/package.json` (a backup names it, for the way back after an update), `packages/core/madison/version.ts` (the web app compares it with the newest release), the client name in `apps/server/src/guard.ts` and in two tests, and the commands in `README.md` and `docs/user/self-hosting.md`. `publish-cli.yml` sets the package version (`npm pkg set version`), so `apps/cli/package.json` stays at `0.0.0` in git.

`node scripts/release/version-check.mjs` finds each place that differs, and checks the notes. `ci.yml` runs it on every push. `release.yml` and `publish-cli.yml` run it with the tag, and stop on a problem.

## The notes

One text, `docs/releases/vX.Y.Z.md`, is also the text of the GitHub release. It has the form of [`docs/releases/template.md`](../releases/template.md). A part that has nothing in it goes.

- **A highlight** is something that a person can do now, or a new look of a page. The most important one is first. There are at most seven. Each one is a change of the full changelog too.
- **A change** is one thing that a person who runs Madison can notice. It has one line in the full changelog. A commit that only finishes or corrects a change of the same release has no line of its own. A commit with two such things has two lines. A change of tests, of the CI or of the hosted service only has no line.
- **The numbers** are counted, never guessed: the first line has the number of lines of the full changelog, and "Plus N more" is that number without the highlights. The check counts them again.
- **A picture** goes with each highlight that is a new page, a new look or a new way to do a thing. A small change of a page has no picture. A picture shows demo data only: no real account, name, address or id. All pictures of a release have the same size. They are in `docs/releases/images/vX.Y.Z/`, each up to 400 kB, and the notes use the full address of the tag, because a GitHub release does not know the folders of the repository.
- **Words:** simple, for a person who uses Madison. No name of a person, no name of an internal service, no number of an issue. A security fix says what changed, not how the fault worked.

## What runs, and when

| Start                                                                                                        | What it does                                                                                                                                                      |
| ------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A tag `v*`, switch off                                                                                       | Tests the launcher, runs `npm publish --dry-run`, then packs the package and runs it with npx (`--version` must be the release). Nothing is published.            |
| A start by hand (`workflow_dispatch`, input `version`)                                                       | The same dry run. It never publishes.                                                                                                                             |
| A tag `v*` in `zernio-dev/madison`, with the repository variable `MADISON_PUBLISH_NPM` set to exactly `true` | The same checks first (job `check`), then the job `publish`: it reads the switch again, installs npm 11.6.0, and runs `npm publish --access public --provenance`. |

A tag must be on `main`, or the run stops. The dry run adds `--provenance` only in `zernio-dev/madison`, the public repository.

`prepack` (`apps/cli/release-files.mjs`) writes the SHA-256 of each file that an install takes from this commit into the package, as `src/release-files.json`. The launcher compares the archive of the tag with it before it changes anything. The dry run checks that the list is in the package.

`prepublishOnly` stops a `npm publish` by hand that is a mistake: it needs `MADISON_PUBLISH=1`. The workflow sets it, and only a first publish by hand sets it on purpose.

## A red deploy of the hosted app

`cloud-deploy` in `zernio-dev/madison` deletes the built app from its run when the deploy has ended. So after a red deploy use **Re-run all jobs**, not "Re-run failed jobs": that one does not find the built app, and stops before it changes anything. The new run needs the approval again.

## How it logs in to npm

With npm trusted publishing (OIDC): no token is stored. The job has `id-token: write`, and npm makes the provenance. `--provenance` needs a public repository, so a real publish runs only in `zernio-dev/madison`. https://docs.npmjs.com/trusted-publishers

After a release, `npx @zernio/madison@X.Y.Z --version` prints its version. npm shows a new version some minutes before it serves its file: until then the command answers 404. Do not publish again. Wait for `https://registry.npmjs.org/@zernio/madison/-/madison-X.Y.Z.tgz`.
