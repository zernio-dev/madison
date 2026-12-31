// Fixed values of the cloud sandbox. Nothing here is secret: the hosted values of caps come from the workspace limits, and keys and
// tokens only from the outbound hook (outbound.ts).

import { CHAT_FILES_PER_MESSAGE } from '@madison/chat-tools';

/**
 * The hosts the sandbox's programs call. They exist in no public DNS: the container starts with `enableInternet: false`,
 * and the Durable Object intercepts these names (plain HTTP inside the machine) for the outbound hook. Every other host
 * goes to the hook's refusal.
 */
export const AI_HOST = 'ai.madison.internal';
export const ZERNIO_HOST = 'zernio.madison.internal';
/** Madison's own tools of a chat (web_fetch, web-mcp.ts), served by the outbound hook in the Worker. */
export const TOOLS_HOST = 'tools.madison.internal';

/** The model providers the hook passes to AI Gateway, by the path segment the CLIs' base URLs use. */
export const GATEWAY_PROVIDERS = ['anthropic', 'openai', 'google-ai-studio'] as const;
export type GatewayProvider = (typeof GATEWAY_PROVIDERS)[number];

/**
 * Where the sandbox's files live. Only HOME (the CLIs' session files) is saved; the brain is the R2 mount. WORK_DIR is the agent's folder:
 * every CLI runs in it, and it has the brain at the paths of self-hosted (CLAUDE.md, knowledge/, assets/, .claude/skills/).
 */
export const WORK_DIR = '/workspace';
/** As the brain store's BRAIN_MOUNT_PATH (packages/core/madison/brain/store/mount.ts). */
export const BRAIN_DIR = '/mnt/brain';
/** The script of the image that lays Madison's defaults under the brain in WORK_DIR (infra/sandbox/agent-folder.mts, Dockerfile). */
export const FOLDER_SCRIPT = '/opt/madison/cloud/sandbox/agent-folder.mts';
export const HOME_DIR = '/home/agent';
/** The CLIs' caches and installs: not part of a session. */
export const HOME_EXCLUDE = ['.cache/', '.npm/', 'node_modules/', '.local/share/pnpm/'] as const;

/** The instance size (basic: 1/4 vCPU, 1 GiB). */
export const INSTANCE = 'basic' as const;
/** How long the container keeps running after the last request to its Durable Object. */
export const INACTIVITY_MS = 2 * 60 * 1000;
/** A HOME save or restore that takes longer is given up: a stuck sandbox must not keep the workspace busy. */
export const HOME_COPY_MS = 2 * 60 * 1000;
/** The most time for the brain copy of a chat's run, and for its staging after the run (brain-copy.ts; the sandbox stops each step a little earlier). */
export const BRAIN_COPY_MS = 3 * 60 * 1000;

