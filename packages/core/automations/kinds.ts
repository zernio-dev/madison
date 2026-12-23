/** Copied from Zernio's app: what an automation's trigger can be about. */
export const SUBJECT_KINDS = [
  'conversation',
  'contact',
  'post',
  'account',
  'order',
  'call',
  'ad_object',
  'comment',
  'review',
  'lead',
  'mention',
  'email',
] as const;
export type SubjectKind = (typeof SUBJECT_KINDS)[number];
