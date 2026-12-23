import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  reactStrictMode: true,
  // A static site: `next build` writes plain files to out/, with no server.
  output: 'export',
  images: { unoptimized: true },
};

export default nextConfig;
