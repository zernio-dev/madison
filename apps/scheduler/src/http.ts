/**
 * The one route of the Node scheduler: `POST /sweep` `{ kind, customerId? }` runs a sweep now and answers how it ended. The
 * "Run the … checks now" buttons of the web app reach it through packages/core/madison/services/request-sweep.ts, with `CRON_SECRET`.
 */
import { createHash, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { z } from 'zod';
import { reportError } from '@madison/errors';
import { storedCheckError } from '@madison/core/madison/stored-errors';
import type { ZernioApi } from '@madison/core/zernio-api';
import { allAccounts, enabledAccounts, isShadow, sweep, type RunLogger, type SchedulerRuntime } from './run-scheduled';
import type { AccountSweepOutcome } from './run-sweeps';

/** A shorter secret is too easy to guess: the route would run Zernio reads and agent jobs for anyone who finds it. */
export const MIN_SECRET_LENGTH = 32;
const MAX_BODY_BYTES = 16 * 1024;

const sweepBodySchema = z.object({
  kind: z.enum(['hourly', 'daily', 'weekly']),
  /** One account's sweep, even a disabled one; absent sweeps every enabled account. */
  customerId: z.string().min(1).optional(),
});

/** What a sweep reads Zernio with, or why it cannot yet: the web app may still wait for a person to type the key. */
export type SweepClient = () => Promise<{ client: ZernioApi } | { missing: string }>;

export interface SweepRoute {
  /** `CRON_SECRET`. Unset or too short: the route answers 503 to every request that is for it. */
  secret: string | undefined;
  runtime: SchedulerRuntime;
  client: SweepClient;
  /** Runs before each sweep, as before each run of the timer. Must not throw. */
  beforeSweep?: () => void;
  logger: Pick<RunLogger, 'info' | 'warn' | 'error'>;
}

/** True when `given` is `Bearer <secret>`. Both sides are hashed first, so the compare takes the same time whatever the length. */
export function isAuthorizedBearer(given: string | undefined, secret: string): boolean {
  const digest = (text: string) => createHash('sha256').update(text).digest();
  return timingSafeEqual(digest(given ?? ''), digest(`Bearer ${secret}`));
}

const summaryOf = ({ customerId, platform, sweepId, status, counts, notSetUp, error }: AccountSweepOutcome) => ({
  customerId,
  platform,
  sweepId,
  status,
  counts,
  ...(notSetUp ? { notSetUp } : {}),
  ...(error ? { error } : {}),
});

type Answer = { status: number; body: unknown };
const failure = (status: number, error: string): Answer => ({ status, body: { error } });

async function readBody(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    size += (chunk as Buffer).length;
    // A sweep body is a few bytes. A long one is read to its end and dropped, so that the caller gets its 400, not a reset.
    if (size <= MAX_BODY_BYTES) chunks.push(chunk as Buffer);
  }
  if (size > MAX_BODY_BYTES) return null;
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    return null;
  }
}

const NO_KEY = 'Madison cannot use Zernio now, so no check can run. The owner can check Zernio in Settings.';

