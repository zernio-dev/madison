import { exportBrain, importBrain, previewBrainImport, undoBrainImport } from '../brain-transfer';
import { listCompanyTree, readCompanyFile } from '../company-files';
import { MAX_BRAIN_ZIP_BYTES } from '../brain-transfer-types';
import type { BrainStore } from './types';

/**
 * The brain of a self-hosted Madison: the company folder, a git repository. The same calls as before the store existed: the
 * Files view reads the folder (read-only), and madison-agentd exports, imports and publishes, with a git commit for each change.
 */
export const folderBrainStore: BrainStore = {
  kind: 'folder',
  maxZipBytes: MAX_BRAIN_ZIP_BYTES,
  tree: listCompanyTree,
  file: readCompanyFile,
  exportZip: exportBrain,
  previewImport: (zip) => previewBrainImport(zip as Uint8Array<ArrayBuffer>),
  importZip: ({ zip, mode, token }) => importBrain({ zip: zip as Uint8Array<ArrayBuffer>, mode, token }),
  undoImport: (commit) => undoBrainImport(commit),
};
