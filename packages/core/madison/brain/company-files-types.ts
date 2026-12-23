// Client-safe: no node imports. What the Files view of the Brain page and its two routes pass between them.

/** The biggest file that is shown, in bytes. A bigger one is named, not sent. */
export const MAX_FILE_BYTES = 1024 * 1024;
/** The most entries (folders and files) of one tree. Past this the tree is cut and says so. */
export const MAX_TREE_ENTRIES = 5000;

export type TreeNode = { name: string; path: string } & ({ type: 'file'; size: number } | { type: 'folder'; children: TreeNode[] });

export interface CompanyTree {
  children: TreeNode[];
  /** The tree has more entries than the limit: some are not listed. */
  truncated: boolean;
  /** Where the folder is on this computer, as Brain > Files shows it. */
  hostPath: string;
  /** The host path is a relative one (`./company`): the page says it is in the Madison folder. */
  hostPathRelative: boolean;
}

export type CompanyFile =
  | { kind: 'text'; path: string; size: number; markdown: boolean; content: string }
  | { kind: 'binary'; path: string; size: number }
  | { kind: 'too_big'; path: string; size: number };
