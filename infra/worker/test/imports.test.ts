// The Worker bundles the agent service's own guard code (mcp-message.ts, zernio-guard.ts and its tool lists), its job
// answer words (runtime/job-answer.ts), the Gemini CLI's settings (runtime/gemini-base.ts) and its web page rules (web-page.ts: web_fetch), so the
// cloud hook runs the same rule as the self-hosted proxy, and the core files it needs (the limits, the
// brain mount, the database). This keeps the bundle known: from the Worker's entry, every file it reaches is listed by
// its folder, and every package it imports is one of these.

import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const ENTRY = resolve(ROOT, 'infra/worker/src/index.ts');
// `import type` and `export type` are not followed: the bundler drops them, so their files are not in the Worker.
const IMPORT = /^\s*(?:import|export)\s(?!type\s)[^'"]*?from\s+['"]([^'"]+)['"]/gm;

/** A relative, `@madison/core/` or `@madison/errors` import, as the bundler finds it: the file, or with `.ts`, or its `index.ts`. */
function fileOf(from: string, spec: string): string | null {
  const base =
    spec === '@madison/errors'
      ? resolve(ROOT, 'packages/errors/src/index.ts')
      : spec === '@madison/chat-tools'
        ? resolve(ROOT, 'packages/chat-tools/src/index.ts')
        : spec === '@madison/errors/redact'
          ? resolve(ROOT, 'packages/errors/src/redact-url-secrets.ts')
          : spec.startsWith('@madison/core/')
            ? resolve(ROOT, 'packages/core', spec.slice('@madison/core/'.length))
            : spec.startsWith('.')
              ? resolve(dirname(from), spec)
              : null;
  if (!base) return null;
  for (const file of [base, `${base}.ts`, `${base}/index.ts`]) if (existsSync(file) && file.endsWith('.ts')) return file;
  throw new Error(`${from}: ${spec} not found`);
}

function walk(): { files: string[]; packages: string[] } {
  const seen = new Set<string>();
  const packages = new Set<string>();
  const visit = (file: string) => {
    if (seen.has(file)) return;
    seen.add(file);
    for (const [, spec] of readFileSync(file, 'utf8').matchAll(IMPORT)) {
      const next = fileOf(file, spec!);
      if (next) visit(next);
      else packages.add(spec!);
    }
  };
  visit(ENTRY);
  return { files: [...seen].map((f) => f.slice(ROOT.length + 1)).sort(), packages: [...packages].sort() };
}

test('the Worker reaches only the guard files of the agent service, and no other app', () => {
  const { files } = walk();
  assert.deepEqual(
    files.filter((f) => f.startsWith('apps/')),
    [
      // Zernio's staged ad changes: the parser of a staging answer and the list and decide calls (workspace.ts).
      'apps/server/src/ad-changes-v2.ts',
      'apps/server/src/ad-changes.ts',
      'apps/server/src/agent-paths.ts',
      'apps/server/src/agent-texts.ts',
      'apps/server/src/mcp-message.ts',
      'apps/server/src/runtime/gemini-base.ts',
      'apps/server/src/runtime/job-answer.ts',
      'apps/server/src/web-page.ts',
      'apps/server/src/zernio-guard.ts',
      'apps/server/src/zernio-stageable-tools.ts',
      'apps/server/src/zernio-v1-tools.ts',
      'apps/server/src/zernio-v2-operations.ts',
    ],
  );
  assert.deepEqual(
    [
      ...new Set(
        files.map((f) =>
          f
            .split('/')
            .slice(0, f.startsWith('packages/') ? 3 : 2)
            .join('/'),
        ),
      ),
    ].sort(),
    [
      'apps/server',
      'infra/worker',
      // Madison's own chat tools, shared with the agent service.
      'packages/chat-tools/src',
      'packages/core/api',
      // Old names in a workspace's settings, which the routine and alert tools read (actions.ts).
      'packages/core/db',
      'packages/core/limits',
      'packages/core/logger.ts',
      'packages/core/madison',
      // The type of its errors, for the workspace's Zernio key.
      'packages/core/zernio-api',
      // The error ids and the plain texts, with no dependency.
      'packages/errors/src',
    ],
  );
});

test("the Worker imports only the packages it is built on and those of the core's database", () => {
  assert.deepEqual(walk().packages, [
    // The company's settings: in a Worker, the file of core's `workerd` condition (as in the scheduler's Worker).
    '#company-settings',
    '@cloudflare/sandbox',
    'cloudflare:workers',
    // The times of a routine, and of the checks in the settings.
    'croner',
    'drizzle-orm',
    'drizzle-orm/node-postgres',
    'drizzle-orm/pg-core',
    'node:async_hooks',
    // seal.ts opens the workspaces' keys (AES-256-GCM): nodejs_compat has it.
    'node:crypto',
    // The brain store of a self-hosted Madison (a folder), which core's chat code names and no cloud call uses.
    'node:fs',
    'node:fs/promises',
    'node:path',
    'pg',
    'yaml',
    // The input of Madison's own chat tools (@madison/chat-tools).
    'zod',
  ]);
});

test('the route with which the browser suite runs a job is in that suite only: no Worker that is deployed has it', () => {
  const has = (file: string) => readFileSync(resolve(ROOT, file), 'utf8').includes('__e2e');
  assert.ok(has('e2e/cloud-chat/configs.mjs'), 'the suite writes the entry with that route');
  for (const folder of ['apps/web', 'apps/scheduler', 'infra', 'packages']) {
    const files = readdirSync(resolve(ROOT, folder), { recursive: true, encoding: 'utf8' }).filter(
      (file) => /\.(ts|tsx|mts|js|mjs|json|jsonc)$/.test(file) && !/(^|\/)(node_modules|dist|\.next|\.wrangler)\//.test(file),
    );
    assert.ok(files.length > 0);
    const found = files.map((file) => `${folder}/${file}`).filter((file) => file !== 'infra/worker/test/imports.test.ts' && has(file));
    assert.deepEqual(found, []);
  }
});
