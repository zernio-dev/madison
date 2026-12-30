# The sandbox image of Madison cloud: one Linux sandbox per run on Cloudflare Containers, started by a
# Durable Object with the `durable_object` scheduling policy, instance `basic` (1/4 vCPU, 1 GiB, 4 GB disk).
#
# It holds the same three agent CLIs as the self-hosted agent image, at the same versions and checksums
# (infra/docker/claude-code.json, infra/docker/codex.json, infra/docker/gemini-cli.json). It holds no key and no token: the sandbox runs with
# `enableInternet: false`, and the Worker adds keys to the calls it lets out (infra/worker/src/outbound.ts).
#
# Build context: the repository root (infra/worker/wrangler.jsonc, `build_context`), with the root .dockerignore, which lets
# in the files below (wrangler's build does not read a Dockerfile.dockerignore).
#
# Claude Code: the self-hosted images do not hold it, because its licence does not clearly let others publish it
# (THIRD_PARTY_NOTICES.md). This image is never published: it is built in CI and pushed to the private Cloudflare registry of
# the account that runs the cloud, like an install on one's own server.

# The architecture of Cloudflare Containers, and of sandbox-shim.
FROM --platform=linux/amd64 mirror.gcr.io/library/node:24-trixie-slim AS base
RUN apt-get update && apt-get upgrade -y && rm -rf /var/lib/apt/lists/*

FROM base AS codex
COPY infra/docker/get-codex.mjs infra/docker/codex.json /get/
RUN node /get/get-codex.mjs amd64 /codex

FROM base AS gemini-cli
COPY infra/docker/get-gemini-cli.mjs infra/docker/gemini-cli.json /get/
RUN node /get/get-gemini-cli.mjs /gemini-cli \
  && chmod -R a+rX,go-w /gemini-cli && chmod 0755 /gemini-cli/bundle/gemini.js

FROM base AS claude-code
COPY infra/sandbox/get-claude-code.mjs infra/docker/claude-code.json /get/
RUN node /get/get-claude-code.mjs /claude-code

FROM base
# fuse3 and s3fs: the R2 mount (S3Mount of @cloudflare/sandbox). procps: ps for the meter and for a person who debugs.
RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates fuse3 git jq procps python3 s3fs tini \
  && rm -rf /var/lib/apt/lists/*
# The helper that @cloudflare/sandbox runs in the container. Its tag is the package's version (infra/worker/package.json; a
# test checks both); the digest is the one of that tag for linux/amd64.
COPY --from=docker.io/cloudflare/sandbox:1.0.3@sha256:fc1740c3cba26461f0ab1771287c84018ab2cca43a70ebb823087c85d780aaec \
  /usr/local/bin/sandbox-shim /usr/local/bin/sandbox-shim
COPY --from=codex /codex/codex /codex/codex-code-mode-host /usr/local/bin/
COPY --from=codex /codex/LICENSE /codex/NOTICE /usr/share/doc/codex/
COPY --from=gemini-cli --chown=0:0 /gemini-cli /opt/gemini-cli
COPY --from=gemini-cli --chown=0:0 /gemini-cli/LICENSE /usr/share/doc/gemini-cli/
RUN ln -s /opt/gemini-cli/bundle/gemini.js /usr/local/bin/gemini
COPY --from=claude-code --chmod=0755 /claude-code/claude /usr/local/bin/claude
COPY --chmod=0644 infra/sandbox/meter.mjs /usr/local/lib/madison/meter.mjs
# Madison itself: her instructions and skills (`defaults/`, the same public files as in the self-hosted image), the templates of a company's
# files, and the script that lays the defaults under the workspace's brain before each run, with the self-hosted code that it runs. Node
# runs the TypeScript as it is. Nothing of a workspace is in the image.
COPY defaults /opt/madison/defaults
COPY examples/company /opt/madison/examples/company
COPY infra/sandbox/agent-folder.mts /opt/madison/cloud/sandbox/
COPY apps/server/src/agent-paths.ts apps/server/src/agent-texts.ts apps/server/src/always-loaded.ts /opt/madison/apps/server/src/
COPY apps/server/src/runtime/instructions.ts /opt/madison/apps/server/src/runtime/
COPY --chmod=0644 LICENSE NOTICE THIRD_PARTY_NOTICES.md /usr/share/doc/madison/
# The agent CLIs run as `agent`, not root: Claude Code refuses to skip its prompts as root. With the `durable_object` policy a
# user sets the owner of new files and does not restrict a process (Containers docs, exec `user`): the boundary is the
# sandbox itself. /work is the sandbox's own disk: the CLI homes and their session files, lost when the sandbox stops.
RUN useradd -m -u 60002 -d /home/agent -s /bin/bash agent \
  && install -d -o agent -g agent /work /work/home
ENV DISABLE_AUTOUPDATER=1
ENTRYPOINT ["/usr/bin/tini", "--"]
# The Durable Object runs every command with exec(); the main process only keeps the sandbox up.
CMD ["sleep", "infinity"]