/** The defaults: a turn and a job are stopped after this long. */
export const TURN_MAX_MS = 20 * 60 * 1000;
export const JOB_MAX_MS = 25 * 60 * 1000;
/** After a kill, or after the CLI exits, the run has this long to close its output; then its sandbox is stopped. */
export const KILL_GRACE_MS = 15 * 1000;
/** The start of a sandbox, with its mounts and a chat's HOME (which has a deadline of its own, HOME_COPY_MS). */
export const SET_UP_MS = HOME_COPY_MS + 2 * 60_000;
/** The files that a CLI reads first, the note of the menus, and the start of its process: this long for each. */
export const START_CLI_MS = 60_000;
/** The limiter's check before a run (it reads the caps in Postgres). */
export const CHECK_MS = 2 * 60_000;
/** Around a run's time cap: the set-up, the start of the CLI, the copies after it, the kill grace time and the container's inactivity time. */
export const SANDBOX_SLACK_MS = SET_UP_MS + 3 * START_CLI_MS + 2 * HOME_COPY_MS + 2 * BRAIN_COPY_MS + KILL_GRACE_MS + INACTIVITY_MS;
/** A card waits this long for staff, for free (the sandbox sleeps); then it closes and the call did not run. */
export const CARD_MS = 24 * 60 * 60 * 1000;
/** An Allow counts for one call, made within this time after the run resumes (as APPROVAL_MS of the agent service). */
export const APPROVAL_MS = 15 * 60 * 1000;
/** For the model, when who allowed a call was not read in time. The Allow stays. */
export const ALLOW_NOT_CHECKED = 'Madison could not check who allowed this call. Make the same call once more.';
/** How long launch_chat may take to open the new chat and send its first message. The object may wait 10 s for a sandbox that still stops. */
export const LAUNCH_MS = 20 * 1000;
/** The most chats that one person has open at the same time, in all windows. The app closes each stream after some minutes and opens it again. */
export const MAX_STREAMS = 100;
/** At most this many cards of one chat wait at once. */
export const MAX_OPEN_CARDS = 2;
/** At most this many charts and cards of Madison's own tools in one run of a turn: a model that loops must not fill the chat. */
export const MAX_SHOWN = 20;
/** At most this many bytes of input in one of them. A full chart (500 rows, 6 series) is about 60 KB. */
export const MAX_SHOWN_BYTES = 128 * 1024;
/** A model request body larger than this is refused. The hook reads it whole to check it, in the Worker's memory. */
export const MAX_MODEL_BODY = 10 * 1024 * 1024;
/** The most that a CLI may print in one run (its answers and what its tools read). A run that prints more is stopped. */
export const MAX_RUN_OUTPUT = 64 * 1024 * 1024;
/** A longer line of it is left out: the object holds a line whole in its memory. */
export const MAX_OUTPUT_LINE = 8 * 1024 * 1024;
/** The most that all chats of a workspace may store in one UTC day (messages, answers, charts, reports), in characters, and the bytes of their images. */
export const MAX_STORED_PER_DAY = 100 * 1024 * 1024;
/**
 * About how many characters of stored events one socket of a chat gets: the object holds them until the app Worker has them. With more, the
 * socket ends and a new one goes on. In UTF-8 it is less than what the app keeps for a browser (UNREAD_MAX in
 * packages/core/madison/chat/agent-backend.ts).
 */
export const REPLAY_PART = 300_000;
/** The most MB of a chat's CLI session files (HOME) that are kept between its runs, without HOME_EXCLUDE. */
export const MAX_HOME_MB = 300;
/** The most MB of the saved HOMEs of all chats of a workspace. Over it a new copy is not saved; none is removed. */
export const MAX_HOMES_MB = 1024;
/** A saved copy that could not be removed from the storage is tried again after this long. */
export const HOME_DELETE_RETRY_MS = 60 * 60 * 1000;
/** The images of one message, with the stills of its videos: as many, and as many bytes, as the browser may send (packages/core/madison/chat/contract.ts). */
export const MAX_IMAGES = CHAT_FILES_PER_MESSAGE;
export const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
/** All images of one chat: each model call of the chat has them again, as base64, and must stay under MAX_MODEL_BODY. */
export const MAX_CHAT_IMAGE_BYTES = 5 * 1024 * 1024;
/** A chat message from the browser longer than this is refused. */
export const MAX_MESSAGE = 100_000;

/** A workspace id as the Durable Object takes it: it names the R2 prefix, so no `/`, `.` or upper case. */
export const WORKSPACE_ID = /^[a-z0-9][a-z0-9-]{0,62}$/;
/** Chat and job ids from the app: plain, printable, short. */
export const PLAIN_ID = /^[A-Za-z0-9_-]{1,100}$/;

/**
 * The R2 prefix of the saved HOMEs of a workspace's chats, one per chat, next to its brain (`ws/<id>/brain/`). Not
 * `ws/<id>/sessions/`: the HOME that all chats shared before is there. Nothing reads or writes it, and only the switch of old-homes.ts deletes it.
 */
export const homesPrefix = (workspaceId: string): string => `ws/${workspaceId}/chat-homes/`;
