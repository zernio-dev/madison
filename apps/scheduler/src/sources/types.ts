import type { MadisonConfig } from '@madison/core/madison/config';
import type { RuleIds } from '@madison/core/madison/repositories/own-rules.repository';
import type { AccountClock, SourceData, SourceKey, SweepKind } from '@madison/core/madison/types';
import type { MetaObjects } from '@madison/core/madison/meta-activity';
import type { ZernioClient } from '../zernio-client';

export interface SourceLogger {
  info(message: string, context?: Record<string, unknown>): void;
  warn(message: string, context?: Record<string, unknown>): void;
}

export interface SourceContext {
  kind: SweepKind;
  logger: SourceLogger;
  /** Injected so the paced per-campaign loop is testable without waiting. */
  sleep: (ms: number) => Promise<void>;
  /** Set once the sweep has no time left. Absent: the sweep takes the time that it needs. */
  stop?: AbortSignal;
  /** With `stop`: when the reads that go campaign by campaign must end, so that the sources after them still have time. */
  slowReadsEnd?: Date;
  client: ZernioClient;
  config: MadisonConfig;
  now: Date;
  clock: AccountClock;
  changeEventCursor: string | null;
  /** The ids of Madison's own rules and status automation on the account, for a source that reads one of the two. Every other rule is a person's. */
  readOwnRuleIds: (of: 'rules' | 'automations') => Promise<RuleIds>;
  /** Madison's own rules that are turned off in Zernio, by check (`checkOf`): the rule checks add them. */
  turnedOff?: Set<string>;
  /** The ids of the people's rules that a person switched off on the Rules page: Madison reads no alert of them. */
  unfollowedRuleIds: ReadonlySet<string>;
  /** Where the ads sync places what a Meta change names; absent, only the live ad sets do. It throws when the sync cannot be read. */
  findMetaObjects?: (ids: { adIds: string[]; adSetIds: string[] }) => Promise<MetaObjects>;
}

/** Thrown by a source that reads something Madison's sync makes, when it is not in Zernio or is off. */
export class NotSetUpError extends Error {}

export type SourceResult<T> =
  | { status: 'ok'; data: T; rows: number }
  | {
      status: 'failed';
      error: string;
      rateLimited: boolean;
      /** What the source reads is not set up in Zernio: a later sweep fails too, until a person sets it up. */ notSetUp?: true;
    }
  | { status: 'skipped'; error: string };

export type SourceResults = { [K in SourceKey]?: SourceResult<SourceData[K]> };

export interface Source<K extends SourceKey = SourceKey> {
  key: K;
  fetch(context: SourceContext, soFar: Partial<SourceData>): Promise<SourceData[K]>;
}
