/**
 * A Postgres URL as node-postgres can use it. A hosted Postgres can give `sslrootcert=system` (libpq: trust the system's
 * certificate authorities), which node-postgres reads as the path of a file and fails on ("ENOENT ... 'system'"). Here
 * that one value is taken out and the TLS mode is always `verify-full`, as libpq requires with it (a weaker mode, or
 * `uselibpqcompat`, which would turn the checks off, is replaced): node-postgres then checks the certificate and the host
 * name against Node's own list of authorities. Any other URL is returned as it is.
 */
export function nodePostgresUrl(url: string): string {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return url;
  }
  if (parsed.searchParams.get('sslrootcert') !== 'system') return url;
  parsed.searchParams.delete('sslrootcert');
  parsed.searchParams.delete('uselibpqcompat');
  parsed.searchParams.set('sslmode', 'verify-full');
  return parsed.href;
}
