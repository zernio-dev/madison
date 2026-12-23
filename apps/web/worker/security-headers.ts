/**
 * The headers that tell a browser to protect the cloud app: only https, no other site may show it in a frame (a hidden Confirm under a
 * person's click), no guess of a file's type, and no path of the app to another site. A route's own value stays.
 */
const HEADERS: Record<string, string> = {
  'Strict-Transport-Security': 'max-age=31536000',
  'X-Frame-Options': 'DENY',
  'Content-Security-Policy': "frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
};

export function withSecurityHeaders(response: Response): Response {
  // A socket's answer cannot be made again: it would lose its socket.
  if (response.status === 101) return response;
  const answer = new Response(response.body, response);
  for (const [name, value] of Object.entries(HEADERS)) if (!answer.headers.has(name)) answer.headers.set(name, value);
  return answer;
}
