#!/bin/sh
# Installs Madison from a release, with no Node: the script is a file of the GitHub release, and one command runs it.
#
#   curl -fsSL https://github.com/zernio-dev/madison/releases/latest/download/install.sh | sh
#   curl -fsSL https://github.com/zernio-dev/madison/releases/latest/download/install.sh | sh -s -- --yes --company "Acme Co" \
#     --zernio-key-file key.txt --claude-api-key-file anthropic.txt
#
# What it does, in this order, and it stops at the first thing that is wrong:
#   1. checks Docker (Compose 2.26 or later), git, bash, tar and curl, before it downloads anything
#   2. downloads the release archive of ITS OWN version and the file SHA256SUMS from the GitHub release, and checks the checksum
#   3. checks the list of the archive, and takes out only the files that an install needs, into ~/madison (or --dir, or MADISON_DIR)
#   4. runs the release's own `scripts/setup --web --open`, which makes the settings and the company folder, starts Madison, and
#      opens the web app in the browser once it answers. The browser asks for the rest: the Zernio key, the company name, an
#      Anthropic API key, and what to do with the data of an earlier Madison. (--terminal: `scripts/setup --browser`, which asks
#      for the Claude login in the terminal. --yes: no questions, and no browser.)
#   5. prints the address of the web app
# It is the same install as `npx @zernio/madison` (apps/cli). Setup reads the terminal (/dev/tty), because the script itself is
# the input of `sh`: --terminal asks there, and the web flow waits there for the browser's choice about earlier data.
#
# The version is pinned by the release workflow (scripts/release/release-assets): the placeholder in the next block is replaced by the
# version of the tag. A copy that is not from a release stops. SHA256SUMS comes from the same place as the archive: it finds a
# broken or cut download, and not a release that someone replaced. HTTPS and GitHub are what you trust.
#
# A secret is never taken from the command line (it would show in `ps` and in the shell history): only from a file or from the
# environment (ZERNIO_API_KEY, ANTHROPIC_API_KEY, CLAUDE_CODE_OAUTH_TOKEN).
#
# POSIX sh: it runs with dash, with the bash 3.2 of a Mac, and with bash. All the work is in main(), which is called on the last
# line: a download that is cut runs nothing. MADISON_RELEASE_URL (https, or http on this computer) is for the tests: it replaces
# the folder of the release files.
MADISON_PINNED_VERSION='@PINNED_VERSION@'

REPO=zernio-dev/madison
MARKER=.madison-release
# What an install takes from the archive: these files, and everything under these folders. `--list-files` prints them, and
# scripts/release/release-assets makes the archive from the same list.
FILES='compose.yaml .env.example LICENSE NOTICE scripts/setup scripts/backup scripts/restore scripts/backup-lib.sh scripts/backup_files.py scripts/new-owner scripts/new-owner.sql'
FOLDERS='examples/company defaults docs/user'
# Without these the archive is not a Madison release.
REQUIRED='compose.yaml scripts/setup examples/company/madison.yaml'
# The last word of the last line. A script that was cut cannot end with it.
END_WORD=--end-of-madison-install-script
NO_SECRET='Do not give a secret in the command line: it shows in `ps` and in the shell history. Put it in a file and use --zernio-key-file <path>, --claude-api-key-file <path> or --claude-token-file <path>, or set ZERNIO_API_KEY, ANTHROPIC_API_KEY or CLAUDE_CODE_OAUTH_TOKEN.'

# Names that the caller may have exported: the secrets of this run must not go on to the programs that it starts.
unset ZERNIO_KEY ANTHROPIC_KEY CLAUDE_TOKEN SECRET_VALUE OPENAI_FROM_ENV GEMINI_FROM_ENV
TMP=
YES=
WEB=
TERMINAL=
FRESH=
OPEN=1
DIR_ARG=
# Set once the folder is known; until then provider_now reads the folder that the options name. Unset: a caller's export of it
# neither steers that read nor goes on to the programs that this script starts.
unset DIR
COMPANY=
PROVIDER=
KEY_FILE=
API_KEY_FILE=
TOKEN_FILE=
LIST=
SEEN_END=
SECRET_VALUE=

say() { printf '%s\n' "$*"; }
fail() {
  printf 'madison install: %s\n' "$1" >&2
  exit "${2:-1}"
}
usage_error() {
  printf 'madison install: %s\n' "$1" >&2
  exit 2
}

# Removes the temporary folder that this script made, and only that folder.
cleanup() {
  [ -n "$TMP" ] || return 0
  case ${TMP##*/} in
    madison-install.??????) [ -d "$TMP" ] && [ ! -L "$TMP" ] && rm -rf "$TMP" ;;
  esac
  TMP=
}

