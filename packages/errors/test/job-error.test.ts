import { describe, expect, it } from 'vitest';
import { jobFailureWords } from '../src/index.ts';
import { fakeProviderError, fakeSecretsIn, leaksIn } from '../src/leaks.ts';

describe('jobFailureWords', () => {
  it.each([
    [
      'invalid_result: agent output does not fit the daily-review input: notes[0]: campaign 20000000001 is not in the input',
      "Madison's answer named something that was not in the run's data (a campaign or a finding she was not given), so nothing was stored.",
    ],
    ['The result does not fit: result.report Required', "Madison's answer did not have the shape the app expects, so nothing was stored."],
    ['internal: job timed out', 'Madison ran out of time before she finished.'],
    ['madison-agentd refused the job (HTTP 503)', 'The agent did not take the job, so it never ran. Later checks run as planned.'],
    ['The request did not reach madison-agentd: fetch failed', 'The app could not reach the agent, so the job never ran.'],
    ['The job took longer than 15 minutes and was stopped.', 'Madison ran out of time before she finished.'],
    ['The run of this job was cut off (the workspace restarted).', 'Madison restarted while she worked on it.'],
    ['internal: could not fetch the input: aborted due to timeout', "The agent could not read the run's data from the app."],
    ["The job's Workflow did not start: timed out", 'Madison could not start the job. Later checks run as planned.'],
    ['internal: madison-agentd restarted while this job was running', 'Madison restarted while she worked on it.'],
  ])('says %s in words', (error, words) => {
    expect(jobFailureWords(error)).toBe(words);
  });

  it('never repeats an error that it does not know', () => {
    const words = jobFailureWords(`internal: ${fakeProviderError()}`);
    expect(words).toBe('The job did not finish, and Madison does not know why. Later checks run as planned.');
    expect([...leaksIn(words), ...fakeSecretsIn(words)]).toEqual([]);
  });
});
