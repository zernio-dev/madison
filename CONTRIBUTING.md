# Contributing to Madison

Thank you for helping. This file says how to run Madison, how to test a change, and how to send it.

## Run it on your computer

Start with [`AGENTS.md`](AGENTS.md#run-it). It shows how to run each part by hand. [`docs/user/self-hosting.md`](docs/user/self-hosting.md) shows the Docker way, with `scripts/setup`.

## Run the tests

You need Node 24 and pnpm (`corepack enable` sets up the version of `packageManager` in `package.json`). You do not need Docker for these tests.

```sh
pnpm install
pnpm lint
pnpm fmt:check
pnpm knip
pnpm --filter @madison/core test
pnpm --filter @madison/scheduler test
pnpm --filter @madison/web test
pnpm --filter @madison/server test
node --test scripts/checks/secret-scan.test.mjs scripts/checks/private-data-check.test.mjs
```

Run the type check for the part that you changed:

```sh
pnpm --filter @madison/core typecheck
pnpm --filter @madison/scheduler typecheck
pnpm --filter @madison/web typecheck
pnpm --filter @madison/server typecheck
```

Do not commit a key, a token or data of a real company. `scripts/checks/secret-scan .` looks for keys.

The browser suite in `e2e/` starts the whole stack in Docker. It runs in CI (`.github/workflows/e2e.yml`) on `main`, after a change is merged, not on a pull request. Run the tests above before you send a change.

## Send a change

- One change for each pull request. A small pull request is easier to read.
- Say what the change does and why. Say how you tested it.
- Add or change a test when the behavior changes.
- Madison is developed in a private repository, and this one is an export of it: each push there becomes one commit here, `Export <sha>`. So we do not merge a pull request here. A maintainer applies its diff there, with the trailer `Public-PR: zernio-dev/madison#<number> <the full 40-character head sha>` and a `Co-authored-by` line with your name. The next export names your pull request in its message, and the maintainer closes the pull request with a link to it. You stay an author of the change.
- For a big change, open an issue first, so that we can agree on the idea before you write the code.

Madison does not ask for a DCO sign-off. When you send a change, you agree that it has the licence of this repository, [Apache-2.0](LICENSE).

## Report a problem or ask for a feature

Use an [issue](https://github.com/zernio-dev/madison/issues/new/choose). Remove keys, tokens and customer data from logs before you paste them.

A security problem does not go in an issue. Read [`SECURITY.md`](SECURITY.md) and send a report as it says.

## How we behave

Read the [Code of Conduct](CODE_OF_CONDUCT.md).