async function manualSweep(route: SweepRoute, request: IncomingMessage): Promise<Answer> {
  const { runtime } = route;
  const log = (line: string) => route.logger.error(line);
  const parsed = sweepBodySchema.safeParse(await readBody(request));
  if (!parsed.success) return failure(400, 'Body must be { kind: hourly | daily | weekly, customerId? }');
  const { kind, customerId } = parsed.data;
  route.beforeSweep?.();
  // A named account is swept even when its crons are off; "every account" means the enabled ones, as on the crons.
  const accounts = customerId ? allAccounts().filter((account) => account.customerId === customerId) : enabledAccounts();
  if (accounts.length === 0)
    return failure(400, customerId ? `Madison watches no ad account ${customerId}` : 'Madison has no enabled ad account');
  let outcomes: AccountSweepOutcome[];
  try {
    // Inside the try: with the database down, the key cannot be read, and the caller should be told why.
    const zernio = await route.client();
    if ('missing' in zernio)
      return failure(503, reportError({ where: 'run a check by hand', error: zernio.missing, text: NO_KEY, log }).text);
    const work = sweep({ runtime, client: zernio.client, kind, trigger: 'manual', now: new Date(), accounts });
    // The caller may leave (the web app gives up after 4.5 minutes). A stop of the process still waits for the sweep.
    runtime.waitUntil(work.catch(() => undefined));
    outcomes = await work;
  } catch (error) {
    return failure(500, storedCheckError({ where: `the ${kind} check by hand failed`, error, log }));
  }
  // The first account's sweep answers at the top, as before there were several; `accounts` has each one.
  const [first] = outcomes;
  const body = {
    sweepId: first.sweepId,
    status: first.status,
    counts: first.counts,
    shadow: isShadow(runtime.env),
    accounts: outcomes.map(summaryOf),
  };
  // A sweep of that kind that is already running (the database says so) is skipped, whoever started it.
  if (outcomes.every((outcome) => outcome.status === 'skipped'))
    return { status: 409, body: { ...body, error: `A ${kind} sweep is already running` } };
  const failed = outcomes.find((outcome) => outcome.status === 'failed');
  if (failed) return { status: 500, body: { ...body, error: failed.error } };
  return { status: 200, body };
}

/** The answer to one request. Never reads the body of a request that is not allowed. */
async function answer(route: SweepRoute, request: IncomingMessage): Promise<{ status: number; body: unknown } | 'not-found'> {
  // By hand: `new URL` throws on a target such as `//`, and reads `//x/sweep` as `/sweep`.
  const path = (request.url ?? '/').split('?')[0];
  if (request.method !== 'POST' || path !== '/sweep') return 'not-found';
  if (!route.secret || route.secret.length < MIN_SECRET_LENGTH) {
    return failure(
      503,
      `CRON_SECRET is not set, or is shorter than ${MIN_SECRET_LENGTH} characters, so the scheduler runs no sweep on request`,
    );
  }
  if (!isAuthorizedBearer(request.headers.authorization, route.secret)) return failure(401, 'Unauthorized');
  return manualSweep(route, request);
}

function send(response: ServerResponse, status: number, body: unknown): void {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  response.writeHead(status, {
    'content-type': typeof body === 'string' ? 'text/plain; charset=utf-8' : 'application/json',
    'cache-control': 'no-store',
  });
  response.end(text);
}

export interface SweepServer {
  /** The port it listens on: the one asked for, or the one the system gave for port 0. */
  port: number;
  /** Stops taking requests. A sweep in flight ends first. */
  close(): Promise<void>;
}

/** The port as a number, or an error that names the setting. */
export function parsePort(value: string | undefined, fallback: number): number {
  if (value === undefined || value.trim() === '') return fallback;
  const port = Number(value);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error(`MADISON_SCHEDULER_PORT must be a port number, not "${value}"`);
  return port;
}

export function startSweepServer({ route, host, port }: { route: SweepRoute; host: string; port: number }): Promise<SweepServer> {
  const server: Server = createServer((request, response) => {
    answer(route, request)
      .then((result) => (result === 'not-found' ? send(response, 404, 'Not found') : send(response, result.status, result.body)))
      .catch((error: unknown) => {
        // The message may hold a header or a key: log the kind of failure only. A throw of `send` is caught here too.
        route.logger.error('The sweep route failed', { error: error instanceof Error ? error.name : 'unknown' });
        if (!response.headersSent) send(response, 500, { error: 'Internal error' });
        else response.destroy();
      });
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.off('error', reject);
      // A later error of the server must not stop the timer.
      server.on('error', (error) => route.logger.error('The sweep route has an error', { error: error.message }));
      resolve({
        port: (server.address() as AddressInfo).port,
        close: () =>
          new Promise<void>((done) => {
            server.close(() => done());
            server.closeIdleConnections();
          }),
      });
    });
  });
}