help_text() {
  cat << 'HELP'
Madison: install it on your computer.

  curl -fsSL https://github.com/zernio-dev/madison/releases/latest/download/install.sh | sh
  curl -fsSL https://github.com/zernio-dev/madison/releases/latest/download/install.sh | sh -s -- [options]

With no options, the terminal asks nothing: the browser opens and asks for your Zernio login, your company name and an
Anthropic API key.

  --dir <folder>               where Madison lives (default: ~/madison, or MADISON_DIR)
  --company <name>             your company's name, with --yes or --terminal (or MADISON_COMPANY_NAME)
  --provider <name>            the model provider, with --yes or --terminal: claude (the default), codex (OpenAI) or gemini
                               (or MADISON_PROVIDER). With codex or gemini no Claude login is needed: Codex takes
                               OPENAI_API_KEY or its own sign-in, Gemini takes GEMINI_API_KEY or a key in the browser.
  --no-open                    do not open the browser
  --terminal                   ask for the Claude login in the terminal; the browser asks for Zernio and the name
  --fresh                      delete the data of Madison on this computer first: it says what goes, and you type delete
  --yes                        ask nothing, and finish the set-up with no browser (for an agent or a script):
  --zernio-key-file <path>     the Zernio API key, from a file (or ZERNIO_API_KEY): Madison signs in with it, so you are the owner
  --claude-api-key-file <path> the Claude login, recommended: an Anthropic API key, from a file (or ANTHROPIC_API_KEY)
  --claude-token-file <path>   or the token of `claude setup-token`, for personal use by the one person who runs Madison,
                               from a file (or CLAUDE_CODE_OAUTH_TOKEN). With both, the API key wins.

A secret is never taken from the command line. You need Docker 28 or later, with Compose 2.26 or later, git, bash, tar and
curl, on Linux or a Mac. On Windows, use WSL.
HELP
}

secret_shape() {
  case $1 in
    # sk- also covers OpenAI keys (sk-proj-…), and AIza or AQ. is the start of a Google (Gemini) key.
    sk-* | sk_* | zk_* | AIza* | AQ.* | *=sk-* | *=sk_* | *=zk_* | *=AIza* | *=AQ.*) return 0 ;;
  esac
  return 1
}

parse_args() {
  while [ $# -gt 0 ]; do
    arg=$1
    has_value=
    value=
    name=$arg
    case $arg in
      --*=*)
        name=${arg%%=*}
        value=${arg#*=}
        has_value=1
        ;;
    esac
    if secret_shape "$arg"; then usage_error "$NO_SECRET"; fi
    takes=
    case $name in
      --zernio-key | --zernio-api-key | --api-key | --key | --claude-api-key | --anthropic-api-key | --claude-token | --token | --oauth-token | --openai-api-key | --openai-key | --gemini-api-key | --gemini-key) usage_error "$NO_SECRET" ;;
      --help | -h | help)
        help_text
        exit 0
        ;;
      --yes | -y) YES=1 ;;
      --web) WEB=1 ;;
      --terminal) TERMINAL=1 ;;
      --fresh) FRESH=1 ;;
      --no-open) OPEN= ;;
      --list-files) LIST=1 ;;
      "$END_WORD") SEEN_END=1 ;;
      --dir | --company | --name | --provider | --zernio-key-file | --claude-api-key-file | --claude-token-file) takes=1 ;;
      *) usage_error "I do not know \"$arg\". Run it with --help." ;;
    esac
    if [ -n "$takes" ]; then
      if [ -z "$has_value" ]; then
        [ $# -ge 2 ] || usage_error "$name needs a value"
        case $2 in --*) usage_error "$name needs a value" ;; esac
        value=$2
        shift
      fi
      [ -n "$value" ] || usage_error "$name needs a value"
      if secret_shape "$value"; then usage_error "$NO_SECRET"; fi
      case $name in
        --dir) DIR_ARG=$value ;;
        --company | --name) COMPANY=$value ;;
        --provider)
          case $value in
            claude | codex | gemini) PROVIDER=$value ;;
            *) usage_error "--provider is claude, codex or gemini, not \"$value\"." ;;
          esac
          ;;
        --zernio-key-file) KEY_FILE=$value ;;
        --claude-api-key-file) API_KEY_FILE=$value ;;
        --claude-token-file) TOKEN_FILE=$value ;;
      esac
    fi
    shift
  done
}

# A secret from a file: one value, no spaces, only the characters of a key. Sets SECRET_VALUE. Never prints the value.
secret_from_file() {
  { [ -f "$1" ] && [ -r "$1" ]; } || fail "The file of $2 cannot be read: $1"
  # One line, with no space around it (a Windows line end too): sed trims each line, and a second line is refused below.
  SECRET_VALUE=$(sed 's/^[[:space:]]*//;s/[[:space:]]*$//' "$1")
  check_secret "$2" "$1"
}
# The model provider of this run as setup sees it: MADISON_PROVIDER in the .env of the install folder wins (a second run), then
# --provider, then MADISON_PROVIDER of the terminal. .env is read as setting_of of scripts/setup reads it. Printed, not checked.
provider_now() {
  pn_dir=${DIR:-${DIR_ARG:-${MADISON_DIR:-}}}
  # With no folder named and no HOME there is no folder to read (the install stops for that later).
  if [ -z "$pn_dir" ] && [ -n "${HOME:-}" ]; then pn_dir=$HOME/madison; fi
  case $pn_dir in '' | /*) ;; *) pn_dir=$PWD/$pn_dir ;; esac
  pn_value=
  if [ -n "$pn_dir" ] && [ -f "$pn_dir/.env" ]; then
    pn_value=$(LC_ALL=C sed -n -E "s/^[[:space:]]*(export[[:space:]]+)?MADISON_PROVIDER[[:space:]]*=[[:space:]]*//p" "$pn_dir/.env" 2> /dev/null | tail -n 1 |
      LC_ALL=C sed -E -e 's/^#.*//' -e 's/[[:space:]]+#.*//' -e 's/[[:space:]]+$//' -e "s/^\"(.*)\"\$/\\1/" -e "s/^'(.*)'\$/\\1/")
  fi
  printf '%s\n' "${pn_value:-${PROVIDER:-${MADISON_PROVIDER:-}}}"
}

