import { z } from 'zod';

/**
 * What madison-agentd's `GET /brain` answers: the files of Madison's knowledge base and the links between them. `kind` stays a
 * string on nodes and edges so a kind the service adds later (as `writes` was) draws with a fallback instead of voiding the map.
 */
const brainNodeSchema = z.object({
  /** A repo-relative path ('knowledge/business/icp.md'), or 'job/<kind>' for a job. */
  id: z.string(),
  kind: z.string(),
  title: z.string(),
  description: z.string().default(''),
  group: z.string().default(''),
  /** The chat `@` token; null for CLAUDE.md and jobs. */
  ref: z.string().nullable().default(null),
  bytes: z.number().default(0),
  /** Frontmatter `updated`, YYYY-MM-DD. */
  updated: z.string().nullable().default(null),
  lastCommit: z.object({ sha: z.string(), date: z.string(), subject: z.string() }).nullable().default(null),
  openQuestions: z.array(z.string()).default([]),
  learnings: z.array(z.object({ date: z.string(), who: z.string(), learning: z.string(), kind: z.string().default('') })).default([]),
  /** One of Madison's own files (`defaults/`), and not the company's. */
  own: z.boolean().optional(),
});

const brainEdgeSchema = z.object({
  from: z.string(),
  /** A node id, or a repo path that does not exist when `broken`. */
  to: z.string(),
  kind: z.string(),
  broken: z.boolean().default(false),
});

export const brainSchema = z.object({
  head: z.object({ sha: z.string(), date: z.string() }).nullable().default(null),
  /** CLAUDE.md and its @imports, which every session loads, against their cap. No cap in the cloud: a person there sees no limit. */
  alwaysLoaded: z.object({ bytes: z.number(), cap: z.number().optional() }),
  /** The company part is still the example, or missing: the Brain page offers to build it. False from a service that predates it. */
  starter: z.boolean().default(false),
  nodes: z.array(brainNodeSchema),
  edges: z.array(brainEdgeSchema),
  /** Links that `edges` does not have, to and from any file (the cloud): what a delete of a file breaks. */
  fileLinks: z.array(z.object({ from: z.string(), to: z.string() })).optional(),
  /** Some texts were not read, for their size or the size of them all: their links, questions and dates are not on the map (the cloud). */
  textsUnread: z.boolean().optional(),
  /** The brain has more than one map shows: some descriptions, open questions, links or learnings are left out (the cloud). */
  partial: z.boolean().optional(),
  /** `partial` is also about the texts and the links between them, which the map draws, and not only about assets. Absent: not known. */
  textsLeftOut: z.boolean().optional(),
});

export type Brain = z.infer<typeof brainSchema>;
export type BrainNode = z.infer<typeof brainNodeSchema>;
export type BrainEdge = z.infer<typeof brainEdgeSchema>;
