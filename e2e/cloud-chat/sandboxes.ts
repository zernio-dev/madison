import { execFileSync } from 'node:child_process';

/** The containers of the hosted Madison that start.sh runs: Docker's list is of the whole computer, so one spec runs at a time. */

/** Not the runtime's own helper beside each sandbox: it runs nothing of ours. */
const noHelper = (name: string) => name !== '' && !name.endsWith('-proxy');
/** The containers that run now. */
export const containersNow = () =>
  execFileSync('docker', ['ps', '--format', '{{.Names}}'], { encoding: 'utf8' }).split('\n').filter(noHelper);
/**
 * The containers that Docker made since `from` (milliseconds): the sandboxes. All the others run before the tests. Only for a moment ago:
 * Docker keeps its last 256 events, and each `docker top` and `docker exec` is one or more.
 */
export const sandboxesSince = (from: number) =>
  execFileSync(
    'docker',
    [
      'events',
      ...['--since', String(from / 1000), '--until', String(Date.now() / 1000)],
      ...['--filter', 'type=container', '--filter', 'event=create', '--format', '{{.Actor.Attributes.name}}'],
    ],
    { encoding: 'utf8' },
  )
    .split('\n')
    .filter(noHelper);