# The model provider of this run is codex or gemini: no Claude login is needed then.
other_provider() {
  case $(provider_now) in codex | gemini) return 0 ;; esac
  return 1
}

# A Claude value of the environment, on codex or gemini: one that is not a word of 8 to 400 characters is left out with a note, as
# setup does (it may be of other work); else check_secret. Usage: claude_env_secret <what> <variable>, with SECRET_VALUE set.
claude_env_secret() {
  if other_provider; then
    case $SECRET_VALUE in
      '' | *[!A-Za-z0-9._~+/=-]*) SECRET_VALUE= ;;
    esac
    if [ ${#SECRET_VALUE} -lt 8 ] || [ ${#SECRET_VALUE} -gt 400 ]; then
      say "Note: $2 of this terminal is not one word of 8 to 400 characters, so it is left out. The model provider does not need it."
      SECRET_VALUE=
      return 0
    fi
  fi
  check_secret "$1" "$2"
}

check_secret() {
  # An empty value or a line with spaces is not a key. The characters keep the JSON body of the sign-in whole.
  case $SECRET_VALUE in
    '' | *[!A-Za-z0-9._~+/=-]*) fail "The value of $1 must be one word of 8 to 400 characters, with no spaces. Where: $2" ;;
  esac
  [ ${#SECRET_VALUE} -ge 8 ] && [ ${#SECRET_VALUE} -le 400 ] || fail "The value of $1 must be one word of 8 to 400 characters, with no spaces. Where: $2"
}

# An Anthropic API key: the same two functions as in scripts/setup (scripts/anthropic-key.test.mjs compares them).
api_key_ok() {
  case "$1" in sk-ant-oat* | sk-ant-admin*) return 1 ;; sk-ant-*) ;; *) return 1 ;; esac
  case "$1" in *[!A-Za-z0-9_-]*) return 1 ;; esac
  [ "${#1}" -ge 20 ] && [ "${#1}" -le 610 ]
}
# Why a value is not one, for the person. It never repeats the value.
api_key_problem() {
  case "$1" in
    sk-ant-oat*) echo 'It is the token of a Claude subscription, not an API key' ;;
    sk-ant-admin*) echo 'It is an Admin API key, which cannot call Claude. Make an API key in the Anthropic Console, under API keys' ;;
    *) echo 'A key starts with sk-ant-, and has no spaces' ;;
  esac
}

have() { command -v "$1" > /dev/null 2>&1; }

# The page of Docker Desktop for this system. Madison never installs Docker itself.
docker_link() {
  case $(uname -s) in
    Darwin) say https://docs.docker.com/desktop/setup/install/mac-install/ ;;
    *) say https://docs.docker.com/desktop/setup/install/linux/ ;;
  esac
}

# The program that opens a page in the browser: `open` on a Mac, `xdg-open` on Linux with a display. Fails when there is none, as
# on a server with no screen.
opener() {
  case $(uname -s) in
    Darwin) have open && say open ;;
    *) [ -n "${DISPLAY:-}${WAYLAND_DISPLAY:-}" ] && have xdg-open && say xdg-open ;;
  esac
}

# Prints one plain message and returns 1 when Docker does not work; returns 0 when it does.
docker_problem() {
  link=$(docker_link)
  if [ "$(uname -s)" = Darwin ]; then
    program='Docker Desktop'
    where=" $link"
  else
    program=it
    where="
  On a server, Docker Engine: https://docs.docker.com/engine/install/
  On a desktop, Docker Desktop: $link"
  fi
  if ! have docker; then
    say "Docker is not installed. Install $program, start it, and run this again:$where"
    return 1
  fi
  if ! docker info > /dev/null 2>&1; then
    if [ "$program" = it ]; then
      say 'Docker is installed, but it does not answer. Start Docker. If it runs, let your user use it: sudo usermod -aG docker $USER, then log out, log in, and run this again.'
    else
      say 'Docker is installed, but it does not answer. Start Docker Desktop, and run this again.'
    fi
    return 1
  fi
  compose=$(docker compose version --short 2> /dev/null) || compose=
  compose=${compose#v}
  major=${compose%%.*}
  rest=${compose#*.}
  minor=${rest%%[!0-9]*}
  case $major in '' | *[!0-9]*) major= ;; esac
  case $minor in '' | *[!0-9]*) minor= ;; esac
  if [ -z "$major" ] || [ -z "$minor" ] || [ "$compose" = "$major" ]; then
    say "Docker Compose is missing. Madison needs Compose 2.26 or later:$where"
    return 1
  fi
  if [ "$major" -lt 2 ] || { [ "$major" -eq 2 ] && [ "$minor" -lt 26 ]; }; then
    say "Docker Compose $major.$minor is too old. Madison needs 2.26 or later:$where"
    return 1
  fi
  return 0
}

