# The images of a self-hosted Madison. One file, two targets:
#   docker build --target web .     the web app; the scheduler runs from it too, with another command
#   docker build --target agent .   the agent service, without Claude Code: infra/docker/install-claude-code.mjs gets that from
#                                   Anthropic on the first start, because its licence does not clearly let others publish it
# No secret goes into an image: every key and token comes from the environment at start.

# Pulled through Google's public Docker Hub mirror; no login needed.
FROM mirror.gcr.io/library/node:24-trixie-slim AS base
ENV NEXT_TELEMETRY_DISABLED=1
# Debian's security updates. The Node image gets them only when it is built again.
RUN apt-get update && apt-get upgrade -y && rm -rf /var/lib/apt/lists/*

# --- web and scheduler ---

FROM base AS web-build
# The pnpm of "packageManager" in package.json.
RUN npm install --global pnpm@12.29.0
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/web/package.json apps/web/
COPY apps/scheduler/package.json apps/scheduler/
COPY packages/chat-tools/package.json packages/chat-tools/
COPY packages/config/package.json packages/config/
COPY packages/core/package.json packages/core/
COPY packages/errors/package.json packages/errors/
COPY packages/jobs/package.json packages/jobs/
# Only the packages that the web app and the scheduler need (and what they need); the lock file also names the other workspaces.
# The cache mounts keep pnpm's package store and Next's build cache between builds on this computer. They are not in any layer.
RUN --mount=type=cache,target=/pnpm-store pnpm install --frozen-lockfile --store-dir /pnpm-store --filter "@madison/web..." --filter "@madison/scheduler..."
COPY apps/web apps/web
COPY apps/scheduler apps/scheduler
COPY packages packages
# The rules for the files of Madison and of the company, and for the example product, which the Brain page shares with the agent service.
COPY apps/server/src/agent-paths.ts apps/server/src/example-product.ts apps/server/src/
# A checkout with a strict umask has files that only their owner can read. The images run as another user.
RUN chmod -R a+rX package.json apps packages
# The build renders each page up to its sign-in check, which needs its settings. These hold for this one command only: the
# image does not keep them, and the app reads the real ones when it starts.
# The build also deletes the source maps. A map holds the full text of every file that a chunk uses, so also the whole icon packs,
# and the numbers in their path data match number patterns of the company's word rules in the image scan. The app does not read
# maps at run time.
RUN --mount=type=cache,target=/app/apps/web/.next/cache,sharing=locked \
    DATABASE_URL=postgres://build@127.0.0.1:1/build \
    ZERNIO_OAUTH_CLIENT_ID=build ZERNIO_OAUTH_CLIENT_SECRET=build BETTER_AUTH_SECRET=only-for-the-build-never-at-run-time \
    pnpm --filter @madison/web build \
  && rm -rf pnpm-lock.yaml \
  && find apps/web/.next -name '*.map' -delete
# drizzle-kit writes migrations, on a developer's computer. The image does not need it, nor the older esbuild that comes with it.
# migrate.ts does not need it. pnpm has its copies, and the esbuild that they use, in its store (node_modules/.pnpm), and
# a link in packages/core.
RUN rm -rf node_modules/.pnpm/drizzle-kit@* node_modules/.pnpm/@esbuild-kit+* node_modules/.pnpm/esbuild@0.25.* \
    node_modules/.pnpm/@esbuild+*@0.25.* packages/core/node_modules/drizzle-kit

FROM base AS web
WORKDIR /app
ENV NODE_ENV=production
COPY --from=web-build /app ./
# No service here runs npm, and the packages inside npm have known vulnerabilities.
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx
# TypeScript 7 is a Go program (a development tool: the build has run). Its Go packages have known vulnerabilities, and
# `next start` and the scheduler do not use it.
RUN rm -rf node_modules/.pnpm/@typescript+*
# The licences of the code in the image ask for their text in each copy.
COPY --chmod=0644 LICENSE NOTICE THIRD_PARTY_NOTICES.md ./
# Next writes its cache here while it runs.
RUN mkdir -p apps/web/.next/cache && chown -R node:node apps/web/.next/cache
USER node
EXPOSE 3000
# Every address of the container. Who reaches the port is decided where it is published.
# It checks its settings first (packages/config/.env.schema), and stops with the name of each one that is wrong.
CMD ["sh", "-c", "node packages/config/src/cli.ts web && exec node apps/web/node_modules/next/dist/bin/next start apps/web -H 0.0.0.0"]

# --- agent ---

# The packages of the agent service only, from the root lock file. pnpm is in this stage and not in the image. The layout is flat
# (node-linker hoisted), so that the Claude Agent SDK is one folder, /app/node_modules/@anthropic-ai/claude-agent-sdk, that a volume
# can fill. Without the optional packages: they are copies of Claude Code, and the installed one is used. The Claude Agent SDK
# has the same licence as Claude Code, so its folder stays empty. The package.json of the other workspaces are not needed.
FROM base AS agent-deps
RUN npm install --global pnpm@12.29.0
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/server/package.json apps/server/
COPY packages/config/package.json packages/config/
COPY packages/errors/package.json packages/errors/
COPY packages/jobs/package.json packages/jobs/
COPY packages/chat-tools/package.json packages/chat-tools/
RUN --mount=type=cache,target=/pnpm-store \
  pnpm install --frozen-lockfile --store-dir /pnpm-store --prod --no-optional --config.node-linker=hoisted --filter "@madison/server..." \
  && rm -rf node_modules/@anthropic-ai/claude-agent-sdk && mkdir node_modules/@anthropic-ai/claude-agent-sdk \
  && chmod -R a+rX,go-w node_modules apps/server/node_modules \
  && test -f node_modules/varlock/bin/cli.js && test ! -e apps/server/node_modules/@anthropic-ai/claude-agent-sdk

# OpenAI's Codex (Apache-2.0), with a fixed version and checksum (infra/docker/codex.json). MADISON_PROVIDER=codex runs chats on it.
FROM base AS codex
ARG TARGETARCH
COPY infra/docker/get-codex.mjs infra/docker/codex.json /get/
RUN node /get/get-codex.mjs "$TARGETARCH" /codex

# Google's Gemini CLI (Apache-2.0), with a fixed version and checksum (infra/docker/gemini-cli.json). The Gemini runtime runs it.
FROM base AS gemini-cli
COPY infra/docker/get-gemini-cli.mjs infra/docker/gemini-cli.json /get/
# Its rights are set here, in a stage of its own: set in the agent stage, they would copy the whole bundle into a second layer.
RUN node /get/get-gemini-cli.mjs /gemini-cli \
  && chmod -R a+rX,go-w /gemini-cli && chmod 0755 /gemini-cli/bundle/gemini.js

FROM base AS agent-files
# Each COPY has its own layer, and none holds more than the image needs: a change in apps/web or in the docs leaves them alone.
COPY apps/server /app/apps/server
COPY packages/config /app/packages/config
COPY packages/errors /app/packages/errors
COPY packages/jobs /app/packages/jobs
COPY packages/chat-tools /app/packages/chat-tools
COPY .claude/settings.json /app/.claude/settings.json
COPY defaults /app/defaults
# pnpm-lock.yaml: infra/docker/install-claude-code.mjs reads the version and checksum of the Claude Agent SDK from it.
COPY infra/docker/agent-shell infra/docker/agent-run infra/docker/agent-start infra/docker/claude-login-browser infra/docker/install-claude-code infra/docker/install-claude-code.mjs infra/docker/claude-code.json pnpm-lock.yaml /app/
RUN chmod -R a+rX,go-w /app && chmod 0755 /app/agent-shell /app/agent-run /app/agent-start /app/claude-login-browser /app/install-claude-code

# Three Linux users, so that the agent's shell cannot get a key (docs/user/self-hosting.md, "The agent's commands"):
#   node    the service. It has every key, the data, and the company folder with its git history.
#   claude  Claude Code. It has the Claude login, and for the MCP servers only keys of the service's proxy.
#   agent   every shell command of the agent. It has no key.
FROM base AS agent
# The service's user id, for the files Madison writes in the mounted company folder.
ARG MADISON_UID=1000
# No curl: nothing here needs it, and Debian leaves its known vulnerabilities open. (git brings a libcurl of its own.)
RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates git jq procps python3 sudo tini \
  && rm -rf /var/lib/apt/lists/*
# Nothing here runs npm or npx, and the packages inside npm have known vulnerabilities.
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx
# Claude Code is in a volume on /opt/claude-code. root writes there, and the other users may only run it.
RUN mkdir /opt/claude-code && ln -s /opt/claude-code/claude /usr/local/bin/claude
# Codex is in the image: its licence lets others publish it. It is below /usr, so the step below closes it too.
COPY --from=codex /codex/codex /codex/codex-code-mode-host /usr/local/bin/
COPY --from=codex /codex/LICENSE /codex/NOTICE /usr/share/doc/codex/
# The Gemini CLI is in the image too: its licence lets others publish it. It is a script, so it runs as node, which the step
# below closes. Only root may change its files; every user may read and run them.
COPY --from=gemini-cli --chown=0:0 /gemini-cli /opt/gemini-cli
COPY --from=gemini-cli --chown=0:0 /gemini-cli/LICENSE /usr/share/doc/gemini-cli/
RUN ln -s /opt/gemini-cli/bundle/gemini.js /usr/local/bin/gemini
# Linux closes /proc/<pid>/environ of a program that its user may run but not read. With it, Claude Code cannot be talked
# into reading its own login there. The service and Claude Code pass their environment on to the programs they start, so
# this is every compiled program in the image. A script counts as the program that runs it.
# Then only sudo keeps the right to change the user: infra/docker/sudoers says who may become whom.
RUN find /usr -xdev -type f -perm /111 -perm /044 ! -name '*.so' ! -name '*.so.*' -exec sh -c \
  'for f; do if [ "$(head -c 4 "$f" | tail -c 3)" = ELF ]; then chown root:root "$f"; chmod go-rw "$f"; fi; done' sh {} + \
  && find / -xdev -type f -perm /6000 -exec chmod a-s {} + \
  && chmod 4711 /usr/bin/sudo
WORKDIR /app
COPY --from=agent-deps /app/node_modules /app/node_modules
COPY --from=agent-deps /app/apps/server/node_modules /app/apps/server/node_modules
COPY --from=agent-files /app /app
COPY --chmod=0644 LICENSE NOTICE THIRD_PARTY_NOTICES.md /app/
COPY --chown=root:root --chmod=0440 infra/docker/sudoers /etc/sudoers
# /company belongs to another user on some hosts, and git refuses such a folder otherwise.
# Publishing a learning makes a commit, and git needs a name for who commits; the company repository's own setting wins.
RUN visudo -c \
  && git config --system --add safe.directory '*' \
  && git config --system user.name Madison && git config --system user.email madison@localhost \
  && usermod -d /data/service node \
  && if [ "$MADISON_UID" != 1000 ]; then usermod -u "$MADISON_UID" node; fi \
  && install -d -o node -g node -m 0700 /service && install -d -o node -g node /service/company \
  && ln -s /service/company /company
# The company folder is mounted on /company, so in a folder that only the service can enter. The rights of the mounted
# files do not count for that: Docker Desktop on a Mac does not keep their owner.
# The data, one folder for each user. `claude` and `agent` share the group `chats`, for the files of a chat; only `claude`
# is in the group `claude`.
RUN groupadd -g 60000 chats && groupadd -g 60001 claude \
  && useradd -M -u 60001 -g chats -G claude -d /data/claude -s /bin/bash claude \
  && useradd -M -u 60002 -g chats -d /data/agent -s /bin/bash agent \
  && install -d -o root -g root -m 0755 /data \
  && install -d -o node -g node -m 0700 /data/service \
  && install -d -o agent -g chats -m 0700 /data/agent \
  && install -d -o node -g claude -m 2750 /data/run \
  && install -d -o node -g node -m 0755 /data/work \
  && install -d -o claude -g chats -m 0755 /data/work/chats \
  && install -d -o root -g claude -m 1770 /data/claude \
  && for f in .bash_profile .bashrc .bash_logout; do install -o root -g root -m 0644 /dev/null /data/claude/$f; done
# /data/claude above: Claude Code starts a login shell with its whole environment, so the files that this shell reads are
# root's, and in a folder with the sticky bit only root can replace them.
# The service's env file is in no folder that another user can write.
ENV NODE_ENV=production \
    MADISON_AGENTD_ENV_FILE=/etc/madison-agentd/env \
    SHELL=/bin/bash \
    MADISON_AGENT_HOST=0.0.0.0 \
    MADISON_COMPANY_DIR=/company \
    CODE_REPO_URL= \
    AGENT_USER=claude \
    AGENT_HOME=/data/claude \
    AGENT_PATH=/usr/local/bin:/usr/bin:/bin \
    AGENT_CLAUDE_EXECUTABLE=/usr/local/bin/claude \
    AGENT_RUN_DIR=/data/run \
    AGENT_CLAUDE_LOGIN=service \
    AGENT_SHELL_USER=agent \
    AGENT_MCP_PROXY=on \
    WORKTREES_DIR=/data/work/chats \
    CLAUDE_CODE_SHELL_PREFIX=/app/agent-shell \
    DISABLE_AUTOUPDATER=1
USER node
VOLUME /data
EXPOSE 8787
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["/app/agent-start"]
HEALTHCHECK --interval=10s --timeout=5s --start-period=60s --retries=6 \
  CMD ["node", "--disable-sigusr1", "-e", "fetch('http://127.0.0.1:' + (process.env.PORT || 8787) + '/health').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
