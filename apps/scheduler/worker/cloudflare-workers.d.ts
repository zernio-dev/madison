// The part of the platform's runtime module that the scheduler's Worker uses (worker/index.ts): the Workflow base class.
// The scheduler is checked with Node's types only, so the class is declared here, in the platform's shape, rather than
// with the platform's whole type package.
declare module 'cloudflare:workers' {
  /** What a Workflow instance starts with. */
  export type WorkflowEvent<Params> = Readonly<{ payload: Readonly<Params>; timestamp: Date; instanceId: string }>;

  /** The steps of a Workflow: each `do` is stored and not run again on a restart. */
  export interface WorkflowStep {
    do<T>(name: string, callback: () => Promise<T>): Promise<T>;
    do<T>(
      name: string,
      config: { retries?: { limit: number; delay: number | string; backoff?: string }; timeout?: number | string },
      callback: () => Promise<T>,
    ): Promise<T>;
    sleep(name: string, duration: number | string): Promise<void>;
    sleepUntil(name: string, timestamp: Date | number): Promise<void>;
  }

  /** The base class of a Workflow: its bindings are the Worker's. */
  export abstract class WorkflowEntrypoint<Bindings = unknown, Params = unknown> {
    protected ctx: unknown;
    protected env: Bindings;
    constructor(ctx: unknown, bindings: Bindings);
    abstract run(event: WorkflowEvent<Params>, step: WorkflowStep): Promise<unknown>;
  }
}