# Before version 28, Docker on Linux lets other computers of the network reach a port that is published on 127.0.0.1 only.
old_docker() {
  engine=$(docker version --format '{{.Server.Version}} {{.Server.Platform.Name}}' 2> /dev/null) || return 0
  # Docker Desktop keeps its engine in a machine of its own.
  case $engine in *'Docker Desktop'*) return 0 ;; esac
  engine=${engine%% *}
  major=${engine%%.*}
  case $engine in *[!0-9A-Za-z.+~-]*) return 0 ;; esac
  case $major in '' | *[!0-9]* | "$engine") return 0 ;; esac
  # No Docker has a version from 2 to 16: such a number is the one of Podman.
  [ "$major" -ge 28 ] || [ "$major" -lt 17 ] || say "Docker $engine is old: other machines in your network can reach Madison. Update Docker to 28 or later." >&2
}

need_tools() {
  case $(uname -s) in
    Linux | Darwin) ;;
    *) fail 'Madison installs on Linux and on a Mac. On Windows, use WSL (Windows Subsystem for Linux), and run this there.' ;;
  esac
  # First, before Docker: scripts/setup refuses root anyway, also in a clone.
  if [ "$(uname -s)" = Linux ] && [ "$(id -u)" = 0 ]; then
    fail 'Run this as the normal user with the id 1000, not as root. `id -nu 1000` says its name; if there is none, make one (adduser madison). If git or Docker is missing, install it now, as root (Docker: https://docs.docker.com/engine/install/). Let that user run Docker (usermod -aG docker <its name>), log in as that user, and run this again.'
  fi
  have curl || fail 'The program `curl` is missing, and the install needs it.'
  have tar || fail 'The program `tar` is missing, and the install needs it.'
  have sha256sum || have shasum || fail 'The program `sha256sum` (or `shasum`) is missing, and the install needs it to check the download.'
  # No Docker: the page of Docker Desktop opens for a person, never for an agent. The address is one of this script.
  if ! have docker && [ -n "$OPEN" ] && [ -z "$YES" ] && cmd=$(opener); then
    "$cmd" "$(docker_link)" > /dev/null 2>&1 < /dev/null || true
  fi
  problem=$(docker_problem) || fail "$problem"
  have bash || fail 'The program `bash` is missing, and the install needs it.'
  # Not only its name: a Mac without Apple's developer tools has a `git` that does nothing but ask to install them.
  git --version > /dev/null 2>&1 ||
    fail 'The program `git` is missing, and the install needs it: Madison keeps your company folder in a git repository.'
  if [ "$(uname -s)" = Linux ]; then
    uid=$(id -u)
    if [ "$uid" != 1000 ] && [ "${MADISON_UID:-}" != "$uid" ]; then
      fail "The ready-made images are for the user 1000, and you are user $uid. Install from a clone, which builds the images on this computer: https://github.com/zernio-dev/madison/blob/main/docs/user/self-hosting.md#start-from-a-clone . Or set MADISON_UID=$uid when images for your user are on this computer."
    fi
    old_docker
  fi
}

# empty, release (made by this script or by `npx @zernio/madison`, complete), partial (made by it, stopped halfway), clone (Madison
# files that it did not make, such as a git clone) or other.
folder_state() {
  if [ ! -e "$1" ]; then
    echo empty
    return
  fi
  if [ ! -d "$1" ]; then
    echo other
    return
  fi
  complete=
  if [ -f "$1/compose.yaml" ] && [ -f "$1/scripts/setup" ]; then complete=1; fi
  if [ -e "$1/$MARKER" ]; then
    if [ -n "$complete" ]; then echo release; else echo partial; fi
  elif [ -n "$complete" ]; then
    echo clone
  elif [ -z "$(ls -A "$1")" ]; then
    echo empty
  else
    echo other
  fi
}

# The version that a compose.yaml starts: ${MADISON_VERSION:-0.1.0}
compose_version() {
  sed -n 's/.*MADISON_VERSION:-\([0-9][0-9]*\.[0-9][0-9]*\.[0-9][0-9]*\)}.*/\1/p' "$1" 2> /dev/null | sort -u | head -n 1
}

