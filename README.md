<img src="docs/images/banner-motion.webp" alt="Madison, the open-source agent for paid media. Powered by Zernio." width="100%">

<h3 align="center">Madison is an open source AI agent for your Google and Meta ads</h3>

<p align="center">
  <img src="docs/images/logos/google-ads.svg" alt="Google Ads" title="Google Ads" height="32" hspace="10">
  <img src="docs/images/logos/meta.svg" alt="Meta" title="Meta" height="32" hspace="10">
  <img src="docs/images/logos/claude.svg" alt="Claude Code" title="Claude Code" height="32" hspace="10">
  <img src="docs/images/logos/codex.svg" alt="Codex" title="Codex" height="32" hspace="10">
  <img src="docs/images/logos/gemini.svg" alt="Gemini CLI" title="Gemini CLI" height="32" hspace="10">
</p>

<p align="center">
  <a href="https://app.madison.sh"><b>Try it in the cloud</b></a>
  &nbsp;&nbsp;·&nbsp;&nbsp;
  <a href="#run-it"><b>Self-host in one command</b></a>
</p>

<p align="center">
  <a href="https://github.com/zernio-dev/madison/stargazers"><img alt="GitHub stars" src="https://img.shields.io/github/stars/zernio-dev/madison?style=flat&amp;label=stars"></a>
  <a href="https://github.com/zernio-dev/madison/releases"><img alt="Release" src="https://img.shields.io/github/v/release/zernio-dev/madison?label=release"></a>
  <a href="https://www.npmjs.com/package/@zernio/madison"><img alt="npm" src="https://img.shields.io/npm/v/@zernio/madison?label=npm"></a>
  <a href="LICENSE"><img alt="Licence: Apache-2.0" src="https://img.shields.io/badge/licence-Apache--2.0-blue"></a>
  <a href="https://github.com/zernio-dev/madison/actions/workflows/ci.yml"><img alt="CI" src="https://img.shields.io/github/actions/workflow/status/zernio-dev/madison/ci.yml?branch=main&amp;label=CI"></a>
  <a href="https://github.com/zernio-dev/madison/pkgs/container/madison-web"><img alt="Docker image" src="https://img.shields.io/badge/docker-ghcr.io%2Fzernio--dev%2Fmadison--web-2496ED?logo=docker&amp;logoColor=white"></a>
  <a href="https://madison.sh"><img alt="Website" src="https://img.shields.io/badge/website-visit-black"></a>
</p>

## Install with your agent

Paste this prompt into Claude Code, Codex or Gemini CLI. The agent installs Madison and sets it up with you, by the steps of [`AGENTS.md`](AGENTS.md).

```text
Install and set up self-hosted Madison (https://github.com/zernio-dev/madison) on this computer.
Follow its AGENTS.md:
1. "Install it (an agent, no browser)": install it with the CLI (npx @zernio/madison), or with
   install.sh when there is no Node.js. Check it with status (after install.sh: docker compose ps).
2. "Connect Google Ads or Meta Ads (an agent, for a person)": give me the login link. I log in
   and choose the ad account myself.
3. "The set-up steps (an agent)": take me through them. Do the brain and the starter rules only
   if I say so. Then end the set-up.
Ask me only for what you cannot get yourself: my Zernio API key, which model to use (Claude, Codex
or Gemini) and its key (or that I log in myself), and my company's name. Have me put each key
in a file myself, as AGENTS.md says. Never put a key in a command, the shell history or this chat.
When Madison runs, tell me its address and what is still open.
```

