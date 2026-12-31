// The cloud Worker of the Workspace Durable Object (MADISON_MODE=cloud only; self-hosted Madison does not use it). Thin
// glue to the platform: the logic is in workspace.ts (the object) and outbound.ts (the hook), which the tests run with
// fakes. The app Worker signs members in and reaches the object through its Durable Object binding; this
// Worker answers no public request.

import { DirectoryBackup, S3Gateway as SdkS3Gateway, S3Mount } from '@cloudflare/sandbox';
import type { Question, Report } from '@madison/chat-tools';
import { DurableObject, WorkerEntrypoint } from 'cloudflare:workers';
import { getDb, withWorkspace } from '../../../packages/core/db/client.ts';
import { withRequestDatabase } from '../../../packages/core/db/request-database.ts';
import { sandboxUsage } from '../../../packages/core/limits/cost.ts';
import { SqlCounterStore } from '../../../packages/core/limits/counters.ts';
import { WorkspaceLimits } from '../../../packages/core/limits/enforce.ts';
import { readKillSwitch } from '../../../packages/core/limits/kill-switch.ts';
import { getStaffDb, loadWorkspaceLimits, PgSpendLedger, pgUsageSink, recordStaffAlert } from '../../../packages/core/limits/pg.ts';
import { readCaps } from '../../../packages/core/limits/policy.ts';
import { alertLineText, SqlAlertMarks, StaffWatch } from '../../../packages/core/limits/staff-alert.ts';
import { stoppedByDeploy } from '../../../packages/core/limits/service-stop.ts';
import type { WorkspaceLimitRpc } from '../../../packages/core/limits/workspace-rpc.ts';
import type { JobModel, JobResultSchema, JobRunAnswer, WorkspaceJobRpc } from '../../../packages/core/madison/workspace-job-rpc.ts';
import type { WorkspaceChatHeaders, WorkspaceChatRpc, ZernioSource } from '../../../packages/core/madison/workspace-chat-rpc.ts';
import {
  brainBase,
  dropChatStaged,
  pruneChatStaged,
  readChatStaged,
  stageChat,
  stagedCard,
  stagedPaths,
} from '../../../packages/core/madison/brain/store/chat-staged.ts';
import { dropChatImages, readChatImage, saveChatImages } from '../../../packages/core/madison/brain/store/chat-images.ts';
import { sniffImageType } from '../../../packages/core/madison/chat/sniff-image-type.ts';
import { brainMount } from '../../../packages/core/madison/brain/store/mount.ts';
import { setCloudChatObjects, type WorkspaceChatObject } from '../../../packages/core/madison/chat/agent-backend.ts';
import { rightsOf } from '../../../packages/core/madison/members/levels.ts';
import { roleOf, roleOfEmail } from '../../../packages/core/madison/members/members.ts';
import { publishChatReport } from '../../../packages/core/madison/repositories/chat-reports.repository.ts';
import { readWorkspaceKey } from '../../../packages/core/madison/secrets/workspace-key.ts';
import { readWorkspaceModelChoice } from '../../../packages/core/madison/secrets/workspace-model-choice.ts';
import { withMadisonRequest, withMadisonWorkspace } from '../../../packages/core/madison/workspaces.ts';
import { runCloudAction } from '../../../packages/core/madison/agent-actions/run-cloud-action.ts';
import { sameSource } from '../../../packages/core/madison/zernio-login/zernio-source.ts';
import { workspaceZernioCredential } from '../../../packages/core/madison/zernio-login/workspace-credential.ts';
import { INACTIVITY_MS, MAX_STREAMS, homesPrefix, LAUNCH_MS, PLAIN_ID, WORKSPACE_ID } from './config.ts';
import { handleOutbound, type HookProps } from './outbound.ts';
import { homeCopies, listHomes } from './home-copies.ts';
import { workspaceSecrets } from './keys.ts';
import { deleteOldHomes, deletesOldHomes } from './old-homes.ts';
import {
  type ActionCall,
  type ActionVerdict,
  type BackupsLike,
  type ModelAnswer,
  type ModelVerdict,
  type Provider,
  type ReportVerdict,
  type KeyCall,
  type Reservation,
  type ShownCall,
  type ShownVerdict,
} from './ports.ts';
import { LimitRpcs } from './limits.ts';
import { alertLine, logLine } from './log-line.ts';
import { mirrorLater, RunLimiter } from './run-limits.ts';
import { BrainReadBlocks, type BrainReader, brainReadUnits, workspaceOfMount } from './brain-reads.ts';
import { CHAT_LANES, type SandboxHostRpc, type SandboxLane, sandboxName } from './sandbox-host.ts';
import type { SandboxObject } from './sandbox-object.ts';
import { apart, RemoteContainer, remoteLane } from './sandbox-remote.ts';
import { plainStoragePath } from './storage-path.ts';
import { type LimitAnswer, SweepGate } from './sweeps.ts';
import { DELETED, Workspace as WorkspaceCore, type ZernioAccess } from './workspace.ts';