# 0 when $1 is a path that an install takes.
wanted() {
  for f in $FILES; do [ "$1" = "$f" ] && return 0; done
  for d in $FOLDERS; do
    case $1 in "$d"/*) return 0 ;; esac
  done
  return 1
}

fetch() {
  case $1 in
    https://*) curl -fsSL --proto '=https' --proto-redir '=https' --retry 3 --connect-timeout 20 --max-time 900 --max-filesize 314572800 -o "$2" "$1" ;;
    *) curl -fsSL --retry 3 --connect-timeout 20 --max-time 900 --max-filesize 314572800 -o "$2" "$1" ;;
  esac
}

sha256_of() {
  if have sha256sum; then sha256sum "$1" | cut -d ' ' -f 1; else shasum -a 256 "$1" | cut -d ' ' -f 1; fi
}

# Downloads the archive and SHA256SUMS of this version into $TMP, and checks the checksum. Writes nothing else.
get_release() {
  base=${MADISON_RELEASE_URL:-https://github.com/$REPO/releases/download/v$VERSION}
  case $base in
    https://* | http://127.0.0.1/* | http://127.0.0.1:* | http://localhost/* | http://localhost:*) ;;
    *) fail 'MADISON_RELEASE_URL must be an https address.' ;;
  esac
  say "Getting Madison $VERSION ..."
  fetch "$base/SHA256SUMS" "$TMP/SHA256SUMS" || fail "I could not download $base/SHA256SUMS. Check your connection, and that the release v$VERSION exists: https://github.com/$REPO/releases"
  fetch "$base/$ARCHIVE" "$TMP/$ARCHIVE" || fail "I could not download $base/$ARCHIVE. Check your connection."
  expected=$(awk -v n="$ARCHIVE" '$2 == n || $2 == "*" n { print $1 }' "$TMP/SHA256SUMS")
  case $expected in
    '' | *[!0-9a-f]*) fail "SHA256SUMS has no checksum for $ARCHIVE. Nothing was changed." ;;
  esac
  [ ${#expected} -eq 64 ] || fail "SHA256SUMS has no checksum for $ARCHIVE. Nothing was changed."
  [ "$(sha256_of "$TMP/$ARCHIVE")" = "$expected" ] || fail "The download does not have the checksum of this release. Nothing was changed."
}

unsafe() { fail "The archive has a name that this program does not take: $1. Nothing was changed."; }

# Reads the list of the archive and stops on anything that is not exactly what an install takes. Writes $TMP/files: the paths of
# the files, without the top folder.
check_archive() {
  tar -tzf "$TMP/$ARCHIVE" > "$TMP/names" 2> /dev/null || fail 'The archive cannot be read. Nothing was changed.'
  tar -tvzf "$TMP/$ARCHIVE" > "$TMP/types" 2> /dev/null || fail 'The archive cannot be read. Nothing was changed.'
  n_names=$(wc -l < "$TMP/names" | tr -d ' ')
  n_types=$(wc -l < "$TMP/types" | tr -d ' ')
  [ "$n_names" -eq "$n_types" ] && [ "$n_names" -gt 0 ] || fail 'The archive has a name that this program cannot read. Nothing was changed.'
  : > "$TMP/files"
  top=
  while IFS= read -r name <&3 && IFS= read -r line <&4; do
    case $name in
      '' | /* | ../* | */../* | */.. | .. | ./* | */./* | */.) unsafe "$name" ;;
      *[!A-Za-z0-9._/-]*) unsafe "$name" ;;
    esac
    kind=${line%"${line#?}"}
    name=${name%/}
    first=${name%%/*}
    case $first in -*) unsafe "$name" ;; esac
    [ -n "$top" ] || top=$first
    [ "$first" = "$top" ] || fail 'The archive has more than one top folder. Nothing was changed.'
    if [ "$name" = "$first" ]; then
      [ "$kind" = d ] || fail 'The archive is not a Madison release. Nothing was changed.'
      continue
    fi
    rel=${name#*/}
    case $kind in
      d) continue ;;
      -) ;;
      *) fail "The archive has a link or a special file: $rel. Nothing was changed." ;;
    esac
    wanted "$rel" || fail "The archive has a file that an install does not take: $rel. Nothing was changed."
    printf '%s\n' "$rel" >> "$TMP/files"
  done 3< "$TMP/names" 4< "$TMP/types"
  for path in $REQUIRED; do
    grep -qxF "$path" "$TMP/files" || fail 'This archive is not a Madison release. Nothing was changed.'
  done
}

# Takes the files out of the archive into a staging folder, checks them again there, and puts them in $DIR: the marker first,
# compose.yaml last, so that a stop halfway is not taken for a finished install.
extract() {
  stage=$TMP/stage
  mkdir "$stage" || fail 'I could not write in the temporary folder. Nothing was changed.'
  tar -xzf "$TMP/$ARCHIVE" -C "$stage" --strip-components=1 2> /dev/null || fail 'The archive cannot be read. Nothing was changed.'
  [ -z "$(find "$stage" ! -type f ! -type d)" ] || fail 'The archive has a file that is not a plain file. Nothing was changed.'
  [ "$(find "$stage" -type f | wc -l | tr -d ' ')" -eq "$(wc -l < "$TMP/files" | tr -d ' ')" ] || fail 'The archive has more files than its list. Nothing was changed.'
  found=$(compose_version "$stage/compose.yaml")
  [ "$found" = "$VERSION" ] || fail "This archive is not Madison $VERSION. Nothing was changed."
  mkdir -p "$DIR" || fail "I could not make $DIR."
  not_link "$DIR/$MARKER"
  printf '%s\n' "$VERSION" > "$DIR/$MARKER" || fail "I could not write in $DIR."
  # A file that cannot be written stops here, before compose.yaml: without it the folder is a half install, and a second run finishes it.
  while IFS= read -r file; do
    [ "$file" = compose.yaml ] || place "$file"
  done < "$TMP/files"
  place compose.yaml
}

