import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';
import { TEST_ENV } from '../../packages/core/test-company';

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: [
      { find: /^@\//, replacement: fileURLToPath(new URL('./', import.meta.url)) },
      // As tsconfig.json's `paths`: the web app imports Madison's logic from packages/core.
      { find: /^@madison\/core\//, replacement: fileURLToPath(new URL('../../packages/core/', import.meta.url)) },
    ],
  },
  test: {
    // Node by default; a component test opts into jsdom with a `// @vitest-environment jsdom` first line.
    environment: 'node',
    env: TEST_ENV,
    // As in Zernio: Testing Library unmounts what a test rendered only when vitest's globals are on.
    globals: true,
    include: ['**/*.test.ts', '**/*.test.tsx'],
    exclude: ['node_modules/**', '.next/**'],
    setupFiles: ['../../packages/core/test-temp.ts', './vitest.setup.ts'],
  },
});