// S3Mount and DirectoryBackup send the sandbox's storage requests to these entrypoints, which sign them in the Worker.
export { DirectoryBackupGateway } from '@cloudflare/sandbox';
const brainReadBlocks = new BrainReadBlocks();
/** When this isolate made its first workspace object: for the log line of a restart. */
let isolateSince: number | undefined;
/** The SDK's gateway, which holds a mount to its bucket and prefix, behind our own check of the path (storage-path.ts) and our limit (brain-reads.ts). */
export class S3Gateway extends SdkS3Gateway {
  /** Whose reads these are: a run in the workspace object's own container. */
  protected get sandbox(): BrainReader {
    return 'own';
  }
  override async fetch(request: Request): Promise<Response> {
    const props = this.ctx.props;
    // A mount that was taken away: the SDK's own refusal.
    if (props.mode !== 'active') return super.fetch(request);
    const workspaceId = workspaceOfMount(props.keyPrefix);
    // 403, which s3fs does not send again.
    if (!workspaceId || !plainStoragePath(request.url)) return new Response(null, { status: 403 });
    const host = (this.env as Env).WORKSPACE.getByName(workspaceId);
    // Each sandbox has blocks of its own: a run never uses the reads of another.
    const may = await brainReadBlocks.take(`${workspaceId}:${this.sandbox}`, brainReadUnits(request.url), (units) =>
      host.takeBrainReads(units, this.sandbox),
    );
    return may ? super.fetch(request) : new Response(null, { status: 403 });
  }
}
/** The same for the sandboxes in other objects (sandbox-object.ts mounts with it, and names the lane in the props). */
export class LaneS3Gateway extends S3Gateway {
  protected override get sandbox(): BrainReader {
    return (this.ctx.props as unknown as { sandbox: SandboxLane }).sandbox;
  }
}
// The sandboxes beside the workspace object's own, each in an object of its own.
export { SandboxObject } from './sandbox-object.ts';

type Env = {
  WORKSPACE: DurableObjectNamespace<WorkspaceObject>;
  /** The sandboxes beside the workspace object's own (sandbox-host.ts). Only the workspace object calls them. */
  SANDBOX: DurableObjectNamespace<SandboxObject>;
  /** The brain bucket (prefix ws/<id>/): the brain, mounted read-only, and next to it the saved CLI sessions. */
  BRAIN: R2Bucket;
  /** Postgres through Hyperdrive, as the app Worker: the workspace's status and caps (the limits' loadWorkspaceLimits). */
  HYPERDRIVE: Hyperdrive;
  /** The staff login (madison_staff), as the app Worker's: the kill switch's total spend of all workspaces (jobs only). */
  HYPERDRIVE_STAFF: Hyperdrive;
  /** `cloud`: row-level security holds each Postgres read to the workspace (packages/core/db). */
  MADISON_MODE: string;
  /** The S3 endpoint and bucket name of BRAIN, for the brain mount (vars). */
  R2_ENDPOINT: string;
  R2_BUCKET: string;
  /** An R2 token for that bucket only (secrets). The sandbox gets placeholders; S3Gateway signs in the Worker. */
  R2_ACCESS_KEY_ID: string;
  R2_SECRET_ACCESS_KEY: string;
  /**
   * Opens the workspaces' own sealed keys: the model keys and the Zernio key, read per request
   * by the outbound hook. MADISON_SECRET_KEY_V1, the older key, is set only while a rotation runs.
   */
  MADISON_SECRET_KEY: string;
  MADISON_SECRET_KEY_V1?: string;
  /** Madison's client at Zernio (secrets): it renews the token of a workspace's Zernio login. Not set: no workspace has one. */
  ZERNIO_LOGIN_CLIENT_ID?: string;
  ZERNIO_LOGIN_CLIENT_SECRET?: string;
  /** AI Gateway (vars) and its token (a secret: Madison's own, for the gateway's logs and limits; it holds no provider key). */
  AI_GATEWAY_ACCOUNT_ID: string;
  AI_GATEWAY_NAME: string;
  AI_GATEWAY_TOKEN: string;
  /** The Zernio MCP server (var); default as the self-hosted mcp-servers.json. */
  ZERNIO_MCP_URL?: string;
  /** Set (not 0) while the whole service is stopped (a secret; .github/workflows/cloud-stop.yml, limits/service-stop.ts). */
  MADISON_SERVICE_STOPPED?: string;
  /**
   * Where jobs run (var): `own`, in a sandbox beside the chats' (the default), or `shared`, in the workspace object's container as
   * before. `shared` is the way back: Cloudflare refuses a rollback to a version before the class SandboxObject.
   */
  JOB_SANDBOX?: string;
  /** `shared`: all chats run in the object's own container again, one turn at a time. */
  CHAT_SANDBOXES?: string;
  /** Only `on` deletes the HOMEs that all chats of a workspace shared before (var; old-homes.ts). */
  DELETE_OLD_SHARED_HOMES?: string;
  /** The key of the sandbox image in the container's images (var); default `agent`. */
  SANDBOX_IMAGE?: string;
};

/**
 * What a workspace calls Zernio with, read for one call (the app's login: row-level security), so a long chat always has a token
 * that lives. A login or a key that does not open is logged as such (no value).
 */
const zernioOf =
  (bindings: Env) =>
  async (workspaceId: string): Promise<ZernioAccess> => {
    const { secret, login, source } = await withRequestDatabase(bindings.HYPERDRIVE.connectionString, () =>
      workspaceZernioCredential(workspaceId, bindings as unknown as Record<string, string | undefined>, (why) =>
        logLine(`keys ${workspaceId}: zernio: ${why}`),
      ),
    );
    if (login === 'unavailable') throw new Error('no Zernio token now');
    return { secret, source: source ?? null };
  };
const zernioTokenOf = (bindings: Env) => async (workspaceId: string) => (await zernioOf(bindings)(workspaceId)).secret;

/** The loopback entrypoints this Worker exports, with their props (ctx.exports). */
type Exports = {
  OutboundHook: (options: { props: HookProps }) => Fetcher;
  S3Gateway: ConstructorParameters<typeof S3Mount>[1];
  DirectoryBackupGateway: ConstructorParameters<typeof DirectoryBackup>[1];
};

