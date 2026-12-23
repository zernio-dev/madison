// The Durable Object of one lane's sandbox (sandbox-host.ts), as the platform gives its parts. Only the workspace object calls it.

import { DirectoryBackup, S3Mount } from '@cloudflare/sandbox';
import { DurableObject, RpcTarget } from 'cloudflare:workers';
import { brainMount } from '../../../packages/core/madison/brain/store/mount.ts';
import { homesPrefix } from './config.ts';
import { homeCopies } from './home-copies.ts';
import type { HookProps } from './outbound.ts';
import type { BackupRecord, StartOptions } from './ports.ts';
import {
  type HostBackup,
  type HostExec,
  type HostIntercept,
  type HostProcess,
  laneOf,
  SandboxHost,
  type SandboxHostRpc,
  type SandboxLane,
} from './sandbox-host.ts';

export type SandboxEnv = {
  R2_ENDPOINT: string;
  R2_BUCKET: string;
  R2_ACCESS_KEY_ID: string;
  R2_SECRET_ACCESS_KEY: string;
  SANDBOX_IMAGE?: string;
};

type Exports = {
  OutboundHook: (options: { props: HookProps }) => Fetcher;
  /** The storage gateway of the brain mount, which also gets the sandbox that reads. */
  LaneS3Gateway: (options: {
    props: Parameters<ConstructorParameters<typeof S3Mount>[1]>[0]['props'] & { sandbox: SandboxLane };
  }) => Fetcher;
  DirectoryBackupGateway: ConstructorParameters<typeof DirectoryBackup>[1];
};

/** All that this object ever stores: its workspace is deleted. */
const CLOSED = 'closed';

/** A process of the sandbox, as a stub on the workspace object's side. */
class ProcessStub extends RpcTarget implements HostProcess {
  private readonly process: HostProcess;
  constructor(process: HostProcess) {
    super();
    this.process = process;
  }
  exit(): Promise<number> {
    return this.process.exit();
  }
  kill(signal?: number): void | Promise<void> {
    return this.process.kill(signal);
  }
}

export class SandboxObject<Env extends SandboxEnv = SandboxEnv> extends DurableObject<Env> implements SandboxHostRpc {
  private readonly host: SandboxHost;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    const container = ctx.container;
    if (!container) throw new Error('No container is configured for the sandbox Durable Object');
    const exports = ctx.exports as unknown as Exports;
    const name = ctx.id.name ?? null;
    const s3 = new S3Mount(container, ({ props }) => {
      const sandbox = laneOf(name);
      if (!sandbox) throw new Error('this sandbox has no lane');
      return exports.LaneS3Gateway({ props: { ...props, sandbox } });
    });
    this.host = new SandboxHost({
      name,
      container: {
        get running() {
          return container.running;
        },
        start: (options) => container.start(options),
        exec: (cmd, options) => container.exec(cmd, options),
        destroy: (reason) => container.destroy(reason),
        setInactivityTimeout: (ms) => container.setInactivityTimeout(ms),
        interceptOutboundHttp: (addr, binding) => container.interceptOutboundHttp(addr, binding as Fetcher),
        interceptOutboundHttps: (addr, binding) => container.interceptOutboundHttps(addr, binding as Fetcher),
        interceptAllOutboundHttp: (binding) => container.interceptAllOutboundHttp(binding as Fetcher),
      },
      mounts: {
        mountBrain: (workspaceId) =>
          s3.mount(
            brainMount({
              workspaceId,
              endpoint: env.R2_ENDPOINT,
              bucket: env.R2_BUCKET,
              accessKeyId: env.R2_ACCESS_KEY_ID,
              secretAccessKey: env.R2_SECRET_ACCESS_KEY,
            }),
          ),
      },
      homes: (workspaceId) =>
        homeCopies(new DirectoryBackup(container, exports.DirectoryBackupGateway, { binding: 'BRAIN', prefix: homesPrefix(workspaceId) })),
      hook: (props) => exports.OutboundHook({ props }),
      image: container.images[env.SANDBOX_IMAGE ?? 'agent'] ?? '',
      stub: (process) => new ProcessStub(process),
      closed: { get: () => ctx.storage.kv.get(CLOSED) === true, set: () => ctx.storage.kv.put(CLOSED, true) },
    });
  }

  start(workspaceId: string, options: Omit<StartOptions, 'image'>, inactivityMs: number, startId: string) {
    return this.host.start(workspaceId, options, inactivityMs, startId);
  }
  running(workspaceId: string) {
    return this.host.running(workspaceId);
  }
  exec(workspaceId: string, argv: string[], options: HostExec, startId: string) {
    return this.host.exec(workspaceId, argv, options, startId);
  }
  intercept(workspaceId: string, what: HostIntercept, props: HookProps, startId: string) {
    return this.host.intercept(workspaceId, what, props, startId);
  }
  mountBrain(workspaceId: string, startId: string) {
    return this.host.mountBrain(workspaceId, startId);
  }
  interceptHomes(workspaceId: string, startId: string) {
    return this.host.interceptHomes(workspaceId, startId);
  }
  saveHome(workspaceId: string, what: HostBackup, startId: string) {
    return this.host.saveHome(workspaceId, what, startId);
  }
  restoreHome(workspaceId: string, record: BackupRecord, dir: string | undefined, startId: string) {
    return this.host.restoreHome(workspaceId, record, dir, startId);
  }
  destroy(workspaceId: string, reason: string, startId?: string) {
    return this.host.destroy(workspaceId, reason, startId);
  }
  close(workspaceId: string, reason: string) {
    return this.host.close(workspaceId, reason);
  }
}
