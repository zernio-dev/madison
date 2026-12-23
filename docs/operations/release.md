# Release: the npm package

The launcher `apps/cli` is published as `@zernio/madison` (`npx @zernio/madison`). The workflow `.github/workflows/publish-cli.yml` does it. The images and the GitHub release are made by `release.yml`, on the same tag.

## One version

The tag `vX.Y.Z`, `MADISON_VERSION` in `compose.yaml`, the version in `apps/server/package.json` (a backup names it, for the way back after an update) and the published package version are the same number. The launcher downloads the tag of its own version, and compose starts the images of that version. `release.yml` stops if one of the first three differs, and `publish-cli.yml` stops if the tag and `compose.yaml` differ. `publish-cli.yml` sets the package version from them (`npm pkg set version`), so `apps/cli/package.json` stays at `0.0.0` in git. The clone command in `README.md` and in `docs/user/self-hosting.md` names the tag too: change both by hand.

## What runs, and when

| Start                                                                                                        | What it does                                                                                                                                                      |
| ------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A tag `v*`, switch off                                                                                       | Tests the launcher, runs `npm publish --dry-run`, then packs the package and runs it with npx (`--version` must be the release). Nothing is published.            |
| A start by hand (`workflow_dispatch`, input `version`)                                                       | The same dry run. It never publishes.                                                                                                                             |
| A tag `v*` in `zernio-dev/madison`, with the repository variable `MADISON_PUBLISH_NPM` set to exactly `true` | The same checks first (job `check`), then the job `publish`: it reads the switch again, installs npm 11.6.0, and runs `npm publish --access public --provenance`. |

A tag must be on `main`, or the run stops. The dry run adds `--provenance` only in `zernio-dev/madison`, the public repository.

`prepublishOnly` stops a `npm publish` by hand that is a mistake: it needs `MADISON_PUBLISH=1`. The workflow sets it, and only a first publish by hand sets it on purpose.

## How it logs in to npm

With npm trusted publishing (OIDC): no token is stored. The job has `id-token: write`, and npm makes the provenance. `--provenance` needs a public repository, so a real publish runs only in `zernio-dev/madison`. https://docs.npmjs.com/trusted-publishers

After a release, `npx @zernio/madison@X.Y.Z --version` prints its version.
