/**
 * The job RPC of the Workspace Durable Object (infra/worker/src/index.ts, `WorkspaceObject`), which the jobs' Workflow
 * (apps/scheduler/src/cloud) calls to run one agent job in the workspace's sandbox. Both sides use this one type, so a
 * change of the call's form on either side fails the type check (as `WorkspaceLimitRpc` in limits/workspace-rpc.ts). A
 * property, not a method: TypeScript checks a method's input both ways, so an object that asked for more would still pass.
 *
 * A job never waits for a person: a tool that needs an Allow is refused inside it. The sandbox runs the CLI with the
 * job's result schema as madison-agentd does (Claude Code's and Codex's structured output; Gemini is asked for JSON), and
 * gives back the JSON object of the answer. The Workflow checks it against the full schema and stores it.
 */
export interface WorkspaceJobRpc {
  /**
   * `again`: the second and last try of the job, with the model that its first run named (`JobRunAnswer`). It has an answer of its own, so it
   * runs once too. With another model chosen meanwhile it is `not-started`.
   */
  runJob: (workspaceId: string, jobId: string, prompt: string, resultSchema: JobResultSchema, again?: JobModel) => Promise<JobRunAnswer>;
}

/** The model of a run; `model` null: nobody chose one, and the provider's default ran. */
export type JobModel = { provider: 'claude' | 'codex' | 'gemini'; model: string | null };

/** A plain JSON schema of an object (the kind's result schema, as `forModel` gives it to the model). */
export type JobResultSchema = Record<string, unknown>;

/**
 * - `done`: the answer's JSON object (not yet checked against the schema).
 * - `failed`: the agent ran (or may have: a run that a restart cut off), and its run failed, timed out or gave no JSON.
 *   Kept: the same job id gets this answer again and never runs a second time.
 *   Also when the workspace has no key for its model: the agent did not run, but asking again soon does not help. That one is not kept.
 * - `not-started`: the agent never ran: the call was not valid (job id, schema), the limiter refused it, or the sandbox
 *   failed before the CLI started. Nothing is kept: the same job id may run when asked again.
 * - `busy`: another run of the workspace (a chat, or this job) holds its sandbox: ask again later.
 *
 * `busyModel`, with `failed`: the provider was too busy with this model and answered nothing that can be used, so nothing was done or paid. The
 * same job may run once more later.
 * `begunModel`, with `failed`, in its place: the provider was too busy or down after the job had begun. It used few tokens, by the provider's
 * own count. Only a job that does nothing before its answer may run once more then.
 * `cutModel`, with `failed`: a restart of the platform cut the run off, and not the object itself because something hung. The model of the
 * cut run. Only a job that does nothing before its answer may run once more then. Never of a second try.
 *
 * `plain`: `error` is Madison's own sentence for the person (a limit, or the time of the job): it is shown as it is.
 */
export type JobRunAnswer =
  | { status: 'done'; result: unknown }
  | {
      status: 'failed' | 'not-started' | 'busy';
      error: string;
      plain?: true;
      busyModel?: JobModel;
      begunModel?: JobModel;
      cutModel?: JobModel;
    };
