import { ApiError } from '@madison/core/api/errors';
import { ErrorCodes } from '@madison/core/api/error-codes';
import { openAgentAsset } from '../services/agent-client';
import { assetType, isAssetPath, MAX_ASSET_BYTES } from './asset-files';
import { cloudBrainStore, unreachableAs503 } from './read-brain';
import { BrainPathError } from './store/paths';

export interface BrainAsset {
  name: string;
  contentType: string;
  image: boolean;
  /** Passed on as it arrives: a file can be larger than a response the host would buffer. */
  body: ReadableStream<Uint8Array> | null;
}

/** One file of Madison's assets folder. madison-agentd decides what it serves; the type is ours, by the name, not what came back. */
export async function readBrainAsset({ path }: { path: string }): Promise<BrainAsset> {
  const type = isAssetPath(path) ? assetType(path) : null;
  if (!type)
    throw new ApiError({
      code: ErrorCodes.INVALID_FIELD_VALUE,
      status: 400,
      message: 'path must name an image or a document under assets/',
      param: 'path',
    });
  const name = path.slice(path.lastIndexOf('/') + 1);
  const store = await cloudBrainStore();
  if (!store) {
    const response = await unreachableAs503(() => openAgentAsset({ path }));
    return { name, contentType: type.contentType, image: type.image, body: response.body };
  }
  // The cloud: the file of the workspace's R2 brain, with madison-agentd's size limit.
  // Read only up to the limit: a file can be up to the storage cap of a file, and its bytes are held in memory here.
  let bytes: Uint8Array | 'too-big' | null;
  try {
    bytes = await store.getAtMost(path, MAX_ASSET_BYTES);
  } catch (error) {
    if (!(error instanceof BrainPathError)) throw error;
    throw new ApiError({ code: ErrorCodes.INVALID_FIELD_VALUE, status: 400, message: error.message, param: 'path' });
  }
  if (bytes === 'too-big')
    throw new ApiError({
      code: ErrorCodes.INVALID_FIELD_VALUE,
      status: 400,
      message: `the file is over ${MAX_ASSET_BYTES / 1024 / 1024} MB`,
      param: 'path',
    });
  if (!bytes) throw new ApiError({ code: ErrorCodes.RESOURCE_NOT_FOUND, status: 404, message: 'No such file in the brain', param: 'path' });
  const body = new Response(bytes as Uint8Array<ArrayBuffer>).body;
  return { name, contentType: type.contentType, image: type.image, body };
}
