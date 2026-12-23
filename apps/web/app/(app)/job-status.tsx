import { withLocalMoments } from '@madison/core/limits/retry-time';
import type { JobSummary } from '@madison/core/madison';
import type { Tone } from './tone';

export const JOB_STATUS: Record<JobSummary['status'], { label: string; tone: Tone }> = {
  requested: { label: 'Running', tone: 'info' },
  'not-accepted': { label: 'Not accepted', tone: 'warning' },
  succeeded: { label: 'Done', tone: 'success' },
  failed: { label: 'Failed', tone: 'danger' },
  'invalid-result': { label: 'Invalid result', tone: 'danger' },
};
export const DID_NOT_DELIVER: ReadonlyArray<JobSummary['status']> = ['not-accepted', 'failed', 'invalid-result'];

/** Why a job did not deliver, in words with an error id: whoever runs Madison finds the exact error in the log by that id. */
export function JobError({ error }: { error: string | null }) {
  if (!error)
    return <span className="block">No reason was recorded for this run; runs before the app kept failure reasons have none.</span>;
  return <span className="block font-medium">{withLocalMoments(error)}</span>;
}
