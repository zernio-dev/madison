import type { NextConfig } from 'next';

import { SHOWS_LOGIN } from './libs/auth/page-address';
import { NO_FRAME } from './libs/frame-headers';

const nextConfig: NextConfig = {
  reactStrictMode: true,
  // The login page at `/`, when the gate (proxy.ts) says so. Relative, and in Next's own rules: see SHOWS_LOGIN.
  rewrites: async () => ({
    beforeFiles: [{ source: '/', has: [{ type: 'header', key: SHOWS_LOGIN, value: '1' }], destination: '/login' }],
    afterFiles: [],
    fallback: [],
  }),
  // Next puts these before the ones of a route, and the first one stays. So none is for /api that a route there sets itself: a file of the
  // brain and an image of a chat have a stricter Content-Security-Policy.
  // The host of a video or a picture of an ad does not learn the address of this Madison. The cloud's Worker sets its own Referrer-Policy.
  headers: async () => [
    {
      source: '/:path*',
      headers: [
        { key: 'X-Frame-Options', value: NO_FRAME['X-Frame-Options'] },
        { key: 'Referrer-Policy', value: 'same-origin' },
      ],
    },
    { source: '/((?!api/).*)', headers: [{ key: 'Content-Security-Policy', value: NO_FRAME['Content-Security-Policy'] }] },
  ],
  // The scheduler and the web app share packages/core through the @madison/core/* path alias (tsconfig.json).
  transpilePackages: ['@madison/chat-tools', '@madison/core', '@madison/errors'],
};

export default nextConfig;
