/**
 * Whether a text can be the address of a public website. `new URL(...)` takes far too much: "hola." parses fine (a trailing dot
 * counts as "contains a dot"). So the host must look like a real domain: two or more labels with dots between, only the
 * characters of a label, and a TLD of letters (punycode too: the URL parser makes "xn--caf-dma.fr" of "café.fr").
 */

const HOSTNAME_RE =
  /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+([a-z]{2,}|xn--[a-z0-9-]{2,})$/i;

/** Prefix bare domains with https:// (users type "acme.com"); returns null when
 *  the value can't be a plausible public website URL. */
export function normalizeWebsiteUrl(value: string): string | null {
  const s = (value || "").trim();
  if (!s || /\s/.test(s)) return null;
  const withScheme = /^https?:\/\//i.test(s) ? s : `https://${s}`;
  try {
    const url = new URL(withScheme);
    if (!HOSTNAME_RE.test(url.hostname)) return null;
    return withScheme;
  } catch {
    return null;
  }
}

/** The one message for a web address that can't be used, in every dashboard form. */
export const WEB_URL_ERROR = "Enter a web address, like yourbrand.com";

// "javascript:…", "mailto:…", "ftp://…": a scheme other than http(s). "localhost:3000" and
// "acme.com:8080/x" are a host and a port, so a colon followed by a digit is not a scheme.
const IPV4_RE = /^\d{1,3}(\.\d{1,3}){3}$/;
const OTHER_SCHEME_RE = /^([a-z][a-z0-9+.-]*):(?!\d)/i;

/**
 * A web address as people type it ("zernio.com", " www.x.com/path?q ", "http://x.com") made
 * usable: trimmed, https:// added when there is no scheme. Returns null for anything that is not
 * an http(s) address on a plausible host (a dotted domain or localhost): other schemes
 * (javascript:, mailto:), spaces, a bare word like "foo". `httpsOnly` also refuses http://, for
 * addresses we send data to (webhooks); a scheme-less one still gets https://.
 */
export function normalizeWebUrl(input: string | null | undefined, { httpsOnly = false }: { httpsOnly?: boolean } = {}): string | null {
  const s = (input ?? "").trim();
  // Spaces, control and invisible characters, and backslashes (which parsers read differently) never belong in an address.
  if (!s || /[\s\\]|[\p{Cc}\p{Cf}]/u.test(s)) return null;
  const scheme = /^(https?):\/\//i.exec(s)?.[1]?.toLowerCase();
  if (!scheme && OTHER_SCHEME_RE.test(s)) return null;
  if (scheme === "http" && httpsOnly) return null;
  const withScheme = scheme ? `${scheme}${s.slice(scheme.length)}` : `https://${s.replace(/^\/+/, "")}`;
  // The host as typed: no credentials ("x.com@evil.com"), not empty ("https:///x"). Checked on the typed text because the
  // parser rewrites "12345" into the IPv4 host 0.0.48.57.
  const authority = withScheme.slice(withScheme.indexOf("://") + 3).split(/[/?#]/)[0];
  if (!authority || authority.includes("@")) return null;
  const typedHost = authority.startsWith("[") ? authority.slice(0, authority.indexOf("]") + 1) : authority.replace(/:\d*$/, "");
  try {
    const url = new URL(withScheme);
    if (url.username || url.password) return null;
    const ok = typedHost.toLowerCase() === "localhost" || IPV4_RE.test(typedHost) || /^\[[0-9a-f:.]+\]$/i.test(typedHost) || HOSTNAME_RE.test(url.hostname);
    return ok ? withScheme : null;
  } catch {
    return null;
  }
}

/** The address with its scheme, or the input as it was (trimmed) when it can't be one: what a field shows after blur. */
export function normalizeWebUrlForDisplay(input: string, options?: { httpsOnly?: boolean }): string {
  return normalizeWebUrl(input, options) ?? input.trim();
}

/**
 * A web address that may hold {{variables}} (automation webhook URLs): with none, the same as
 * `normalizeWebUrlForDisplay` ("example.com/hook" becomes "https://example.com/hook"). With one anywhere
 * ("{{baseUrl}}/hook", "example.com/{{id}}"), or a "{{" still being typed, it is left exactly as typed:
 * the variable can hold the scheme, and the address only exists once it is filled in at run time.
 */
export function normalizeTemplatedWebUrlForDisplay(input: string): string {
  if (input.includes("{{")) return input;
  return normalizeWebUrlForDisplay(input);
}

/**
 * Whether a web address holding {{variables}} can only become an http(s) one: outside its {{variables}} it starts with
 * http:// or https://, or has no scheme yet ("{{baseUrl}}/hook", "example.com/{{id}}"), and holds no space, backslash
 * or control character. "javascript:{{x}}", "java{{x}}script:alert(1)" or "ftp://{{host}}" cannot.
 */
export function isTemplatedHttpUrl(input: string): boolean {
  const s = input.trim().replace(/\{\{[^{}]*\}\}/g, "");
  if (/[\s\\]|[\p{Cc}\p{Cf}]/u.test(s)) return false;
  return /^https?:\/\//i.test(s) || !OTHER_SCHEME_RE.test(s);
}
