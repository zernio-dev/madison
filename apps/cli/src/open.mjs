// Opens the web app in the browser of the person, when the system has a way to do it.

/**
 * The program and its arguments that open `url`, or null. On Linux only with a display (`settings`, the environment of this
 * program, has DISPLAY or WAYLAND_DISPLAY): a server with no screen has no browser. Without `settings`, Linux counts as one with a display.
 */
export function openCommand(platform, url, settings = null) {
  if (platform === 'darwin') return ['open', [url]]
  if (platform === 'linux') return !settings || settings.DISPLAY || settings.WAYLAND_DISPLAY ? ['xdg-open', [url]] : null
  return null
}

/** The address of the web app, from `docker compose ps --format json web`: one JSON line per container, or one array. */
export function webUrl(psText, { strict = false } = {}) {
  let port = null
  const text = String(psText).trim()
  const rows = []
  try {
    if (text.startsWith('[')) rows.push(...JSON.parse(text))
    else for (const line of text.split('\n')) if (line.trim()) rows.push(JSON.parse(line))
  } catch {
    // An answer that is not JSON: the default port.
  }
  for (const row of rows) for (const p of row.Publishers ?? []) if (p.PublishedPort > 0 && p.URL !== '::') port ??= p.PublishedPort
  if (port === null && strict) return null
  return `http://127.0.0.1:${port ?? 3000}`
}
