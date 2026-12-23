import { leaveWhenSignedOut } from '@/libs/auth/signed-out';
import { failedRequest } from '@/libs/failed-request';
import { timedFetch } from '@/libs/timed-fetch';

/** The message of an answer that is not ok, with a capital: the route's own can start with a file name or a field. */
export async function failureOf(response: Response, writes: boolean): Promise<Error> {
  const { message } = await failedRequest(response, { writes });
  return new Error(message.charAt(0).toUpperCase() + message.slice(1));
}

/** For a big file on a slow connection. */
const DOWNLOAD_LIMIT_MS = 60 * 60 * 1000;

/**
 * Reads the file that a route makes, and has the browser save it under the name that the route gives, else under `name`. The page
 * reads all of it first, so that it knows that the whole file came: a person can delete the workspace right after its export.
 */
export async function downloadFile(url: string, name: string): Promise<void> {
  const response = await timedFetch(url, { cache: 'no-store', limitMs: DOWNLOAD_LIMIT_MS });
  leaveWhenSignedOut(response);
  if (!response.ok) throw await failureOf(response, false);
  const given = /filename="([^"]+)"/.exec(response.headers.get('content-disposition') ?? '')?.[1];
  const file = URL.createObjectURL(await response.blob());
  const link = document.createElement('a');
  link.href = file;
  link.download = given ?? name;
  document.body.append(link);
  link.click();
  link.remove();
  // After the click has handed the file to the browser.
  setTimeout(() => URL.revokeObjectURL(file), 60_000);
}