const BACKUP_BINDING = 'BRAIN';

/** The headers of a chat's socket (the app's chat/agent-backend.ts sends the same). */
const WORKSPACE_CHAT_HEADERS: WorkspaceChatHeaders = {
  workspace: 'x-madison-workspace',
  user: 'x-madison-user',
  chat: 'x-madison-chat',
  after: 'x-madison-after',
};

/** The table that alone is left in the storage of a deleted workspace's object: an instance that starts later knows by it that it is deleted. */
const DELETED_MARK = 'workspace_deleted';

/** The tag of the sockets that stream one chat. */
const chatTag = (chatId: string): string => `chat:${chatId}`;

/** The Durable Object of one workspace, named by its id (the app Worker binds this class, apps/web/wrangler.jsonc). */
export class WorkspaceObject extends DurableObject<Env> implements WorkspaceLimitRpc, WorkspaceJobRpc, WorkspaceChatRpc {
  private core: WorkspaceCore;
  /** The scheduler's limit RPCs (limits.ts) on the limits' counters in this object's SQLite. */
  private limitRpcs: LimitRpcs<ReturnType<typeof readCaps>>;
  /** The storage is gone (`destroyWorkspace`), now or in an earlier instance (DELETED_MARK): the object serves no call. */
  private gone = false;
  /** The delete that goes or is done (`destroyWorkspace`); null before one, and after one that failed. */
  private destroying: Promise<void> | null = null;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.gone = ctx.storage.sql.exec('SELECT 1 FROM sqlite_master WHERE name = ?', DELETED_MARK).toArray().length > 0;
    const container = ctx.container;
    if (!container) throw new Error('No container is configured for the Workspace Durable Object');
    const exports = ctx.exports as unknown as Exports;
    const s3 = new S3Mount(container, exports.S3Gateway);
    let backup: DirectoryBackup | null = null;
    // DirectoryBackup keeps one workspace's prefix; the object learns its workspace on the first call (bind).
    const backups = (): DirectoryBackup => {
      const workspaceId = this.core.boundWorkspace();
      if (!workspaceId) throw new Error('the workspace is not bound yet');
      backup ??= new DirectoryBackup(container, exports.DirectoryBackupGateway, {
        binding: BACKUP_BINDING,
        prefix: homesPrefix(workspaceId),
      });
      return backup;
    };
    const backupsLike: BackupsLike = {
      intercept: () => homeCopies(backups()).intercept(),
      backup: (options) => homeCopies(backups()).backup(options),
      restore: (record, options) => homeCopies(backups()).restore(record, options),
      delete: (record) => backups().delete(record as Parameters<DirectoryBackup['delete']>[0]),
      list: async () => {
        const workspaceId = this.core.boundWorkspace();
        if (!workspaceId) throw new Error('the workspace is not bound yet');
        return listHomes(env.BRAIN, workspaceId);
      },
    };
    const counters = new SqlCounterStore(ctx.storage.sql);
    // The stop that a deploy or the cloud-stop workflow sets comes first, with no read: it must work with no database.
    const readRow = async (workspaceId: string) =>
      stoppedByDeploy(this.env.MADISON_SERVICE_STOPPED)
        ? { status: 'stopped' as const, caps: this.installCaps() }
        : loadWorkspaceLimits(undefined, workspaceId, this.installCaps());
    this.limitRpcs = new LimitRpcs(
      {
        database: (staff, run) =>
          withRequestDatabase(this.env.HYPERDRIVE.connectionString, run, staff ? this.env.HYPERDRIVE_STAFF.connectionString : undefined),
        readRow,
        killSwitchOn: async (at) => (await readKillSwitch(new PgSpendLedger(await getStaffDb()), this.installCaps(), at)).on,
        // No sink: a sink that waits on the network would let a second call of a sweep hour in before its mark.
        limits: ({ workspaceId, row, now, killSwitchOn }) =>
          new WorkspaceLimits({
            workspaceId,
            caps: row.caps,
            status: row.status,
            store: counters,
            now: () => now,
            killSwitchOn: async () => killSwitchOn,
          }),
        prune: (now) => counters.prune(now),
        clock: () => new Date(),
        holding: () => runLimiter.holding,
        look: (workspaceId, caps) => runLimiter.look(workspaceId, caps),
      },
      new SweepGate(ctx.storage.sql),
    );
    const mirror = (workspaceId: string) =>
      mirrorLater(
        pgUsageSink(),
        (promise) => ctx.waitUntil(promise),
        (error) =>
          logLine(`limits ${workspaceId}: usage not mirrored: ${(error instanceof Error ? error.message : 'unknown').slice(0, 200)}`),
      );
    const errorLine = (error: unknown) => (error instanceof Error ? error.message : 'unknown').slice(0, 200);
    const watch = new StaffWatch({
      store: counters,
      marks: new SqlAlertMarks(ctx.storage.sql),
      // The line first: it needs no database. The audit row is the mark on the admin page.
      send: (alert, at) => {
        alertLine(alertLineText(alert));
        ctx.waitUntil(
          withRequestDatabase(env.HYPERDRIVE.connectionString, () => recordStaffAlert(alert, at)).catch((error) =>
            logLine(`limits ${alert.workspaceId}: the staff alert of ${alert.cap} has no audit row: ${errorLine(error)}`),
          ),
        );
      },
      failed: (error) => logLine(`limits: a staff alert was not checked: ${errorLine(error)}`),
    });
    // The limiter of the object's own turns and jobs (run-limits.ts): the same caps, counters and row as above.
    const runLimiter = new RunLimiter({
      database: (staff, run) =>
        withRequestDatabase(this.env.HYPERDRIVE.connectionString, run, staff ? this.env.HYPERDRIVE_STAFF.connectionString : undefined),
      readRow,
      killSwitchOn: async (at) => (await readKillSwitch(new PgSpendLedger(await getStaffDb()), this.installCaps(), at)).on,
      // Turns, jobs and their cost go to madison_usage too, which the admin page and the kill switch read.
      limits: ({ workspaceId, row, now, killSwitchOn }) =>
        new WorkspaceLimits({
          workspaceId,
          caps: row.caps,
          status: row.status,
          store: counters,
          sinks: [mirror(workspaceId)],
          now: () => now,
          killSwitchOn: async () => killSwitchOn,
        }),
      counting: (workspaceId, now) =>
        new WorkspaceLimits({
          workspaceId,
          // Not read to count: a setting of a cap that is not valid must not lose what was used.
          caps: readCaps({}),
          status: 'active',
          store: counters,
          sinks: [mirror(workspaceId)],
          now: () => now,
        }),
      restarting: () => this.core.restarting,
      watch,
      prune: (now) => counters.prune(now),
      sandboxUsage,
      webSearchesPerTurn: (caps) => caps.webSearchesPerTurn,
      clock: () => new Date(),
      log: logLine,
    });
    this.core = new WorkspaceCore({
      sql: ctx.storage.sql,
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
      backups: backupsLike,
      hook: (props) => exports.OutboundHook({ props }),
      // Jobs, and the chats beside the first one, run in the containers of other objects. JOB_SANDBOX=shared and CHAT_SANDBOXES=shared
      // take that back.
      sandboxes: {
        lanes: ['job', ...CHAT_LANES],
        open: (lane, workspaceId, lastStart) => {
          const remote = new RemoteContainer({
            host: () => env.SANDBOX.getByName(sandboxName(workspaceId(), lane)) as unknown as SandboxHostRpc,
            workspaceId,
            lastStart,
            inactivityMs: INACTIVITY_MS,
            closeOnlyStarted: lane !== 'job',
            log: logLine,
          });
          return remoteLane(remote);
        },
      },
      jobsApart: apart(env.JOB_SANDBOX),
      chatsApart: apart(env.CHAT_SANDBOXES),
      sockets: (chatId) => ctx.getWebSockets(chatTag(chatId)),
      // The owner's choice in Settings (its sealed row), read before each run in the workspace's own transaction (the
      // app's login: row-level security). Null: Claude, its default model.
      modelChoice: (workspaceId) => {
        const settings = env as unknown as Record<string, string | undefined>;
        return withRequestDatabase(env.HYPERDRIVE.connectionString, () =>
          withWorkspace(workspaceId, (db) => readWorkspaceModelChoice(db, workspaceId, settings), settings),
        );
      },
      // Before a chat's run: with no key for its CLI, the chat says so and no sandbox starts (the hook reads it the same way).
      hasModelKey: async (workspaceId, provider) => {
        const settings = env as unknown as Record<string, string | undefined>;
        const secrets = workspaceSecrets(
          (id, name) =>
            withRequestDatabase(env.HYPERDRIVE.connectionString, () =>
              // A key stored but not opened is logged as such (no value), as the hook does: the chat then asks for a key.
              withWorkspace(
                id,
                (db) => readWorkspaceKey(db, id, name, settings, (why) => logLine(`keys ${id}: ${name}: ${why}`)),
                settings,
              ),
            ),
          zernioTokenOf(env),
        );
        return (await secrets.modelKey(workspaceId, provider)) !== null;
      },
      rightsOf: (workspaceId, who) => {
        const settings = env as unknown as Record<string, string | undefined>;
        return withRequestDatabase(env.HYPERDRIVE.connectionString, () =>
          withWorkspace(
            workspaceId,
            async (db) =>
              rightsOf('email' in who ? await roleOfEmail(db, workspaceId, who.email) : await roleOf(db, workspaceId, who.userId)),
            settings,
          ),
        );
      },
      // A chat's brain edits: the brain's versions for its writable copy, and what it staged, in the brain
      // bucket outside the brain (chat-staged.ts).
      brainEdits: {
        base: (workspaceId) => brainBase(env.BRAIN, workspaceId),
        staged: (workspaceId, chatId) => readChatStaged(env.BRAIN, workspaceId, chatId),
        stage: (workspaceId, chatId, input) => stageChat(env.BRAIN, workspaceId, chatId, input),
        paths: (workspaceId, chatId) => stagedPaths(env.BRAIN, workspaceId, chatId),
        card: (workspaceId, chatId) => stagedCard(env.BRAIN, workspaceId, chatId),
        drop: (workspaceId, chatId, ifVersion) => dropChatStaged(env.BRAIN, workspaceId, chatId, ifVersion),
        prune: (workspaceId, chatId, signal) => pruneChatStaged(env.BRAIN, workspaceId, chatId, signal),
      },
      // The images that people attach to a message: beside the staged files, outside the brain.
      chatImages: {
        typeOf: sniffImageType,
        save: (workspaceId, chatId, messageId, images) => saveChatImages(env.BRAIN, workspaceId, chatId, messageId, images),
        read: (workspaceId, chatId, messageId, index) => readChatImage(env.BRAIN, workspaceId, chatId, messageId, index),
        drop: (workspaceId, chatId) => dropChatImages(env.BRAIN, workspaceId, chatId),
      },
      // A chat's report (publish_report): its row, in the workspace's own transaction (the app's login: row-level security).
      saveReport: (workspaceId, chatId, { reportId, ...content }) => {
        const settings = env as unknown as Record<string, string | undefined>;
        const from = Date.now();
        return withRequestDatabase(env.HYPERDRIVE.connectionString, () =>
          withWorkspace(
            workspaceId,
            async (db) => {
              // The object waits 10 s (SAVE_REPORT_MS). After a slow connect the write does not start; one that started has two
              // statements of 2 s at most. So a report that the object gave up is not saved later.
              if (Date.now() - from > 4000) throw new Error('The database answered too late to save the report');
              await db.execute("SET LOCAL statement_timeout = '2s'");
              return publishChatReport(db, { workspaceId, sessionId: chatId, reportId, content });
            },
            settings,
          ),
        );
      },
      // The routine, alert and chat tools: core's own action, in the workspace's context and transaction.
      runAction: (workspaceId, action) => {
        const settings = env as unknown as Record<string, string | undefined>;
        const from = Date.now();
        // launch_chat and delete_chat reach the chats in this same object, as the app does from its own Worker.
        setCloudChatObjects((id) => env.WORKSPACE.getByName(id) as unknown as WorkspaceChatObject);
        // launch_chat opens a chat and sends its first message through this same object, as a request of the app does: each statement
        // commits by itself, so the chat's row is there when the run starts, and no transaction waits for the message.
        if (action.tool === 'launch_chat')
          return withRequestDatabase(env.HYPERDRIVE.connectionString, () =>
            withMadisonRequest(
              workspaceId,
              async () => {
                if (Date.now() - from > 4000) throw new Error('The database answered too late');
                // The title is written after the answer.
                const later = (task: () => Promise<void>) => ctx.waitUntil(task());
                return runCloudAction(getDb(), workspaceId, action, { later, launchMs: LAUNCH_MS });
              },
              settings,
            ),
          );
        return withRequestDatabase(env.HYPERDRIVE.connectionString, () =>
          withMadisonWorkspace(
            workspaceId,
            async (db) => {
              // The object waits 10 s (ACTION_MS) and then says that it does not know: after a slow connect nothing starts.
              if (Date.now() - from > 4000) throw new Error('The database answered too late');
              await db.execute("SET LOCAL statement_timeout = '2s'");
              return runCloudAction(db, workspaceId, action);
            },
            settings,
          ),
        );
      },
      // The API of the hook's Zernio MCP server (zernioApiOf of the agent service): v1 unless its path is /v2/.
      zernioApi: /^[a-z]+:\/\/[^/]+\/v2\//.test(zernioMcpUrl(env)) ? 'v2' : 'v1',
      // For the chats' staged ad changes: the workspace's own Zernio login or key, read per list or decision (as the hook does).
      zernioAccess: zernioOf(env),
      sameZernio: sameSource,
      setAlarm: (at) => ctx.storage.setAlarm(at),
      isolateSince: (isolateSince ??= Date.now()),
      restart: async (reason) => ctx.abort(reason),
      sync: () => ctx.storage.sync(),
      waitUntil: (promise) => ctx.waitUntil(promise),
      // The limits' caps before each turn and job, and each run's time cap (run-limits.ts).
      limiter: runLimiter,
      image: container.images[env.SANDBOX_IMAGE ?? 'agent'] ?? '',
      log: logLine,
    });
  }

  /** The workspace is being deleted, or is deleted. */
  private get deleted(): boolean {
    return this.gone || this.core.deleted;
  }

  /** The app reaches each object by the workspace's id as its name (getByName): a call for another workspace is refused. */
  private bind(workspaceId: string): void {
    if (this.deleted) throw new Error(DELETED);
    this.core.bind(workspaceId, this.ctx.id.name ?? null);
  }

  /**
   * The socket of one chat's events, from the app Worker after it signed the member in (WorkspaceChatHeaders): the
   * stored events after `after` first, then each new one. The socket only streams: what it sends is ignored.
   */
  override async fetch(request: Request): Promise<Response> {
    if (request.headers.get('upgrade')?.toLowerCase() !== 'websocket') return new Response('Expected a WebSocket', { status: 426 });
    const workspaceId = request.headers.get(WORKSPACE_CHAT_HEADERS.workspace) ?? '';
    const userId = request.headers.get(WORKSPACE_CHAT_HEADERS.user) ?? '';
    const chatId = request.headers.get(WORKSPACE_CHAT_HEADERS.chat) ?? '';
    const after = Number(request.headers.get(WORKSPACE_CHAT_HEADERS.after) ?? '0');
    if (!WORKSPACE_ID.test(workspaceId) || !PLAIN_ID.test(userId) || !PLAIN_ID.test(chatId) || !Number.isSafeInteger(after) || after < 0)
      return new Response('Bad request', { status: 400 });
    this.bind(workspaceId);
    if (this.ctx.getWebSockets(`user:${userId}`).length >= MAX_STREAMS) return new Response('Too many open chats', { status: 429 });
    const pair = new WebSocketPair();
    this.ctx.acceptWebSocket(pair[1], [chatTag(chatId), `user:${userId}`]);
    // No await from the accept to the end of the replay: no new event of the chat can fall between the two.
    this.core.replay(pair[1], chatId, after);
    return new Response(null, { status: 101, webSocket: pair[0] });
  }

  override async webSocketMessage(): Promise<void> {
    // The app Worker sends nothing on a chat's socket; its calls are the RPCs below.
  }

  override async webSocketClose(ws: WebSocket, code: number): Promise<void> {
    ws.close(code === 1005 || code === 1006 ? 1000 : code, 'closed');
  }

  override async alarm(): Promise<void> {
    if (this.gone) return;
    await this.core.alarm();
  }

  /**
   * The object's part of a workspace's delete (workspace-exit/delete.ts, which marked the workspace `deleting` first): the
   * run and its sandbox stop, the open chats close, and all of the object's storage goes (chats, cards, counters, the
   * alarm). Its files in R2 are the caller's next step. Calling it again is safe.
   */
  async destroyWorkspace(workspaceId: string): Promise<void> {
    if (!this.destroying) {
      // By an earlier instance: the delete goes on with its next step.
      if (this.gone) return;
      this.core.bind(workspaceId, this.ctx.id.name ?? null);
      const work = this.destroyAll();
      this.destroying = work;
      // It did not end: the next call tries again.
      work.catch(() => {
        this.destroying = null;
      });
    }
    await this.destroying;
  }

  private async destroyAll(): Promise<void> {
    await this.core.destroy();
    for (const socket of this.ctx.getWebSockets()) {
      try {
        socket.close(1001, 'deleted');
      } catch {
        // Closed meanwhile.
      }
    }
    this.gone = true;
    try {
      await this.ctx.storage.deleteAlarm();
      await this.ctx.storage.deleteAll();
      this.ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS ${DELETED_MARK} (at INTEGER)`);
    } catch (error) {
      this.gone = false;
      throw error;
    }
  }

  // RPC for the app and the jobs' Workflow (apps/scheduler). Each call names the workspace, checked against the bound one.
  async runJob(workspaceId: string, jobId: string, prompt: string, resultSchema: JobResultSchema, again?: JobModel): Promise<JobRunAnswer> {
    if (this.deleted) return { status: 'not-started', error: DELETED, plain: true };
    this.bind(workspaceId);
    return this.core.runJob(jobId, prompt, resultSchema, again);
  }
  async configure(workspaceId: string, settings: { provider?: Provider; model?: string | null }): Promise<void> {
    this.bind(workspaceId);
    this.core.configure(settings);
  }
  async storeGet(workspaceId: string, key: string): Promise<string | null> {
    this.bind(workspaceId);
    return this.core.storeGet(key);
  }
  async storePut(workspaceId: string, key: string, value: string | null): Promise<void> {
    this.bind(workspaceId);
    this.core.storePut(key, value);
  }

  // RPC for the app's chats (WorkspaceChatRpc, packages/core/madison/chat/agent-backend.ts).
  async sendMessage(workspaceId: string, message: Parameters<WorkspaceChatRpc['sendMessage']>[1]) {
    this.bind(workspaceId);
    return (await this.core.notAllowedToChat({ email: message.userEmail })) ?? this.core.sendMessage(message);
  }
  async chatImage(workspaceId: string, image: Parameters<WorkspaceChatRpc['chatImage']>[1]) {
    this.bind(workspaceId);
    return this.core.chatImage(image);
  }
  async answerCard(workspaceId: string, answer: Parameters<WorkspaceChatRpc['answerCard']>[1]) {
    this.bind(workspaceId);
    return (await this.core.notAllowedToChat({ userId: answer.userId })) ?? this.core.answerCard(answer);
  }
  async answerQuestion(workspaceId: string, answer: Parameters<WorkspaceChatRpc['answerQuestion']>[1]) {
    this.bind(workspaceId);
    return (await this.core.notAllowedToChat({ userId: answer.userId })) ?? this.core.answerQuestion(answer);
  }
  async answerPlan(workspaceId: string, answer: Parameters<WorkspaceChatRpc['answerPlan']>[1]) {
    this.bind(workspaceId);
    return (await this.core.notAllowedToChat({ userId: answer.userId })) ?? this.core.answerPlan(answer);
  }
  async setChatMode(workspaceId: string, chat: Parameters<WorkspaceChatRpc['setChatMode']>[1]) {
    this.bind(workspaceId);
    return this.core.setChatMode(chat);
  }
  async setChatModel(workspaceId: string, chat: Parameters<WorkspaceChatRpc['setChatModel']>[1]) {
    this.bind(workspaceId);
    return this.core.setChatModel(chat);
  }
  async writeTitle(workspaceId: string, message: Parameters<WorkspaceChatRpc['writeTitle']>[1]) {
    this.bind(workspaceId);
    return this.core.writeTitle(message);
  }
  async draftRule(workspaceId: string, words: Parameters<WorkspaceChatRpc['draftRule']>[1]) {
    this.bind(workspaceId);
    return this.core.draftRule(words);
  }
  async rewindChat(workspaceId: string, chat: Parameters<WorkspaceChatRpc['rewindChat']>[1]) {
    this.bind(workspaceId);
    return this.core.rewindChat(chat);
  }
  async interruptChat(workspaceId: string, chatId: string): Promise<void> {
    this.bind(workspaceId);
    this.core.interruptChat(chatId);
  }
  async closeChat(workspaceId: string, chatId: string): Promise<void> {
    this.bind(workspaceId);
    this.core.closeChat(chatId);
  }
  async chatRuntime(workspaceId: string, chatId: string) {
    this.bind(workspaceId);
    return this.core.chatRuntime(chatId);
  }
  async refusedCalls(workspaceId: string) {
    this.bind(workspaceId);
    return this.core.refusedCalls();
  }
  async chatEvents(workspaceId: string, chatId: string, after: number) {
    this.bind(workspaceId);
    return this.core.chatEvents(chatId, after);
  }
  async savedHomes(workspaceId: string) {
    this.bind(workspaceId);
    return this.core.savedHomes();
  }
  /** The scheduler asks this each day; the switch decides here. */
  async deleteOldHomes(workspaceId: string) {
    this.bind(workspaceId);
    return deleteOldHomes(this.env.BRAIN, workspaceId, deletesOldHomes(this.env.DELETE_OLD_SHARED_HOMES));
  }
  async purgeChat(workspaceId: string, chatId: string) {
    this.bind(workspaceId);
    return this.core.purgeChat(chatId);
  }
  async adChanges(workspaceId: string, chatId: string) {
    this.bind(workspaceId);
    return this.core.adChanges(chatId);
  }
  async decideAdChange(workspaceId: string, decision: Parameters<WorkspaceChatRpc['decideAdChange']>[1]) {
    this.bind(workspaceId);
    return this.core.decideAdChange(decision);
  }
  async adChangeResults(workspaceId: string, confirms: Parameters<WorkspaceChatRpc['adChangeResults']>[1]) {
    this.bind(workspaceId);
    return this.core.adChangeResults(confirms);
  }
  async prepareAdChanges(workspaceId: string, click: Parameters<WorkspaceChatRpc['prepareAdChanges']>[1]) {
    this.bind(workspaceId);
    return this.core.prepareAdChanges(click);
  }
  async startAdChanges(workspaceId: string, batchId: string) {
    this.bind(workspaceId);
    return this.core.startAdChanges(batchId);
  }
  async stopAdChanges(workspaceId: string, confirms: Parameters<WorkspaceChatRpc['stopAdChanges']>[1]) {
    this.bind(workspaceId);
    return this.core.stopAdChanges(confirms);
  }
  async brainRun(workspaceId: string, chatId: string) {
    this.bind(workspaceId);
    return this.core.brainRun(chatId);
  }
  async stagedBrain(workspaceId: string, chatId: string, shown?: string | null) {
    this.bind(workspaceId);
    return this.core.stagedBrain(chatId, shown);
  }
  async stagedBrainDecided(workspaceId: string, decision: Parameters<WorkspaceChatRpc['stagedBrainDecided']>[1]) {
    this.bind(workspaceId);
    return this.core.stagedBrainDecided(decision.chatId, decision);
  }

  /** The scheduler's limiter before the sweeps of one message (apps/scheduler/src/cloud/limits.ts; limits.ts here). */
  async startSweep(input: { workspaceId: string; hour: Date }): Promise<LimitAnswer> {
    if (this.deleted) return { allowed: false, reason: DELETED };
    this.bind(input.workspaceId);
    return this.limitRpcs.startSweep(input.workspaceId, input.hour);
  }

  /** The scheduler's limiter before an agent job (limits.ts `checkJob`): only a question, on the object's own clock. */
  async check(input: { workspaceId: string; action: 'job'; now: Date }): Promise<LimitAnswer> {
    if (this.deleted) return { allowed: false, reason: DELETED };
    this.bind(input.workspaceId);
    if (input.action !== 'job') return { allowed: false, reason: 'Only jobs are checked here.' };
    // After a restart: what the cut-off run held goes back first. If that takes long, the job is let through to `busy`.
    await this.core.settled('job');
    if (this.deleted) return { allowed: false, reason: DELETED };
    return this.limitRpcs.checkJob(input.workspaceId);
  }

  /**
   * The install's caps (MADISON_CAP_*): the base of each workspace's own, and the kill switch's ceiling (as the admin page
   * reads it). A setting that is not valid fails the call closed: no sweep and no job runs until it is fixed.
   */
  private installCaps(): ReturnType<typeof readCaps> {
    try {
      return readCaps(this.env as unknown as Record<string, string | undefined>);
    } catch (error) {
      logLine(`limits: a MADISON_CAP_* setting is not valid: ${error instanceof Error ? error.message : 'unknown'}`);
      throw error;
    }
  }

  // RPC for the outbound hook only.
  async scopeOf(token: string) {
    return this.core.scopeOf(token);
  }
  async siteRefusal(token: string, hosts: string | readonly string[], from?: string): Promise<string | null> {
    return this.core.siteRefusal(token, hosts, from);
  }
  async scopeAgain(token: string) {
    return this.core.scopeAgain(token);
  }

  async noteCall(token: string) {
    return this.core.noteCall(token);
  }
  async holdBody(token: string, bytes: number): Promise<number | 'no room' | null> {
    return this.core.holdBody(token, bytes);
  }
  async releaseBody(token: string, id: number, kept?: number): Promise<void> {
    return this.core.releaseBody(token, id, kept);
  }
  async useApproval(token: string, toolName: string, input: Record<string, unknown>): Promise<boolean | null> {
    return this.core.useApproval(token, toolName, input);
  }
  async hold(token: string, call: { toolName: string; input: Record<string, unknown>; message: string }) {
    return this.core.hold(token, call);
  }
  async modelAllowed(token: string, reserve: number): Promise<ModelVerdict> {
    return this.core.modelAllowed(token, reserve);
  }
  async modelUsed(tokens: number, reserved?: Reservation, call?: KeyCall): Promise<void> {
    return this.core.modelUsed(tokens, reserved, call);
  }
  async webFetch(token: string) {
    return this.core.webFetch(token);
  }
  async showTool(token: string, call: ShownCall): Promise<ShownVerdict> {
    return this.core.showTool(token, call);
  }
  async askPerson(token: string, questions: Question[]): Promise<ShownVerdict> {
    return this.core.askPerson(token, questions);
  }
  async proposePlan(token: string, plan: string): Promise<ShownVerdict> {
    return this.core.proposePlan(token, plan);
  }
  async runAction(token: string, call: ActionCall): Promise<ActionVerdict> {
    return this.core.runAction(token, call);
  }
  async publishReport(token: string, report: Report): Promise<ReportVerdict> {
    return this.core.publishReport(token, report);
  }
  async holdSearches(token: string, asked: number): Promise<number> {
    return this.core.holdSearches(token, asked);
  }
  async releaseSearches(token: string, held: number, used: number | null): Promise<void> {
    return this.core.releaseSearches(token, held, used);
  }
  async noteStagedChange(token: string, changeId: string, source: ZernioSource | null = null): Promise<boolean> {
    return this.core.noteStagedChange(token, changeId, source);
  }
  async noteRefusedField(token: string): Promise<void> {
    return this.core.noteRefusedField(token);
  }
  /** RPC of the storage gateway (S3Gateway). */
  async takeBrainReads(units: number, sandbox: BrainReader): Promise<number> {
    return this.core.takeBrainReads(units, sandbox);
  }
  async noteModelRefusal(token: string, message: string | null): Promise<void> {
    return this.core.noteModelRefusal(token, message);
  }
  async busyModel(token: string): Promise<string | null> {
    return this.core.busyModel(token);
  }
  async noteJobAnswer(token: string, model: string, answer: ModelAnswer): Promise<void> {
    return this.core.noteJobAnswer(token, model, answer);
  }
  async noteJobTokens(token: string, tokens: number): Promise<void> {
    return this.core.noteJobTokens(token, tokens);
  }
}

/** The Zernio MCP server of the sandboxes (and its API version, for the chats' staged ad changes). */
const zernioMcpUrl = (settings: Env): string => settings.ZERNIO_MCP_URL || 'https://mcp.zernio.com/v2/mcp';

/** The outbound hook: every request that leaves a sandbox comes here (outbound.ts). */
export class OutboundHook extends WorkerEntrypoint<Env, HookProps> {
  override async fetch(request: Request): Promise<Response> {
    const props = this.ctx.props;
    const host = this.env.WORKSPACE.getByName(props.workspaceId);
    const settings = this.env as unknown as Record<string, string | undefined>;
    // The login or key of this request's call to Zernio: a change that it stages is of that Zernio workspace.
    // Not known (the login changed while its token was renewed): the change is of no login of now, and can only be discarded.
    let staging: ZernioSource = { zernioWorkspaceId: null, since: '' };
    return handleOutbound(request, props, {
      // Each key is read for this request, in the workspace's own transaction (the app's login: row-level security).
      secrets: workspaceSecrets(
        (workspaceId, name, savedAt) =>
          withRequestDatabase(this.env.HYPERDRIVE.connectionString, () =>
            withWorkspace(
              workspaceId,
              (db) =>
                // A secret lost or rotated away is logged as such (no value), not taken for a key never typed.
                readWorkspaceKey(db, workspaceId, name, settings, (why) => logLine(`keys ${workspaceId}: ${name}: ${why}`), savedAt),
              settings,
            ),
          ),
        async (workspaceId) => {
          const { secret, source } = await zernioOf(this.env)(workspaceId);
          if (source) staging = source;
          return secret;
        },
      ),
      host: {
        scopeOf: (token) => host.scopeOf(token),
        scopeAgain: (token) => host.scopeAgain(token),
        noteCall: (token) => host.noteCall(token),
        noteRefusedField: (token) => host.noteRefusedField(token),
        holdBody: (token, bytes) => host.holdBody(token, bytes),
        releaseBody: (token, id, kept) => host.releaseBody(token, id, kept),
        useApproval: (token, toolName, input) => host.useApproval(token, toolName, input),
        hold: (token, call) => host.hold(token, call),
        modelAllowed: (token, reserve) => host.modelAllowed(token, reserve),
        modelUsed: (tokens, reserved, call) => host.modelUsed(tokens, reserved, call),
        webFetch: (token) => host.webFetch(token),
        siteRefusal: (token, hosts, from) => host.siteRefusal(token, hosts, from),
        showTool: (token, call) => host.showTool(token, call),
        askPerson: (token, questions) => host.askPerson(token, questions),
        proposePlan: (token, plan) => host.proposePlan(token, plan),
        runAction: (token, call) => host.runAction(token, call),
        publishReport: (token, report) => host.publishReport(token, report),
        holdSearches: (token, asked) => host.holdSearches(token, asked),
        releaseSearches: (token, held, used) => host.releaseSearches(token, held, used),
        noteStagedChange: (token, changeId) => host.noteStagedChange(token, changeId, staging),
        noteModelRefusal: (token, message) => host.noteModelRefusal(token, message),
        busyModel: (token) => host.busyModel(token),
        noteJobAnswer: (token, model, answer) => host.noteJobAnswer(token, model, answer),
        noteJobTokens: (token, tokens) => host.noteJobTokens(token, tokens),
      },
      // The tokens of an answer (and its web searches) are counted when its body ends, after this request's response started.
      waitUntil: (promise) => this.ctx.waitUntil(promise),
      gateway: { accountId: this.env.AI_GATEWAY_ACCOUNT_ID, name: this.env.AI_GATEWAY_NAME, token: this.env.AI_GATEWAY_TOKEN ?? '' },
      zernioMcpUrl: zernioMcpUrl(this.env),
      log: logLine,
      alert: alertLine,
    });
  }
}

export default {
  async fetch(): Promise<Response> {
    return new Response('Not found', { status: 404 });
  },
} satisfies ExportedHandler<Env>;
