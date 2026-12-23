// Workers-safe: no node imports. How a cloud workspace's sandbox mounts its brain: one
// S3Mount (the Sandbox SDK 1.x) of the prefix `ws/<id>/brain` of the brain bucket, read-only, through the Worker's S3Gateway.
// s3fs in the container sends each storage request to the gateway, in the Worker; the gateway checks that the request stays in
// that bucket, prefix and access mode, then signs it with these credentials. They stay in the Worker: the container never holds
// an R2 credential (the SDK's "Mount an R2 bucket" and "S3Mount API" pages). Read-only: what a chat learns reaches the brain
// only through a publish (r2.ts), which writes the files and a history entry outside the mount.

import { checkWorkspaceId } from './paths';

/** Where the brain shows in the sandbox. A chat works in its own copy of it, never in the mount. */
export const BRAIN_MOUNT_PATH = '/mnt/brain';

/** The options of `S3Mount.mount()` that this file sets: the same names and shape as the SDK's, so the Durable Object passes them as they are. */
export type BrainMountOptions = {
  mountPath: string;
  source: {
    type: 's3';
    endpoint: string;
    region: 'auto';
    bucket: string;
    credentials: { type: 'static'; accessKeyId: string; secretAccessKey: string };
  };
  keyPrefix: string;
  access: 'read-only';
};

/**
 * The mount of one workspace's brain. `workspaceId` comes from the Durable Object's own name (one per workspace), never from a
 * request. The credentials are the Worker's secrets (an R2 API token for the brain bucket only); they stay in the Worker.
 */
export function brainMount({
  workspaceId,
  endpoint,
  bucket,
  accessKeyId,
  secretAccessKey,
}: {
  workspaceId: string;
  /** The S3 endpoint of the account's R2, from the Worker's settings. */
  endpoint: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
}): BrainMountOptions {
  if (!URL.canParse(endpoint) || new URL(endpoint).protocol !== 'https:') throw new Error('the R2 endpoint must be an https address');
  if (!/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(bucket)) throw new Error('the brain bucket name is not an R2 bucket name');
  if (!accessKeyId || !secretAccessKey) throw new Error('the brain mount needs the R2 access key of the Worker');
  return {
    mountPath: BRAIN_MOUNT_PATH,
    source: {
      type: 's3',
      endpoint,
      region: 'auto',
      bucket,
      credentials: { type: 'static', accessKeyId, secretAccessKey },
    },
    // S3Mount adds the `/`: the mount sees `ws/<id>/brain/` and nothing next to it (brain-history/, brain-undo/, sessions/).
    keyPrefix: `ws/${checkWorkspaceId(workspaceId)}/brain`,
    access: 'read-only',
  };
}
