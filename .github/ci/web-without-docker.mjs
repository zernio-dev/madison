/**
 * The web app as an install without Docker starts it (AGENTS.md): `pnpm --filter @madison/web start`, on 127.0.0.1. The image listens on
 * 0.0.0.0, and Next reads its own address in another way there: a login page that opens in the image can send the browser round here.
 * It opens the addresses of a visitor with no session. No database and no real key: the login page needs neither.
 *
 * `node .github/ci/web-without-docker.mjs` after a build of the web app; with `--dev`, on `next dev` and with no build.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';

const PORT = '3987';
const SITE = `http://127.0.0.1:${PORT}`;
const command = process.argv.includes('--dev') ? ['exec', 'next', 'dev', '-H', '127.0.0.1'] : ['start'];
const app = spawn('pnpm', ['--filter', '@madison/web', ...command], {
  env: {
    ...process.env,
    PORT,
    MADISON_AUTH: 'local',
    BETTER_AUTH_SECRET: 'only-for-this-check-and-no-real-secret',
    DATABASE_URL: 'postgres://nobody@127.0.0.1:1/none',
  },
  stdio: 'inherit',
  detached: true,
});
let ended = false;
app.on('exit', () => (ended = true));

const get = (path) => fetch(`${SITE}${path}`, { redirect: 'manual', signal: AbortSignal.timeout(60_000) });
/** Follows the redirects as a browser does, and says where they end. */
async function open(path) {
  let at = path;
  for (let hops = 0; hops <= 3; hops++) {
    const answer = await get(at);
    if (answer.status < 300 || answer.status >= 400)
      return { at, hops, status: answer.status, text: await answer.text(), headers: answer.headers };
    const to = new URL(answer.headers.get('location'), SITE);
    assert.equal(to.origin, SITE, `${path} leaves for ${to.origin}`);
    at = `${to.pathname}${to.search}`;
  }
  throw new Error(`${path} goes round: the last address is ${at}`);
}

try {
  for (const end = Date.now() + 90_000; ; await sleep(500)) {
    if (ended) throw new Error('The web app ended at its start');
    if (Date.now() > end) throw new Error('The web app did not answer in 90 s');
    if (
      await get('/waitlist').then(
        () => true,
        () => false,
      )
    )
      break;
  }
  for (const [path, at, hops] of [
    ['/', '/', 0],
    ['/?error=signed_out&next=%2Fsettings', '/?error=signed_out&next=%2Fsettings', 0],
    ['/?view=chat', '/?view=chat', 0],
    ['/login', '/', 1],
    ['/settings?tab=x', '/?error=signed_out&next=%2Fsettings%3Ftab%3Dx', 1],
    ['/app', '/', 1],
    ['/app/chat?conversation=1', '/?error=signed_out&next=%2Fchat%3Fconversation%3D1', 2],
  ]) {
    const page = await open(path);
    assert.deepEqual([page.at, page.hops, page.status], [at, hops, 200], path);
    assert.ok(page.text.includes('Log in to Madison'), `${path} does not show the login page`);
    assert.match(page.headers.get('cache-control') ?? '', /no-store/, path);
    console.log(`${path}: the login page at ${at}`);
  }
} finally {
  if (!ended) process.kill(-app.pid, 'SIGTERM');
}
