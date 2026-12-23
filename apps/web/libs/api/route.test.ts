import { afterEach, expect, it, vi } from 'vitest';

import { ApiError } from '@madison/core/api/errors';
import { ErrorCodes } from '@madison/core/api/error-codes';
import { logger } from '@madison/core/logger';

vi.mock('@/libs/auth', () => ({ requireStaffApi: vi.fn() }));
vi.mock('@/libs/auth/cloud-staff', () => ({ isCloudMode: () => false }));

import { withApiErrors } from './route';

const answerTo = async (error: Error) => {
  const response = await withApiErrors('test', async () => {
    throw error;
  })();
  return { status: response.status, body: (await response.json()) as { error: string; param?: string } };
};
const failure = (status: number, message: string) => new ApiError({ code: ErrorCodes.INTERNAL_ERROR, status, message, param: 'x' });

afterEach(() => vi.restoreAllMocks());

it('gives a failure on our side an error id that is in the log, once', async () => {
  const log = vi.spyOn(logger, 'error').mockImplementation(() => {});
  const { status, body } = await answerTo(failure(502, 'Zernio did not answer.'));
  const id = /^Zernio did not answer\. \(Error ID: ([A-Z0-9]{8})\)$/.exec(body.error)?.[1];
  expect(id).toBeTruthy();
  expect([status, body.param]).toEqual([502, 'x']);
  expect(log.mock.calls.map(([line]) => line)).toEqual([expect.stringContaining(`error ${id} test: `)]);
  expect((await answerTo(failure(502, body.error))).body.error).toBe(body.error);
});

it('leaves the words of a 503 and of a refusal as they are', async () => {
  vi.spyOn(logger, 'error').mockImplementation(() => {});
  for (const status of [503, 409, 400])
    expect(await answerTo(failure(status, 'Add the key in Settings.'))).toMatchObject({
      status,
      body: { error: 'Add the key in Settings.' },
    });
});
