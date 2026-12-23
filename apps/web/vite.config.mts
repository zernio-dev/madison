import { cloudflare } from '@cloudflare/vite-plugin';
import vinext from 'vinext';
import { defineConfig } from 'vite';

/**
 * The cloud build of the web app (MADISON_MODE=cloud): the same Next.js app on Cloudflare Workers through vinext
 * (`pnpm cloud:build`, in CI only: .github/workflows/cloud-deploy.yml). The Worker and its bindings are in
 * wrangler.jsonc, which has one environment: the hosted service. A self-hosted install runs `next build` and `next start`
 * and never reads this file. The tests use vitest.config.ts. It is .mts because the web package is CommonJS.
 */
export default defineConfig({
  plugins: [vinext(), cloudflare({ viteEnvironment: { name: 'rsc', childEnvironments: ['ssr'] } })],
});
