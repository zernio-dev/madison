# The npm package @zernio/madison

For the people who change it. `README.md` is the page of the package on npm: npm shows it with each new version. The package installs and runs Madison on a computer with one command:

```sh
npx @zernio/madison
```

It needs Docker 28 or later with Compose 2.26 or later, git, Node.js 20 or later, `bash` and `tar`. On Linux, use a normal user with the id 1000 that may run Docker. On Windows, use WSL. `docs/user/self-hosting.md` ("Install with one command") has the steps and the verbs.

## What it does

- Checks Docker before it downloads anything.
- Downloads the archive of the tag `v<its own version>` from GitHub (only github.com and codeload.github.com are accepted, also after redirects), and takes out only these files: `compose.yaml`, `scripts/setup`, `scripts/backup`, `scripts/restore` (with their two helpers), `scripts/new-owner`, `scripts/new-owner.sql`, `.env.example`, `examples/company/`, `defaults/`, `docs/user/`, `LICENSE` and `NOTICE`. A path with `..`, an absolute path, a link inside those files, or an archive with two top folders stops it, and nothing is written. `.env` and `company/` are never in that list.
- Runs the release's own `scripts/setup --web --open`: it starts Madison and opens the browser, which asks for the rest. The secrets, the company folder and the earlier data stay in that one script. `--terminal` runs `scripts/setup --browser` (the Claude login in the terminal), and then reads the published port from `docker compose ps` and opens the browser. It never reads or prints `.env`.
- With no Docker, it opens the download page of Docker Desktop (not with `--yes` or `--no-open`). It never installs Docker.
- With `--yes` it takes the Zernio key and the Claude token from a file or the environment only (a secret in the command line is refused), starts Madison, and signs in with the key: the first valid key is the owner. `status` exits 0 only when Madison is healthy.
- Compares the SHA-256 of each file with the list in this package (`src/release-files.json`, written at the pack by `release-files.mjs` from the commit of the release). Another file, or another version, stops it, and nothing is written.
- `update` needs the launcher of the newest release, which has its list: an older one stops and names the command (`npx @zernio/madison@latest update`). It downloads and checks the archive, then runs `scripts/backup`, then replaces the release files. It refuses a folder that it did not make (a git clone).
- The package version is the release: `npx @zernio/madison@0.2.0` installs 0.2.0 and starts its images.

## Code

Zero dependencies. `src/args.mjs` (the words), `src/command.mjs` (the command that a text tells a person to run), `src/docker.mjs` (the Docker check), `src/archive.mjs` (download, checks, extract), `src/open.mjs` (address and browser), `src/agent.mjs` (the set-up with `--yes`: keys, login and the steps of the page), `src/main.mjs` (the verbs). `--from <file.tar.gz>` uses a local archive in place of the download: it is for the tests.

```sh
cd apps/cli && pnpm test
```

The tests use a fake `docker` and a real `tar` and `bash`. They run on Linux and on a Mac in CI (`.github/workflows/ci.yml`, job `cli`).

## Release

`version` stays `0.0.0` in git: the workflow `publish-cli.yml` sets it from the tag, which must be `MADISON_VERSION` of `compose.yaml`. `prepublishOnly` refuses a publish by hand. `docs/operations/release.md` has the rest.
