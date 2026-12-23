#!/usr/bin/env python3
"""Runs scripts/setup --claude-login in a terminal (a pty) of a Madison that runs, in the folder of the install. The real `claude` of
the agent's container shows its link, and refuses a made-up code. Then a second run is stopped with Ctrl+C at the same place. After
each, .env is as before and nothing is left behind. At the end, the check of the login that setup does after a good one answers: with
the made-up token of .env, Claude refuses. No real login. Exit 0 when all of it is so."""
import os, pty, re, select, subprocess, sys, time

ENDS = re.compile(r"\x1b\][^\x07\x1b]*(\x07|\x1b\\)|\x1b\[[0-9;?]*[a-zA-Z]")
QUESTION = r"in place of the token in \.env\? \[y/N\]"
LINK = r"https://(claude\.ai|claude\.com|platform\.claude\.com|console\.anthropic\.com)/\S*oauth/authorize"
CODE = r"[Pp]aste\s+code"
problems = []


def check(what, good):
    print(("ok   " if good else "FAIL ") + what)
    if not good:
        problems.append(what)


def run(answer_to_code):
    pid, fd = pty.fork()
    if pid == 0:
        os.environ["TERM"] = "xterm-256color"
        os.execvp("scripts/setup", ["scripts/setup", "--claude-login"])
    out, at, status, end, code_sent = "", 0, None, time.time() + 180, 0
    while time.time() < end:
        ready, _, _ = select.select([fd], [], [], 0.5)
        if ready:
            try:
                data = os.read(fd, 4096)
            except OSError:
                data = b""
            if not data:
                break
            out += data.decode("utf8", "replace")
        plain = ENDS.sub("", out)
        if at == 0 and re.search(QUESTION, plain):
            os.write(fd, b"y\n")
            at = 1
        elif at == 1 and re.search(CODE, plain):
            time.sleep(1)
            os.write(fd, answer_to_code)
            at, code_sent = 2, time.time()
        # A version that asks for the code again is left with Ctrl+C.
        elif at == 2 and code_sent and time.time() - code_sent > 45:
            os.write(fd, b"\x03")
            code_sent = 0
    for _ in range(60):
        done, st = os.waitpid(pid, os.WNOHANG)
        if done:
            status = os.waitstatus_to_exitcode(st)
            break
        time.sleep(0.5)
    else:
        os.kill(pid, 9)
        os.waitpid(pid, 0)
    plain = ENDS.sub("", out).replace("\r", "\n")
    print(re.sub(r"(state|code_challenge)=[^&\s]+", r"\1=...", plain))
    return status, plain


before = open(".env").read()
for name, answer in (("a made-up code", b"made-up-code#made-up-state\r"), ("Ctrl+C", b"\x03")):
    status, said = run(answer)
    check(f"{name}: Anthropic's link shows", re.search(LINK, said) is not None)
    check(f"{name}: the program asks for the code", re.search(CODE, said) is not None)
    check(f"{name}: setup ends, and not as a success ({status})", status not in (None, 0))
    check(f"{name}: no word of a good login", "Logged in" not in said)
    check(f"{name}: .env is as before", open(".env").read() == before)
    check(f"{name}: nothing is left behind", not [n for n in os.listdir(".") if n.startswith("company.setup")])

login_state = re.search(r"^login_state\(\) \{\n.*?^\}\n", open("scripts/setup").read(), re.S | re.M).group(0)


def agent_says(which):
    return subprocess.run(["bash", "-c", login_state + "login_state " + which], capture_output=True, text=True, timeout=180).stdout.strip()


state = agent_says("subscription")
check(f"before .env changes, the agent tries the subscription alone, and there is none: {state}", state == "refused")
state = agent_says("1")
check(f"the check after a login reaches the agent, and the made-up token is refused: {state}", state == "needed token settings refused")

# As the login runs, with the program's own answer: it is the user of Claude Code, and it has no login.
as_claude = ["docker", "compose", "exec", "-T", "agent", "sudo", "-n", "-u", "claude", "--", "/usr/bin/env", "-i", "HOME=/data/claude",
             "PATH=/usr/local/bin:/usr/bin:/bin"]
owner = subprocess.run(as_claude + ["id", "-un"], capture_output=True, text=True, timeout=60).stdout.strip()
check(f"it runs as the user of Claude Code: {owner}", owner == "claude")
left = subprocess.run(as_claude + ["claude", "auth", "status"], capture_output=True, text=True, timeout=60).stdout
check("no login is kept", re.search(r'"loggedIn":\s*false', left) is not None)
sys.exit(1 if problems else 0)
