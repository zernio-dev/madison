/**
 * Postgres/Drizzle front door. SERVER-ONLY: importing this from a client component
 * pulls the pg driver into the browser bundle and breaks `next build`.
 */
export { getDb, liveDatabase, type Database } from './client';
export * from './schema/madison-agent-approvals';
export * from './schema/madison-agent-jobs';
export * from './schema/madison-app-keys';
export * from './schema/madison-auth';
export * from './schema/madison-campaign-notes';
export * from './schema/madison-campaign-scorecards';
export * from './schema/madison-chat-events';
export * from './schema/madison-chat-reports';
export * from './schema/madison-chat-routines';
export * from './schema/madison-chat-sessions';
export * from './schema/madison-events';
export * from './schema/madison-feed-items';
export * from './schema/madison-finding-reviews';
export * from './schema/madison-findings';
export * from './schema/madison-keyword-audit-items';
export * from './schema/madison-keyword-audits';
export * from './schema/madison-limits';
export * from './schema/madison-mcp-servers';
export * from './schema/madison-own-rules';
export * from './schema/madison-proposal-inputs';
export * from './schema/madison-proposals';
export * from './schema/madison-rule-follows';
export * from './schema/madison-rule-suggestion-denials';
export * from './schema/madison-rules-setup';
export * from './schema/madison-secrets';
export * from './schema/madison-search-intents';
export * from './schema/madison-state';
export * from './schema/madison-signups';
export * from './schema/madison-adopted-users';
export * from './schema/madison-sweeps';
export * from './schema/madison-tenancy';
