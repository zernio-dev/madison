#!/usr/bin/env node
// The log sender of the hosted cloud (infra/worker/src/log-sender/): is it on, and do the three Workers give it their logs.
// It is off by default, and nothing here stops a deploy: what goes wrong is a warning.
//
//   node scripts/cloud/log-sender.mjs state
//     (.github/workflows/cloud-deploy.yml) prints `on` when WORKER_SECRET_LOG_DESTINATION_URL and _TOKEN are both set and right, else
//     `off`. Why it is off goes to stderr, never a value.
//
//   node scripts/cloud/log-sender.mjs attach <wrangler.json> ...
//     (before each Worker's deploy) with LOG_DESTINATION=on, adds the log sender to the `tail_consumers` of each config; with `off`, takes
//     it out, so that a Worker that had it stops. Another tail Worker stays, also one that only the live Worker has. The configs stay as
//     they are when the log sender was never deployed, and with any other value: the step that says on or off did not end.
//     Reads CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID.
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { cloudflareApi, parseJsonc } from './hyperdrive.mjs';

const SENDER = parseJsonc(readFileSync(new URL('../../infra/worker/wrangler.log-sender.jsonc', import.meta.url), 'utf8')).name;

/** Whether the lines go out, and what to tell when a setting is wrong. No value is in `why`. */
export function stateOf({ url, token }) {
  if (!url && !token) return { on: false, why: null };
  if (!url) return { on: false, why: 'LOG_DESTINATION_TOKEN is set and LOG_DESTINATION_URL is not' };
  if (!token) return { on: false, why: 'LOG_DESTINATION_URL is set and LOG_DESTINATION_TOKEN is not' };
  if (/\s/.test(token)) return { on: false, why: 'LOG_DESTINATION_TOKEN has a space or a new line in it' };
  const { protocol, username, password } = URL.canParse(url) ? new URL(url) : {};
  if (protocol !== 'https:' || username || password || /\s/.test(url)) {
    return { on: false, why: 'LOG_DESTINATION_URL is not an https:// address, or has a login or a space in it' };
  }
  return { on: true, why: null };
}

/** The config with the log sender or without it. `live`: the tail Workers that the Worker has now, which a config without the field keeps. */
export function attached(config, { on, live }) {
  const now = config.tail_consumers ?? live;
  const others = now.filter(({ service }) => service !== SENDER);
  if (!on && others.length === now.length && !live.some(({ service }) => service === SENDER)) return config;
  return { ...config, tail_consumers: on ? [...others, { service: SENDER }] : others };
}

/** The tail Workers of a Worker, or null when there is no such Worker. */
export async function tailsOf(api, name) {
  try {
    const { tail_consumers: tails } = await api('GET', `/workers/scripts/${name}/settings`);
    return (tails ?? []).map(({ service, environment }) => (environment ? { service, environment } : { service }));
  } catch (error) {
    if (error?.status === 404) return null;
    throw error;
  }
}

async function main([command, ...paths], env) {
  if (command === 'state' && paths.length === 0) {
    const { on, why } = stateOf({ url: env.WORKER_SECRET_LOG_DESTINATION_URL, token: env.WORKER_SECRET_LOG_DESTINATION_TOKEN });
    if (why) console.error(`::warning::No line goes to a log destination: ${why}`);
    console.log(on ? 'on' : 'off');
    return;
  }
  if (command !== 'attach' || paths.length === 0) throw new Error('usage: log-sender.mjs state | attach <wrangler.json> ...');
  // Each failure is a warning: the deploy of the Workers goes on with the configs as they are.
  const left = [...paths];
  try {
    const state = env.LOG_DESTINATION;
    if (state !== 'on' && state !== 'off') throw new Error('it is not known whether a log destination is set');
    const on = state === 'on';
    const fetchImpl = (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(20_000) });
    const api = cloudflareApi({ token: env.CLOUDFLARE_API_TOKEN, accountId: env.CLOUDFLARE_ACCOUNT_ID, fetchImpl });
    const deployed = (await tailsOf(api, SENDER)) !== null;
    for (const path of paths) {
      const config = parseJsonc(readFileSync(path, 'utf8'));
      if (deployed) {
        const next = attached(config, { on, live: (await tailsOf(api, config.name)) ?? [] });
        if (next !== config) writeFileSync(path, `${JSON.stringify(next, null, 2)}\n`);
      }
      console.log(`${config.name}: ${deployed && on ? 'its logs go to the log sender' : 'no log sender'}`);
      left.shift();
    }
  } catch (error) {
    console.log(`::warning::The log sender was not set for ${left.join(', ')}: ${error.message}`);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2), process.env).catch((error) => {
    console.error(`::warning::${error.message}`);
    process.exitCode = 1;
  });
}
