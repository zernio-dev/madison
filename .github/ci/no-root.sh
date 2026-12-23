#!/usr/bin/env bash
# In cloud-deploy.yml, before the browser of the smoke test opens a page: the rest of the job cannot become root on the runner.
# The program of GitHub that runs the job keeps the job's secrets in its memory. A page that breaks the browser (Playwright starts it without
# a sandbox) has the user of the job, and only root could read that memory. So Docker is stopped, because it gives root, and `sudo` asks for a
# password, which this user does not have. That program is a .NET program: .NET also opens a socket for diagnostics and pipes for a debugger,
# where a program of the same user can ask for the memory. They are deleted. Each of the checks after that stops the smoke test.
# Only for a machine of GitHub, which is thrown away after the job.
set -euo pipefail

if [ "${GITHUB_ACTIONS:-}" != "true" ] || [ "${RUNNER_ENVIRONMENT:-}" != "github-hosted" ]; then
  echo "::error::no-root.sh changes the rights of the machine: it runs only on a machine of GitHub"
  exit 1
fi

# Where .NET puts them.
temp="${TMPDIR:-/tmp}"
# One call, because the second one has no right any more.
sudo bash -c '
  rm -f -- "$1"/dotnet-diagnostic-* "$1"/clr-debug-pipe-*
  systemctl stop docker.socket docker.service containerd.service
  find /etc/sudoers /etc/sudoers.d -type f -exec sed -i "/NOPASSWD/d" {} +
' no-root "$temp"

if sudo -n true 2> /dev/null; then
  echo "::error::The job can still become root with sudo"
  exit 1
fi
if docker ps > /dev/null 2>&1; then
  echo "::error::The job can still use Docker"
  exit 1
fi
# 0 lets a program read the memory of another one of the same user, without root.
if [ "$(sysctl -n kernel.yama.ptrace_scope)" = "0" ]; then
  echo "::error::A program can read the memory of the others on this machine"
  exit 1
fi
if compgen -G "$temp/dotnet-diagnostic-*" > /dev/null || compgen -G "$temp/clr-debug-pipe-*" > /dev/null; then
  echo "::error::A program can still ask a .NET program of this machine for its memory"
  exit 1
fi
echo "The rest of the job cannot become root"
