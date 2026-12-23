import { expect, it } from 'vitest';

import { withSecurityHeaders } from './security-headers';

it('adds the headers to an answer, also one whose headers cannot be changed, and keeps its body, status and cookies', async () => {
  const headers = new Headers({ 'Content-Type': 'text/html' });
  headers.append('Set-Cookie', 'a=1');
  headers.append('Set-Cookie', 'b=2');
  const answer = withSecurityHeaders(new Response('hello', { status: 404, headers }));
  expect([answer.status, await answer.text(), answer.headers.getSetCookie()]).toEqual([404, 'hello', ['a=1', 'b=2']]);
  expect(answer.headers.get('x-frame-options')).toBe('DENY');
  expect(answer.headers.get('content-security-policy')).toBe("frame-ancestors 'none'");
  expect(answer.headers.get('strict-transport-security')).toBe('max-age=31536000');
  expect(answer.headers.get('x-content-type-options')).toBe('nosniff');
  expect(answer.headers.get('referrer-policy')).toBe('strict-origin-when-cross-origin');

  const redirect = withSecurityHeaders(Response.redirect('https://app.example/app', 303));
  expect([redirect.status, redirect.headers.get('location')]).toEqual([303, 'https://app.example/app']);
  expect(redirect.headers.get('x-frame-options')).toBe('DENY');
});

it("keeps a route's own policy", () => {
  const own = "default-src 'none'; sandbox";
  const answer = withSecurityHeaders(new Response('', { headers: { 'Content-Security-Policy': own } }));
  expect(answer.headers.get('content-security-policy')).toBe(own);
  expect(answer.headers.get('x-frame-options')).toBe('DENY');
});

it('hands a stream on as it comes', async () => {
  let push: ReadableStreamDefaultController<Uint8Array> | undefined;
  const body = new ReadableStream<Uint8Array>({
    start: (controller) => {
      push = controller;
    },
  });
  const reader = withSecurityHeaders(new Response(body)).body!.getReader();
  push!.enqueue(new TextEncoder().encode('one'));
  expect(new TextDecoder().decode((await reader.read()).value)).toBe('one');
  await reader.cancel();
});
