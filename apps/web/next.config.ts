import type { NextConfig } from 'next';

import { SHOWS_LOGIN } from './libs/auth/page-address';

const nextConfig: NextConfig = {
  reactStrictMode: true,
  // The login page at `/`, when the gate (proxy.ts) says so. Relative, and in Next's own rules: see SHOWS_LOGIN.
  rewrites: async () => ({
    beforeFiles: [{ source: '/', has: [{ type: 'header', key: SHOWS_LOGIN, value: '1' }], destination: '/login' }],
    afterFiles: [],
    fallback: [],
  }),
  // The scheduler and the web app share packages/core through the @madison/core/* path alias (tsconfig.json).
  transpilePackages: ['@madison/chat-tools', '@madison/core', '@madison/errors'],
};

export default nextConfig;
