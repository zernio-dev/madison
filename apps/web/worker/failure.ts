import { reportError } from '@madison/errors';

const AWAY = 'Madison does not answer right now.';

/**
 * The answer when the Worker itself failed before the app could answer (no database, a binding that is missing): without it the browser gets
 * Cloudflare's own error page. Plain HTML, because the app's files may be what failed.
 */
export function failedAnswer(request: Request, error: unknown): Response {
  const { pathname } = new URL(request.url);
  const reads = request.method === 'GET' || request.method === 'HEAD';
  const next = reads ? 'Try again in a minute.' : 'It may still be done: look before you try again.';
  const { text } = reportError({ where: `web Worker, ${request.method}`, error, text: `${AWAY} ${next}` });
  const headers = { 'Cache-Control': 'no-store', 'Retry-After': '60' };
  // The way back from Google (/api/auth/callback) is an API route that the browser opens as a page.
  const opened = reads && (request.headers.get('accept') ?? '').includes('text/html');
  if (pathname.startsWith('/api/') && !opened) return Response.json({ error: text }, { status: 503, headers });
  return new Response(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Madison</title><style>body{margin:0;min-height:100vh;display:grid;place-items:center;font:16px/1.5 system-ui,sans-serif;color-scheme:light dark}main{padding:16px;text-align:center}</style></head><body data-browsing-ignore><main><p>${text}</p><p><a href="">Reload</a> · <a href="https://zernio.com/support">Contact support</a></p></main></body></html>`,
    { status: 503, headers: { ...headers, 'Content-Type': 'text/html; charset=utf-8' } },
  );
}
