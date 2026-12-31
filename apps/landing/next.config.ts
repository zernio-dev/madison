import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  reactStrictMode: true,
  // A static site: `next build` writes plain files to out/, with no server.
  output: 'export',
  // An empty value when it is not set: the build then sees that the tracking is off, and leaves its code out (lib/tracking.ts).
  env: { NEXT_PUBLIC_ZERNIO_TRACKING_KEY: process.env.NEXT_PUBLIC_ZERNIO_TRACKING_KEY?.trim() ?? '' },
  images: { unoptimized: true },
};

export default nextConfig;
