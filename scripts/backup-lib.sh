# shellcheck shell=bash
# What scripts/backup and scripts/restore share. They source this file; it does nothing by itself.
# Bash 3.2, as on a Mac. The computer needs Docker only: everything that reads files runs in a container.

# The services that write. Postgres goes on.
writers=(web scheduler agent)
was_running=()
postgres_ran=1

die() {
  echo "Stopped: $1" >&2
  exit 1
}

# Two runs at the same time would start the services while the other one still reads.
locked=
lock() {
  local container left
  mkdir -p backups
  # A restore that was stopped left a container that can still write, and its name here (stay_off in scripts/restore).
  if [ -s backups/.running/container ]; then
    container="$(cat backups/.running/container)"
    if ! left="$(docker ps -aq --filter "name=^/$container\$" < /dev/null)" || [ -n "$left" ]; then
      die "a container of a restore that was stopped can still write. Remove it, then run this again: docker rm -f $container"
    fi
    rm -f backups/.running/container
    rmdir backups/.running
  fi
  if ! mkdir backups/.running 2> /dev/null; then
    # One that was cut off left Madison off, and after a swap that was cut only the restore makes its data whole.
    left="and start Madison: docker compose up -d --wait"
    [ ! -e backups/.half-way ] || left='and run the restore again with the same file.'
    die "another backup or restore runs. If that is not true, one was cut off: delete $root/backups/.running $left"
  fi
  locked=1
}

# Runs the script's own `finish` whenever the script ends, with its exit code in $code. A second signal, or a terminal
# that is gone, does not stop it.
finishing=
finish_always() {
  trap 'code=$?; finishing=1; trap "" INT TERM HUP; trap - EXIT; set +e; finish' EXIT
  exit_on_signal
}

exit_on_signal() {
  trap 'exit 130' INT TERM
  trap 'exec > /dev/null 2>&1; exit 129' HUP
}

unlock() { [ -z "$locked" ] || rmdir backups/.running; }

# The containers of this install, made when they are missing, and the images that they use.
find_install() {
  docker compose version > /dev/null 2>&1 || die 'this needs Docker with Compose, and Docker must run.'
  docker compose create --no-recreate postgres "${writers[@]}" < /dev/null
  agent="$(docker compose ps -aq agent < /dev/null)"
  web="$(docker compose ps -aq web < /dev/null)"
  [ -n "$agent" ] && [ -n "$web" ] || die 'there are no containers of Madison. See docs/user/self-hosting.md, "Start".'
  agent_image="$(docker inspect -f '{{.Image}}' "$agent")"
  volume="$(docker inspect -f '{{range .Mounts}}{{if eq .Destination "/data"}}{{.Name}}{{end}}{{end}}' "$agent")"
  [ -n "$volume" ] || die 'the agent has no Docker volume on /data. Run `docker compose up -d --build --wait` first.'
  # The newest change of the database that this version of Madison knows.
  newest_known="$(docker run --rm --network none --entrypoint node "$(docker inspect -f '{{.Image}}' "$web")" \
    -p 'Math.max(...require("/app/packages/core/drizzle/meta/_journal.json").entries.map((entry) => entry.when))')"
}

# The company folder on this computer.
company_folder() {
  docker compose config < /dev/null | awk '
    /^ *(- )?source: / { source = $0; sub(/^ *(- )?source: /, "", source) }
    /^ *target: \/company$/ && !found++ { if (source ~ /^".*"$/ || source ~ /^\047.*\047$/) source = substr(source, 2, length(source) - 2); sub(/\/+$/, "", source); print source }'
}

# A container of the agent image for one command: no network, no key, no log of what goes through it, and only the rights
# that are named. Usage: in_agent_image <right,right> <option of docker run>... -- <command>...
in_agent_image() {
  agent_image_command "$@"
  "${docker_run[@]}"
}