not_link() {
  if [ -L "$1" ]; then fail "$1 is a link. Madison does not write through a link: remove it, or use another folder with --dir."; fi
}

# Puts one file of the staging folder in $DIR. Not through a link of the install folder.
place() {
  path=$DIR
  rest=$1
  while [ -n "$rest" ]; do
    part=${rest%%/*}
    case $rest in */*) rest=${rest#*/} ;; *) rest= ;; esac
    path=$path/$part
    not_link "$path"
  done
  mkdir -p "$(dirname "$DIR/$1")" || fail "I could not make the folder of $DIR/$1."
  # A file is written whole or not at all: a stop in the middle of the copy leaves only the .madison-tmp file, never a cut compose.yaml.
  not_link "$DIR/$1.madison-tmp"
  cp "$TMP/stage/$1" "$DIR/$1.madison-tmp" || fail "I could not write $DIR/$1."
  if [ -x "$TMP/stage/$1" ]; then chmod +x "$DIR/$1.madison-tmp" || fail "I could not make $DIR/$1 run."; fi
  mv -f "$DIR/$1.madison-tmp" "$DIR/$1" || fail "I could not write $DIR/$1."
}

# The address of the web app, from `docker compose ps`. Empty when the port cannot be read.
web_url() {
  ps_json=$(cd "$DIR" && docker compose ps --format json web 2> /dev/null) || ps_json=
  port=$(printf '%s\n' "$ps_json" | grep -o '"URL":"127\.0\.0\.1","TargetPort":[0-9]*,"PublishedPort":[0-9]*' | head -n 1 | sed 's/.*"PublishedPort"://')
  [ -z "$port" ] || echo "http://127.0.0.1:$port"
}

# The release's own setup: it makes what is missing, asks only what it must, and starts Madison. The web flow (the default) asks
# nothing and opens the browser itself; --terminal asks for the Claude login in the terminal, and the Zernio key waits for the
# browser; --yes asks nothing. The Zernio key never goes to setup or to compose: compose would put it in a container.
run_setup() {
  if [ -n "$WEB" ]; then set -- scripts/setup --web; else set -- scripts/setup --browser; fi
  if [ -n "$YES" ]; then set -- "$@" --yes; fi
  if [ -n "$WEB" ] && [ -n "$OPEN" ]; then set -- "$@" --open; fi
  if [ -n "$FRESH" ]; then set -- "$@" --fresh; fi
  (
    cd "$DIR" || exit 1
    if [ -n "$COMPANY" ]; then
      MADISON_COMPANY_NAME=$COMPANY
      export MADISON_COMPANY_NAME
    fi
    if [ -n "$PROVIDER" ]; then
      MADISON_PROVIDER=$PROVIDER
      export MADISON_PROVIDER
    fi
    if [ -n "$ANTHROPIC_KEY" ]; then
      ANTHROPIC_API_KEY=$ANTHROPIC_KEY
      export ANTHROPIC_API_KEY
    fi
    if [ -n "$CLAUDE_TOKEN" ]; then
      CLAUDE_CODE_OAUTH_TOKEN=$CLAUDE_TOKEN
      export CLAUDE_CODE_OAUTH_TOKEN
    fi
    if [ -n "$OPENAI_FROM_ENV" ]; then
      OPENAI_API_KEY=$OPENAI_FROM_ENV
      export OPENAI_API_KEY
    fi
    if [ -n "$GEMINI_FROM_ENV" ]; then
      GEMINI_API_KEY=$GEMINI_FROM_ENV
      export GEMINI_API_KEY
    fi
    if [ -n "$YES" ]; then exec bash "$@" < /dev/null; fi
    # The questions, and the web flow's wait for the browser's choice, read the terminal. With none (a script), the web flow asks
    # nothing and does not wait.
    if (: < /dev/tty) 2> /dev/null; then exec bash "$@" < /dev/tty; fi
    exec bash "$@" < /dev/null
  )
}

# What an agent does in place of the browser: signs in with the Zernio key (the first valid key is the owner).
sign_in() {
  url=$1
  tries=0
  # The two calls to this computer ask no proxy and no ~/.curlrc (-q first): the key must not go anywhere but to the web app.
  until curl -q --noproxy '*' -s -o /dev/null --max-time 5 "$url"; do
    tries=$((tries + 1))
    [ "$tries" -lt 30 ] || fail "Madison does not answer at $url. Run \`docker compose ps\` in $DIR."
    sleep 1
  done
  # printf is a part of the shell: the key is not in the command line of any program. The characters of a key need no escape.
  code=$(printf '{"key":"%s"}' "$ZERNIO_KEY" | curl -q --noproxy '*' -s -o "$TMP/signin" -w '%{http_code}' --max-time 30 -X POST -H 'content-type: application/json' --data-binary @- "$url/api/auth/sign-in/local") || code=000
  case $code in
    2??) ;;
    *)
      said=$(sed -n 's/.*"message":"\([^"]*\)".*/\1/p' "$TMP/signin" 2> /dev/null | head -n 1 | cut -c 1-300)
      # The words of the page, and never the key, whatever the page says.
      case $said in *"$ZERNIO_KEY"*) said= ;; esac
      fail "Madison did not take the Zernio key ($code).${said:+ $said}"
      ;;
  esac
  say 'Owner: logged in with your Zernio key.'
  if [ -n "$COMPANY" ]; then say "Company: $COMPANY"; fi
  # Setup chooses between a key and a token, so this names neither. On codex or gemini no Claude login is needed. The provider
  # is the one setup wrote in .env (a value there wins over --provider on a second run), else the one asked for.
  now_provider=$(provider_now)
  case $now_provider in
    codex | gemini) say "Model provider: $now_provider. No Claude login is needed; setup said what it still needs." ;;
    *) claude_line ;;
  esac
}

