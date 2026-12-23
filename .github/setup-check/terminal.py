#!/usr/bin/env python3
"""Runs scripts/setup of this checkout in a terminal (a pty), as a person does, with a `docker` that has the checks of the real
one for the bind mount of compose.yaml: `compose up` fails when ./company is not a folder with a madison.yaml and a git history,
open for another user. No real Docker, and no real login: the answers are typed here.

    terminal.py <checkout> typed|browser

typed: the person types the company's name. browser: `scripts/setup --browser`, which asks no name. On a Mac it runs with the
bash of the system (3.2) and the BSD commands. Exit 0 when Madison started."""
import os, pty, re, select, shutil, subprocess, sys, tempfile, time

checkout, mode = os.path.abspath(sys.argv[1]), sys.argv[2]
root = tempfile.mkdtemp(prefix="madison-terminal-")
home = os.path.join(root, "home")
clone = os.path.join(root, "madison-test")
os.makedirs(os.path.join(root, "bin"))
os.makedirs(home)

FAKE_DOCKER = r"""#!/bin/sh
here="$(cd "$(dirname "$0")" && pwd)"
echo "$PWD: $*" >> "$here/docker.log"
case "$1 $2" in
  "volume ls") exit 0 ;;
  "info "*) exit 0 ;;
  "compose up")
    folder="${MADISON_COMPANY_DIR:-}"
    [ -n "$folder" ] || folder="$(sed -n 's/^MADISON_COMPANY_DIR=//p' .env 2> /dev/null | tail -n 1)"
    [ -n "$folder" ] || folder=./company
    [ -d "$folder" ] || { echo "invalid mount config for type \"bind\": bind source path does not exist: $PWD/$folder"; exit 1; }
    [ -f "$folder/madison.yaml" ] || { echo "no madison.yaml in $folder"; exit 1; }
    [ -f "$folder/.git/HEAD" ] || { echo "no git history in $folder"; exit 1; }
    for path in "$folder" "$folder/.git"; do
      case "$(ls -ld "$path" | cut -c8-10)" in r?x) ;; *) echo "$path is closed for other users"; exit 1 ;; esac
    done
    for path in "$folder/madison.yaml" "$folder/.git/HEAD"; do
      case "$(ls -ld "$path" | cut -c8-10)" in r??) ;; *) echo "$path is closed for other users"; exit 1 ;; esac
    done
    echo "company ok" ;;
esac
exit 0
"""
with open(os.path.join(root, "bin", "docker"), "w") as f:
    f.write(FAKE_DOCKER)
os.chmod(os.path.join(root, "bin", "docker"), 0o755)

# The files of the checkout as git has them, in a folder that is no git repository of ours: a clone, as a person has it.
subprocess.run(["git", "clone", "-q", "file://" + checkout, clone], check=True)
subprocess.run(["git", "-C", clone, "checkout", "-q", "--detach"], check=True)
if os.path.exists(os.path.join(clone, "company")):
    sys.exit("a new clone has a company folder already")

env = {k: v for k, v in os.environ.items() if not k.startswith(("MADISON_", "CLAUDE_", "COMPOSE_", "GIT_"))}
env.update(HOME=home, PATH=os.path.join(root, "bin") + ":" + env["PATH"], TERM="xterm-256color", LANG="en_US.UTF-8", COLUMNS="100")
args = ["scripts/setup"] + (["--browser"] if mode == "browser" else [])

rules = [
    # The Claude login: 1, the API key, and then Enter at its prompt below (later). The check needs no real key.
    (r"Which one\? \[1\] ", "1"),
    (r"setup-token` now\? \[Y/n\] ", "n"),
    (r"Press Enter to do it later: ", ""),
    (r"company's name: ", "Zed Bikes"),
    (r"Port for the [^\n]*\]: ", ""),
]
pid, fd = pty.fork()
if pid == 0:
    try:
        os.chdir(clone)
        os.execvpe(args[0], args, env)
    finally:
        os._exit(127)
out, pending, end = "", "", time.time() + 120
status = None
while time.time() < end:
    ready, _, _ = select.select([fd], [], [], 0.5)
    if not ready:
        done, st = os.waitpid(pid, os.WNOHANG)
        if done:
            status = st
            break
        continue
    try:
        data = os.read(fd, 4096)
    except OSError:
        break
    if not data:
        break
    text = data.decode("utf8", "replace")
    out += text
    pending += text
    for pattern, answer in rules:
        if re.search(pattern, pending):
            os.write(fd, (answer + "\n").encode())
            pending = ""
            break
if status is None:
    # The loop ended without an exit: the input is closed, or it is too slow. A setup that still runs waits for an answer.
    for _ in range(20):
        done, st = os.waitpid(pid, os.WNOHANG)
        if done:
            status = st
            break
        time.sleep(0.5)
    else:
        os.kill(pid, 9)
        os.waitpid(pid, 0)
        print(re.sub(r"\x1b\[[0-9;?]*[a-zA-Z]", "", out).replace("\r", "\n"))
        sys.exit("FAILED: scripts/setup did not end in time. The output is above.")
plain = re.sub(r"\x1b\[[0-9;?]*[a-zA-Z]", "", out).replace("\r", "\n")
print(plain)
code = os.waitstatus_to_exitcode(status)
problems = []
if code != 0:
    problems.append(f"scripts/setup ended with {code}")
if "Madison is running" not in plain:
    problems.append("it did not say that Madison is running")
if not os.path.isfile(os.path.join(clone, "company", "madison.yaml")):
    problems.append("no company/madison.yaml")
log = open(os.path.join(root, "bin", "docker.log")).read() if os.path.exists(os.path.join(root, "bin", "docker.log")) else ""
if len(re.findall(r"compose up", log)) != 1:
    problems.append("compose up did not run exactly once:\n" + log)
if plain.count("Madison is running") != 2:
    # The line of the step and the title of the box.
    problems.append("the end of the output is not as expected")
yaml = open(os.path.join(clone, "company", "madison.yaml")).read() if os.path.isfile(os.path.join(clone, "company", "madison.yaml")) else ""
if mode == "typed" and "name: 'Zed Bikes'" not in yaml:
    problems.append("the name is not in madison.yaml")
if problems:
    print("FAILED: " + "; ".join(problems))
    sys.exit(1)
print(f"ok   scripts/setup in a terminal ({mode}) started Madison with a company folder")
