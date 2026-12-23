// The check that Docker is there and works, before anything is downloaded.

/** Where Docker Desktop is downloaded. Madison never installs Docker itself. */
export const DOCKER_DESKTOP = {
  darwin: 'https://docs.docker.com/desktop/setup/install/mac-install/',
  linux: 'https://docs.docker.com/desktop/setup/install/linux/',
}

/** Docker without a desktop, for a server. */
const DOCKER_ENGINE = 'https://docs.docker.com/engine/install/'

/** Compose's version text ("v2.29.1", "2.24.0-desktop.1") as numbers, or null. */
export function composeVersion(text) {
  const m = /^v?(\d+)\.(\d+)\.(\d+)/.exec(String(text).trim())
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null
}

/** 1, 0 or -1: a compared with b (both [major, minor, patch]). */
export function compare(a, b) {
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i] ? 1 : -1
  return 0
}

/**
 * Null when Docker works, else one plain message that says what to do, with `download` (the page of Docker Desktop) when Docker is
 * not installed. `run(cmd, args)` returns `{ status, stdout, error }` (spawnSync's shape).
 */
export function dockerCheck(run, platform) {
  const mac = platform === 'darwin'
  const link = DOCKER_DESKTOP[platform] ?? DOCKER_DESKTOP.linux
  const where = mac ? ` ${link}` : `\n  On a server, Docker Engine: ${DOCKER_ENGINE}\n  On a desktop, Docker Desktop: ${link}`
  const info = run('docker', ['info'])
  if (info.error?.code === 'ENOENT')
    return {
      message: `Docker is not installed. Install ${mac ? 'Docker Desktop' : 'it'}, start it, and run this again:${where}`,
      download: link,
    }
  if (info.status !== 0)
    return {
      message: mac
        ? 'Docker is installed, but it does not answer. Start Docker Desktop, and run this again.'
        : 'Docker is installed, but it does not answer. Start Docker. If it runs, let your user use it: sudo usermod -aG docker $USER, then log out, log in, and run this again.',
    }
  const version = run('docker', ['compose', 'version', '--short'])
  const parsed = version.status === 0 ? composeVersion(version.stdout) : null
  if (!parsed) return { message: `Docker Compose is missing. Madison needs Compose 2.26 or later:${where}` }
  if (compare(parsed, [2, 26, 0]) < 0)
    return { message: `Docker Compose ${parsed.join('.')} is too old. Madison needs 2.26 or later:${where}` }
  return null
}

/** Before version 28, Docker on Linux lets other computers of the network reach a port that is published on 127.0.0.1 only. */
export function oldDocker(run) {
  const answer = run('docker', ['version', '--format', '{{.Server.Version}} {{.Server.Platform.Name}}'])
  const said = answer.status === 0 ? String(answer.stdout).trim() : ''
  const version = /^\d+\.[\w.+~-]+/.exec(said)?.[0]
  // Docker Desktop keeps its engine in a machine of its own. No Docker has a version from 2 to 16: such a number is the one of Podman.
  if (!version || said.includes('Docker Desktop') || parseInt(version, 10) >= 28 || parseInt(version, 10) < 17) return null
  return `Docker ${version} is old: other machines in your network can reach Madison. Update Docker to 28 or later.`
}

/** The message of `dockerCheck`, or null. */
export const dockerProblem = (run, platform) => dockerCheck(run, platform)?.message ?? null