**Built on the Zernio Ads API.** Madison works with your ad accounts through the [Zernio Ads API](https://docs.zernio.com/products/ads): one API for Google Ads, Meta Ads and more ad networks. Build your own agent on it.

<p align="center">
  <a href="https://www.madison.sh/madison-showcase.mp4"><img src="docs/images/showcase.webp" alt="Watch Madison: the 45-second video with sound. Madison watches Google Ads and Meta Ads, finds problems and proposes changes, and you approve them." width="100%"></a>
</p>

<p align="center">
  <img src="docs/images/monitoring.png" alt="The Madison Monitoring page: the open problems by severity, and the recommended actions for Google Ads and Meta Ads. It never stops watching." width="100%">
</p>

<p align="center">
  <img src="docs/images/chat.png" alt="The Madison chat: a question about tired ads, Madison's answer with a table of ad frequencies and what to watch. Ask your ads anything." width="100%">
</p>

## What it does

- **It watches.** Sweeps read your Google Ads and Meta Ads accounts every hour, day and week, and report what needs a person.
- **It answers.** You ask about your campaigns in a chat. It reads the numbers and shows its work.
- **It proposes.** It writes ad copy from the knowledge in your company folder.
- **It repeats.** Write a request once, and it runs on a schedule as a routine. Nobody watches such a run, so it opens only the pages of the sites that the routine names, and of the website that you gave in the set-up. Self-hosted, it also runs no commands and writes no files, unless you run it on Claude and allow both.
- **It does not change ads by itself.** It stages each ad change, and you approve or reject it in the web app. The one exception is a rule that you turn on to change ads without asking. One button pauses all of those rules.

Madison reads the ad accounts through [Zernio](https://zernio.com). You can connect them in Madison. In the [cloud](https://app.madison.sh) you log in with Zernio and add your own API key for Claude, OpenAI or Gemini: there is nothing to install.

## Run it

You need a [Zernio](https://zernio.com) account, a key for your model (Claude, OpenAI or Gemini) or your own login for Claude or OpenAI, git, and Docker 28 or later with Compose 2.26 or later. The `npx` command also needs Node.js 20 or later. It runs on a Mac, on Linux, and on Windows in WSL. On Linux, use a normal user that may run Docker, not root. There the one-command install works only for the user with the id 1000 (`id -u` prints it): with another id, start from a clone.

Run one command. It starts all the parts in Docker and opens Madison in your browser. The browser asks for the rest: your Zernio login (or an API key), your company's name and your model. You edit no file.

```sh
npx @zernio/madison
```

**With no Node.js** (it needs bash, curl and tar):

```sh
curl -fsSL https://github.com/zernio-dev/madison/releases/latest/download/install.sh | sh
```

**From a clone** (to read or change the code):

```sh
git clone --branch v0.1.10 https://github.com/zernio-dev/madison
cd madison
scripts/setup
```

The clone way asks in the terminal; add `--web` to ask in the browser. To answer in the terminal with the one command, add `--terminal`. [`docs/user/self-hosting.md`](docs/user/self-hosting.md) has the steps. An agent can install it with no browser: [`AGENTS.md`](AGENTS.md).

## Uninstall it

```sh
npx @zernio/madison uninstall
```

Zernio runs your rules, so they go on without Madison. If a rule that changes ads without asking is on, the command first asks: pause it, or keep it on. Then it removes the containers. Your data stays, and the command says how to delete it. [What stays in your Zernio account](docs/user/self-hosting.md#madison-in-your-zernio-account).

## Build your company brain

Madison works from a company folder: who you are, what you sell, who buys, your targets, your voice. To write it, click **Build my brain** on the Brain page, or say "build my brain" in the chat. Madison asks a few questions, reads your website and drafts each file for you to confirm. Without Madison, copy [`defaults/skills/company-brain/`](defaults/skills/company-brain/SKILL.md) into Claude Code's skills, run `/company-brain` in an empty folder, and import the zip on the Brain page.

## Learn more

- [`docs/user/self-hosting.md`](docs/user/self-hosting.md): the Docker setup, updates, backups, and what the agent may do.
- [`docs/user/check-defaults.md`](docs/user/check-defaults.md): each check, its default, and the setting that changes it.
- [`AGENTS.md`](AGENTS.md): the folders, how to run the parts without Docker, how to test. For people and for agents.
- [`docs/internals/building-on-zernio.md`](docs/internals/building-on-zernio.md): build your own on Zernio, with a small working example.
- [`CONTRIBUTING.md`](CONTRIBUTING.md): how to run the tests, send a change, report a bug, bring an idea or ask a question.
- [`SECURITY.md`](SECURITY.md): how to report a security problem. Do not open an issue or a discussion for it.
- [`LICENSE`](LICENSE) and [`TRADEMARK.md`](TRADEMARK.md): the licence of the code, and what you may do with the names and logos.

## Security

The agent has a shell. With Docker it runs as a Linux user of its own, without your keys. Without Docker it runs as you: read [`docs/user/agent-user.md`](docs/user/agent-user.md) first.

## Licence

[Apache-2.0](LICENSE). Code from others is in [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md).

The names "Madison" and "Zernio" and their logos are trademarks of Zernio. The licence does not cover them. What you may do with them is in [`TRADEMARK.md`](TRADEMARK.md).

<p align="center">
  <a href="https://zernio.com">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="docs/images/powered-by-zernio-light.svg">
      <img src="docs/images/powered-by-zernio-dark.svg" alt="Powered by Zernio" width="180">
    </picture>
  </a>
</p>