claude_line() {
  if [ -n "$ANTHROPIC_KEY$CLAUDE_TOKEN" ]; then
    say 'Claude: the login is set. Madison confirms it in a minute.'
  else
    say 'Claude: not set. Give --claude-api-key-file <path> (recommended) or --claude-token-file <path>, or put the key in .env.'
  fi
}

open_it() {
  say "Madison is at $1"
  [ -n "$OPEN" ] || return 0
  if cmd=$(opener) && "$cmd" "$1" > /dev/null 2>&1 < /dev/null; then return 0; fi
  say 'Open that address in your browser.'
}

main() {
  parse_args "$@"
  if [ -n "$LIST" ]; then
    for f in $FILES $FOLDERS; do say "$f"; done
    exit 0
  fi
  # A script that was cut ends before its last word.
  [ -n "$SEEN_END" ] || fail 'This script is cut short. Nothing was done. Download it again.'
  VERSION=$MADISON_PINNED_VERSION
  case $VERSION in
    @*) fail 'This copy of install.sh is not from a release, so it has no release to download. Use the install.sh of a release: https://github.com/zernio-dev/madison/releases' ;;
  esac
  case $VERSION in
    *[!0-9.]* | *..* | .* | *.) fail "The version of this script is not a version: $VERSION" ;;
  esac
  ARCHIVE=madison-$VERSION.tar.gz

  # The secrets of this run are in shell variables, and out of the environment of every program that this script starts. The
  # exceptions are the Claude login and the model provider keys that setup takes, and it gets them only by name (run_setup).
  ZERNIO_KEY=
  CLAUDE_TOKEN=
  ANTHROPIC_KEY=
  # The browser asks, unless --terminal or --yes.
  if [ -n "$WEB" ] && [ -n "$YES" ]; then usage_error '--web asks in the browser, and --yes asks nothing anywhere: use one of them.'; fi
  if [ -n "$TERMINAL" ] && [ -n "$WEB$YES" ]; then usage_error '--terminal asks in the terminal: it does not go with --web or --yes.'; fi
  if [ -n "$FRESH" ] && [ -n "$YES" ]; then usage_error '--fresh deletes data, so it asks you to confirm in the terminal: it does not go with --yes.'; fi
  if [ -z "$TERMINAL$YES" ]; then WEB=1; fi
  if [ -n "$WEB" ]; then
    [ -z "$PROVIDER" ] || usage_error 'The browser asks for the model provider: leave out --provider, or add --yes (no questions) or --terminal.'
    [ -z "$COMPANY$KEY_FILE$API_KEY_FILE$TOKEN_FILE" ] || usage_error 'The browser asks for the Zernio key, the company name and the Claude login: leave out --company and the key files, or add --yes (no questions) or --terminal.'
    # Setup takes none of these with --web: they stay out of its environment.
    unset ANTHROPIC_API_KEY CLAUDE_CODE_OAUTH_TOKEN MADISON_COMPANY_NAME
  elif [ -n "$YES" ]; then
    if [ -n "$KEY_FILE" ]; then
      secret_from_file "$KEY_FILE" 'the Zernio key'
      ZERNIO_KEY=$SECRET_VALUE
    elif [ -n "${ZERNIO_API_KEY:-}" ]; then
      SECRET_VALUE=$ZERNIO_API_KEY
      check_secret 'the Zernio key' ZERNIO_API_KEY
      ZERNIO_KEY=$SECRET_VALUE
    fi
    if [ -n "$API_KEY_FILE" ]; then
      secret_from_file "$API_KEY_FILE" 'the Anthropic API key'
      # A key given on purpose that has another form stops here, before setup could fall back to a token.
      api_key_ok "$SECRET_VALUE" ||
        fail "The file of the Anthropic API key does not hold an Anthropic API key. $(api_key_problem "$SECRET_VALUE"): $API_KEY_FILE"
      ANTHROPIC_KEY=$SECRET_VALUE
    elif [ -z "$TOKEN_FILE" ] && [ -n "${ANTHROPIC_API_KEY:-}" ]; then
      # A login given in a file is the choice: then a key of the environment, which may be of other work, does not count.
      SECRET_VALUE=$ANTHROPIC_API_KEY
      claude_env_secret 'the Anthropic API key' ANTHROPIC_API_KEY
      ANTHROPIC_KEY=$SECRET_VALUE
    fi
    if [ -n "$TOKEN_FILE" ]; then
      secret_from_file "$TOKEN_FILE" 'the Claude token'
      CLAUDE_TOKEN=$SECRET_VALUE
    elif [ -z "$API_KEY_FILE" ] && [ -n "${CLAUDE_CODE_OAUTH_TOKEN:-}" ]; then
      SECRET_VALUE=$CLAUDE_CODE_OAUTH_TOKEN
      claude_env_secret 'the Claude token' CLAUDE_CODE_OAUTH_TOKEN
      CLAUDE_TOKEN=$SECRET_VALUE
    fi
    [ -n "$COMPANY" ] || COMPANY=${MADISON_COMPANY_NAME:-}
    unset ANTHROPIC_API_KEY CLAUDE_CODE_OAUTH_TOKEN
  elif [ -n "$KEY_FILE$API_KEY_FILE$TOKEN_FILE" ]; then
    usage_error '--zernio-key-file, --claude-api-key-file and --claude-token-file need --yes. Without --yes, setup asks for the Claude login and you give the Zernio key in the browser.'
  else
    [ -n "$COMPANY" ] || COMPANY=${MADISON_COMPANY_NAME:-}
    # The key or the token of the person's own terminal is theirs to give: setup takes it from the environment, as it is.
  fi
  unset ZERNIO_API_KEY ZERNIO_RULES_API_KEY ZERNIO_STAFF_API_KEY
  # Setup decides which provider key counts (only the chosen provider's): it gets them as they are, and no other program does.
  OPENAI_FROM_ENV=${OPENAI_API_KEY:-}
  GEMINI_FROM_ENV=${GEMINI_API_KEY:-}
  unset OPENAI_API_KEY GEMINI_API_KEY

  need_tools
  # The questions of setup come from the terminal, because the input of this script is the script.
  if [ -z "$YES$WEB" ] && ! (: < /dev/tty) 2> /dev/null; then
    fail 'There is no terminal to ask you the questions. Run it in a terminal, or add --yes (see --help).'
  fi

  TMP=$(mktemp -d "${TMPDIR:-/tmp}/madison-install.XXXXXX") || fail 'I could not make a temporary folder.'

  home=${HOME:-}
  [ -n "$DIR_ARG$MADISON_DIR$home" ] || fail 'I do not know where to install: set --dir.'
  DIR=${DIR_ARG:-${MADISON_DIR:-$home/madison}}
  case $DIR in /*) ;; *) DIR=$PWD/$DIR ;; esac
  state=$(folder_state "$DIR")
  case $state in
    other) fail "$DIR has files that are not Madison. Use another folder with --dir." ;;
    empty | partial)
      get_release
      check_archive
      extract
      ;;
    release)
      have_version=$(compose_version "$DIR/compose.yaml")
      if [ -n "$have_version" ] && [ "$have_version" != "$VERSION" ]; then
        say "This folder has Madison $have_version, and this script is for $VERSION. It starts the one that is there. To change the release, run \`npx @zernio/madison@latest update --dir \"$DIR\"\` (it needs Node): docs/user/self-hosting.md says more."
      fi
      ;;
  esac

  # Ctrl-C while setup runs is for setup: in the web flow it means "stop waiting for the browser", and setup ends well.
  trap ':' INT
  setup_status=0
  run_setup || setup_status=$?
  # Above 128: a person stopped it (Ctrl-C), and no line says why.
  [ "$setup_status" -le 128 ] || fail 'The set-up did not finish. Run the same command again: it goes on where it stopped.'
  [ "$setup_status" = 0 ] || fail 'The set-up did not finish. The lines above say why. Then run the same command again: it goes on where it stopped.'
  trap 'exit 130' INT
  # The web flow: setup said where Madison is, and opened the browser.
  [ -z "$WEB" ] || return 0
  url=$(web_url)
  if [ -n "$YES" ]; then
    [ -n "$url" ] || fail "Madison started, but I cannot read the port of its web app, so I did not log in. Run \`docker compose ps\` in $DIR."
    if [ -n "$ZERNIO_KEY" ]; then
      sign_in "$url"
    else
      say 'No Zernio key was given: connect Zernio in the browser, or run this again with --zernio-key-file <path>.'
    fi
    say "Madison is at $url"
  else
    open_it "${url:-http://127.0.0.1:3000}"
  fi
}

trap cleanup EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM
main "$@" --end-of-madison-install-script