# The same command, put in the array docker_run, for a pipe. A function in a pipe runs in a subshell, which a signal ends at
# once (a subshell does not keep the traps), while its docker goes on. Run as "${docker_run[@]}", docker is itself the part
# of the pipe, and the script waits for it after a signal.
agent_image_command() {
  local rights=() options=() right
  for right in $(echo "$1" | tr ',' ' '); do rights+=(--cap-add "$right"); done
  shift
  while [ "$1" != -- ]; do options+=("$1"); shift; done
  shift
  docker_run=(docker run --rm -i --network none --log-driver none --user 0:0 --cap-drop ALL ${rights[@]+"${rights[@]}"}
    --security-opt no-new-privileges ${options[@]+"${options[@]}"} --entrypoint "$1" "$agent_image" "${@:2}")
}

# check_backup <file> <newest migration that is fine>: prints when it was made and by which version, or stops.
check_backup() {
  in_agent_image '' -- python3 -I -c "$(cat "$root/scripts/backup_files.py")" check "$2" < "$1"
}

in_postgres() { docker compose exec -T postgres "$@"; }

# remove_container <name>: one container of this script, by its exact name, after a signal. `docker run` waits for its container
# after one signal; after three it gives up, and the container goes on. A signal can also come while Docker still makes the
# container, which is then there only later. So it is gone when Docker says four times, a second apart, that it is not there. No answer
# is no such word: a signal can end that command too. False when it is not sure that the container is gone.
remove_container() {
  local absent=0 look left
  for look in 1 2 3 4 5 6 7 8 9 10; do
    [ "$look" = 1 ] || sleep 1
    docker rm -f "$1" < /dev/null > /dev/null 2>&1
    if left="$(docker ps -aq --filter "name=^/$1\$" < /dev/null 2> /dev/null)" && [ -z "$left" ]; then absent=$((absent + 1)); else absent=0; fi
    [ "$absent" -lt 4 ] || return 0
  done
  echo "A container of this command can still be there. Remove it with: docker rm -f $1" >&2
  return 1
}

stop_writers() {
  local service running postgres_running=0
  running="$(docker compose ps --services --status running --status restarting < /dev/null)"
  for service in $running; do
    case " ${writers[*]} " in *" $service "*) was_running+=("$service") ;; esac
    [ "$service" != postgres ] || postgres_running=1
  done
  postgres_ran=$postgres_running
  # The agent service needs up to 20 seconds to finish a commit.
  docker compose stop --timeout 40 "${writers[@]}" < /dev/null
  docker compose up -d --no-recreate --wait --wait-timeout 180 postgres < /dev/null
}

# Leaves Madison as it was found. Says so when that does not work. It returns the error itself: `set -e` is off in here when the
# caller looks at the result. A signal does not stop it. Ctrl-C reaches docker too, so a try in which one came runs again.
# Out of `finish`, the script then ends as stopped.
start_again() {
  local failed
  signal=
  trap 'again=1; signal=130' INT TERM
  trap 'again=1; signal=129; exec > /dev/null 2>&1' HUP
  while :; do
    again=
    failed=0
    if [ "${#was_running[@]}" -gt 0 ]; then
      # A stop that a signal cut short goes on in Docker, and a start leaves alone a container that is still going away: it
      # ends later. This stop waits for it.
      docker compose stop --timeout 40 "${was_running[@]}" < /dev/null > /dev/null 2>&1
      docker compose up -d --no-recreate --wait --wait-timeout 180 "${was_running[@]}" < /dev/null || failed=1
    fi
    if [ "$postgres_ran" = 0 ]; then
      docker compose stop postgres < /dev/null || failed=1
    fi
    [ -n "$again" ] || break
    echo 'A signal came while Madison started again, so it is stopped and started once more. Wait until this ends.' >&2
  done
  was_running=()
  postgres_ran=1
  if [ -n "$finishing" ]; then trap '' INT TERM HUP; else exit_on_signal; fi
  [ "$failed" = 0 ] || echo 'Madison did not start well again. Look at: docker compose ps, docker compose logs. Then run: docker compose up -d --wait' >&2
  [ -z "$signal" ] || [ -n "$finishing" ] || exit "$signal"
  return "$failed"
}
