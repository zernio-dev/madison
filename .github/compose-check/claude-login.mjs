// The Claude login of the page (the service `claude-login` of compose.yaml) with Anthropic's real program, and no real login: the program
// makes its link, the way back through the published port reaches it, it refuses a wrong state, and then nothing answers there any
// more. And the container itself: no secret but its own token, and no way to it but the web app's.
import { execFileSync } from 'node:child_process';
import { request } from 'node:http';

const compose = (...args) =>
  execFileSync('docker', ['compose', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }).trim();
const check = (what, good) => {
  console.log(`${good ? 'ok   ' : 'FAIL '}${what}`);
  if (!good) process.exitCode = 1;
};
/** From the web container, as the web app does it. */
const call = (method, path) =>
  JSON.parse(
    compose(
      'exec',
      '-T',
      'web',
      'node',
      '-e',
      `fetch(process.env.MADISON_CLAUDE_LOGIN_URL + ${JSON.stringify(path)}, { method: ${JSON.stringify(method)}, headers: { authorization: 'Bearer ' + process.env.MADISON_AGENT_TOKEN } }).then(async (r) => console.log(await r.text()))`,
    ),
  ).signIn;
/** A browser that opens the program's callback on this computer: the status and the text, or null when nothing answers. */
const visit = (port, path) =>
  new Promise((resolve) => {
    const asked = request({ host: '127.0.0.1', port, path, headers: { host: `localhost:${port}` }, timeout: 20_000 }, (response) => {
      let text = '';
      response.on('data', (chunk) => (text += chunk));
      response.on('end', () => resolve({ status: response.statusCode, text }));
      response.on('error', () => resolve(null));
    });
    asked.on('error', () => resolve(null));
    asked.on('timeout', () => asked.destroy());
    asked.end();
  });
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function ended() {
  for (let i = 0; i < 40; i++) {
    const state = call('GET', '/sign-in');
    if (state.state !== 'waiting') return state;
    await wait(500);
  }
  return null;
}

// More rounds than ports, one after the other: a try must not use up what the next one needs.
for (let round = 1; round <= 12; round++) {
  const begun = Date.now();
  const started = call('POST', '/sign-in');
  check(
    `${round}: the program makes its link (${started.state}${started.reason ? ` ${started.reason}` : ''}, ${Date.now() - begun} ms)`,
    started.state === 'waiting',
  );
  if (started.state !== 'waiting') break;
  const link = new URL(started.url);
  const port = Number(new URL(link.searchParams.get('redirect_uri')).port);
  check(
    `${round}: it is Anthropic's page (${link.host}${link.pathname}), and it comes back to port ${port}`,
    link.protocol === 'https:' && port >= 28470 && port <= 28477,
  );
  check(`${round}: another address of that port is not there`, (await visit(port, '/other'))?.status === 404);
  if (round > 2) {
    check(`${round}: a cancel`, call('POST', '/sign-in/cancel').state === 'idle');
  } else {
    const answer = await visit(port, '/callback?code=made-up-code&state=made-up-state');
    check(
      `${round}: the way back reaches the program, which refuses a wrong state (${answer?.status} ${answer?.text.slice(0, 60)})`,
      answer?.status === 400 && /state/i.test(answer.text),
    );
    const state = await ended();
    check(`${round}: the login ended (${JSON.stringify(state)})`, state?.state === 'failed' && state.reason === 'ended');
  }
  await wait(round > 2 ? 200 : 2_500);
  check(`${round}: nothing answers there any more`, (await visit(port, '/callback?code=made-up-code&state=x')) === null);
}
await wait(2_500);
const left = compose(
  'exec',
  '-T',
  'claude-login',
  'node',
  '-e',
  `
  const fs = require('fs');
  const names = fs.readdirSync('/proc').filter((n) => /^\\d+$/.test(n)).map((n) => { try { return fs.readFileSync('/proc/' + n + '/cmdline', 'utf8').split('\\0').join(' ').trim() } catch { return '' } });
  console.log(names.filter((line) => /auth login/.test(line) && !/node/.test(line)).length)`,
);
check(`no program is left (${left})`, left === '0');

const says = compose('logs', '--no-color', '--no-log-prefix', 'claude-login');
console.log(says);
check('the log has no address, state or code', !/https:|state=|code=|made-up/.test(says));

const [inspected] = JSON.parse(execFileSync('docker', ['inspect', 'madison-claude-login'], { encoding: 'utf8' }));
// Without the ones of the image itself, which has no secret.
const [image] = JSON.parse(execFileSync('docker', ['image', 'inspect', inspected.Image], { encoding: 'utf8' }));
const settings = inspected.Config.Env.filter((line) => !image.Config.Env.includes(line)).map((line) => line.split('=')[0]);
check(
  'its settings have no key, no database and no company',
  !settings.some((name) => /KEY|OAUTH|DATABASE|POSTGRES|ZERNIO|COMPANY|SECRET/.test(name)),
);
check(
  'its ports are open on 127.0.0.1 only',
  Object.values(inspected.HostConfig.PortBindings)
    .flat()
    .every(({ HostIp }) => HostIp === '127.0.0.1'),
);
const reaches = (from, host, port) => {
  try {
    compose(
      'exec',
      '-T',
      from,
      'node',
      '-e',
      `
      const socket = require('net').connect({ host: ${JSON.stringify(host)}, port: ${port}, timeout: 3000 });
      socket.once('connect', () => process.exit(0)); socket.once('timeout', () => process.exit(1)); socket.once('error', () => process.exit(1));`,
    );
    return true;
  } catch {
    return false;
  }
};
const address = Object.values(inspected.NetworkSettings.Networks)[0].IPAddress;
check('the web app reaches it', reaches('web', 'claude-login', 8789));
check('the agent does not', !reaches('agent', 'claude-login', 8789) && !reaches('agent', address, 8789));
check('it reaches no database and no agent', !reaches('claude-login', 'postgres', 5432) && !reaches('claude-login', 'agent', 8787));
console.log(execFileSync('docker', ['stats', '--no-stream', '--format', '{{.Name}} {{.MemUsage}}'], { encoding: 'utf8' }).trim());
