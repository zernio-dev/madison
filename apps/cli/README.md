<p align="center">
  <a href="https://www.madison.sh"><img src="https://raw.githubusercontent.com/zernio-dev/madison/main/docs/images/banner-motion.webp" alt="Madison, the open source agent for paid media" width="100%"></a>
</p>

<h1 align="center">Madison</h1>

<p align="center"><strong>Madison is an open source AI agent for your Google and Meta ads</strong></p>

<p align="center">
  <a href="https://www.npmjs.com/package/@zernio/madison"><img src="https://img.shields.io/npm/v/@zernio/madison.svg" alt="npm version"></a>
  <a href="https://github.com/zernio-dev/madison/blob/main/LICENSE"><img src="https://img.shields.io/badge/license-Apache--2.0-blue.svg" alt="License"></a>
  <a href="https://github.com/zernio-dev/madison"><img src="https://img.shields.io/github/stars/zernio-dev/madison?style=flat&label=stars" alt="GitHub stars"></a>
</p>

<p align="center">
  <a href="https://www.madison.sh">Website</a> ·
  <a href="https://app.madison.sh">Try it in the cloud</a> ·
  <a href="https://github.com/zernio-dev/madison">GitHub</a> ·
  <a href="https://github.com/zernio-dev/madison/blob/main/docs/user/self-hosting.md">Docs</a>
</p>

## Quick start

```bash
npx @zernio/madison
```

This installs Madison, starts it and opens it in your browser. There you log in with Zernio, choose your model and connect your ad accounts. You edit no file.

<p align="center">
  <img src="https://raw.githubusercontent.com/zernio-dev/madison/main/docs/images/monitoring.png" alt="The Monitoring page of Madison" width="100%">
</p>

## What it does

- **Watches your ads.** It checks your Google Ads and Meta Ads accounts every hour, day and week, and shows what needs you.
- **Answers your questions.** Ask about your campaigns in a chat. It reads the numbers and shows its work.
- **Prepares changes.** It stages each ad change, and you approve or reject it. The one exception is a rule that you turn on to change ads without asking.
- **Runs on your model.** Use Claude, OpenAI or Gemini.

## Requirements

- A [Zernio](https://zernio.com) account
- A key for Claude, OpenAI or Gemini, or your own Claude or OpenAI login
- Docker 28 or later, with Compose 2.26 or later
- Node.js 20 or later, and git

Works on Mac, Linux and Windows (WSL). On Linux, use the user with the id 1000, or [start from a clone](https://github.com/zernio-dev/madison/blob/main/docs/user/self-hosting.md#start-from-a-clone).

## Commands

| Command                             | What it does                                                      |
| ----------------------------------- | ----------------------------------------------------------------- |
| `npx @zernio/madison`               | Installs Madison the first time, starts it and opens it           |
| `npx @zernio/madison start`         | Starts it again                                                   |
| `npx @zernio/madison stop`          | Stops it. Your data stays                                         |
| `npx @zernio/madison status`        | Shows what runs                                                   |
| `npx @zernio/madison@latest update` | Makes a backup, then installs the newest release                  |
| `npx @zernio/madison uninstall`     | Removes the containers. Your data, and your rules in Zernio, stay |

`npx @zernio/madison --help` lists all the options.

## Install with your agent

Claude Code, Codex or Gemini CLI can install Madison for you. [Copy the prompt](https://github.com/zernio-dev/madison#install-with-your-agent).

## Built on the Zernio Ads API

Madison works with your ad accounts through the [Zernio Ads API](https://docs.zernio.com/products/ads): one API for Google Ads, Meta Ads and more ad networks. Build your own agent on it.

## Help

[Ask a question](https://github.com/zernio-dev/madison/discussions) · [Report a bug](https://github.com/zernio-dev/madison/issues/new/choose) · [Report a security problem](https://github.com/zernio-dev/madison/blob/main/SECURITY.md)

## License

[Apache-2.0](https://github.com/zernio-dev/madison/blob/main/LICENSE)
