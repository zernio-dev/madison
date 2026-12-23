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

## What we take

- **A fix of a bug.** The text of the pull request names an open [issue](https://github.com/zernio-dev/madison/issues) with the label `bug`, for example `Fixes #123`. The bug form sets the label.
- **A new feature, from an approved contributor only.** Start a discussion in [Ideas](https://github.com/zernio-dev/madison/discussions/categories/ideas) before you write the code. When we agree on the idea, a maintainer can add you to the list, [`.github/approved-contributors.txt`](.github/approved-contributors.txt). The maintainers keep this list: a pull request cannot change it.
- **At most three open pull requests for each person.** A draft counts too.

A workflow checks these rules. When a pull request breaks one, it says why in a comment and closes the pull request. Correct the text, and the pull request opens again. The rules are not for the team.

## Send a change

- One change for each pull request. A small pull request is easier to read.
- Say what the change does and why. Say how you tested it.
- Add or change a test when the behavior changes.
- Madison is developed in a private repository, and this one is an export of it: each push there becomes one commit here, `Export <sha>`. So we do not merge a pull request here. A maintainer applies its diff there, with the trailer `Public-PR: zernio-dev/madison#<number> <the full 40-character head sha>` and a `Co-authored-by` line with your name. The next export names your pull request in its message, and the maintainer closes the pull request with a link to it. You stay an author of the change.

Madison does not ask for a DCO sign-off. When you send a change, you agree that it has the licence of this repository, [Apache-2.0](LICENSE).

## Report a bug, bring an idea or ask a question

- A bug: open an [issue](https://github.com/zernio-dev/madison/issues/new/choose). When the version, the place or the steps are missing, a workflow asks for them once and sets the label `needs info`. Edit the issue to add them, and the label goes away.
- An idea or a feature request: start a discussion in [Ideas](https://github.com/zernio-dev/madison/discussions/categories/ideas).
- A question: ask it in [Q&A](https://github.com/zernio-dev/madison/discussions/categories/q-a).

Remove keys, tokens and customer data from everything that you paste. Never paste a `.env` file.

A security problem does not go in an issue or a discussion. Read [`SECURITY.md`](SECURITY.md) and send a report as it says.

## How we behave

Read the [Code of Conduct](CODE_OF_CONDUCT.md).
