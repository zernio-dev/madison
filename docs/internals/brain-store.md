# The brain store

The brain is the company's Markdown files: `CLAUDE.md`, `knowledge/`, `assets/` and `skills/`. The Brain page reads them, Export and
Import move them as a zip, and what a chat learns is published into them. The brain store is the one interface for all of that, in
`packages/core/madison/brain/store/`.

There are two stores. A Madison uses one of them.

|                      | Self-hosted                                                 | Cloud (`MADISON_MODE=cloud`)                                                                     |
| -------------------- | ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| Store                | `folderBrainStore` (`folder.ts`)                            | `R2BrainStore` (`r2.ts`)                                                                         |
| Where the files are  | The company folder, a git repository                        | R2 objects under `ws/<workspace id>/brain/`                                                      |
| Files view           | Reads the folder, read-only                                 | Lists and reads the workspace's objects                                                          |
| Export, Import, Undo | madison-agentd, one git commit per import                   | The R2 store, one history entry per import                                                       |
| What a chat learns   | madison-agentd's git staging (`apps/server/src/staging.ts`) | `stagedFiles` and `changeOf` (`staging.ts`), then `publish`                                      |
| History              | git log                                                     | `ws/<id>/brain-history/`                                                                         |
| Storage caps         | None                                                        | 500 MB and 5,000 files per workspace, 25 MB per file (the workspace limits can change the bytes) |

A self-hosted Madison works as before: the folder store calls the same functions that the routes called before the store existed.

## Which store a request gets

`brainStore()` (`store/index.ts`) gives the folder store, unless the cloud's entry point registered a resolver with
`setCloudBrainStore()`. The web Worker's entry registers it (`apps/web/worker/cloud-stores.ts`): it takes the workspace that
the shared route wrapper opened from the session (`withApiErrors` checks that the person is a member), and gives
`new R2BrainStore({ bucket: env.BRAIN, workspaceId, caps })`. No part of the request names the workspace.

The routes `/api/brain/files`, `/api/brain/file`, `/api/brain/export` and `/api/brain/import` use `brainStore()`. In the cloud,
`/api/brain` (the Brain page's map, `store/map.ts`) and `/api/brain/asset` read the same store; self-hosted, they read
madison-agentd's folder. The map reads at most 6 MB of the brain's Markdown per request (CLAUDE.md first); past that, a file
counts by its size only, and the page says that some texts and links are left out. What one map says has a limit too (`SAID_BUDGET`, `MOST_LOOKS` and `MOST_BROKEN` in
`store/map.ts`); a brain past it still opens. The texts, their links and their learnings go first, then the images and other files of `assets/`: only when
`textsLeftOut` is true does the page say that some texts, links or learnings are left out. The page draws the Markdown files only, with
the links between them (`textMapOf` in `brain-graph.ts`); the panel of a file and the tab Assets show the other files of `assets/`. In the cloud,
Export needs a logged-in member, and Import also needs a request from a page of the app (the same Origin check as the set-up).

### Madison's own files on the Brain page

The agent of a cloud chat has Madison's own files (`defaults/`) under the workspace's brain. The Brain page shows them too: it asks for
`/api/brain?own=1`, and the map marks them `own`. The files are `packages/core/madison/brain/own-files.json`: `defaults/` fitted to the
tools of a cloud chat (`fitDefaults`), as the sandbox gets them. `apps/server/test/cloud-skills.test.ts` makes the file, and fails when
it is old. The workspace's file takes the place of one with the same path (`visibleDefaults`, the rule of the sandbox).

They are part of the web app and are never written to R2: they are not in the Files view, an export or the storage, and count for no
limit. Every other reader of the map (the set-up, the `@` menu) gets the workspace's files only. Nobody edits or deletes them on the
page, which shows their text (`/api/brain/text`): a person asks Madison in the chat, and the changed copy becomes the company's file at the same path, as in a self-hosted Madison.

## The R2 layout

All keys of a workspace start with `ws/<workspace id>/`:

- `brain/<path>`: the brain's files.
- `brain-history/<n>-<id>.json`: one entry per publish (who, when, what changed), newest first.
- `brain-undo/<id>/`: the files as they were before the last publish. Only the last change can be undone, and only an import or an
  owner's delete. The next change removes the copies of a finished one (it has a `manifest.json`). The copies of a change that failed
  and could not put every file back stay (`keep`, or no manifest): they can be the only ones.
- `brain-import/<id>`: an import in parts that is not finished. The Brain page says so to every member until the rest is in, or a
  member chooses to keep the brain as it is.
- `brain-upload/<id>`: the zip of an import that runs now. It is removed when its request ends, also after an error. One that a stopped
  Worker left is removed when it is older than 15 minutes, by the next import, change or look at the storage. It counts for no storage
  cap, so an owner with a full brain can still use Replace; a workspace has at most four full ones (104 MB) at the same time.
- `brain-lock`: one change at a time. A lock that its holder left (a stopped Worker) is taken over after 10 minutes. A change stops
  after 8 minutes, so it has time to put back what it wrote.
- `chat-staged/<chat id>/`: the brain files that one chat changed and nobody has published or rejected yet (`manifest.json`, with
  each path, what was done to it and the version it started from, and `files/<path>`). Outside `brain/`, so the sandbox mount
  never sees it (`chat-staged.ts`).
- `chat-images/<chat id>/<message id>.<n>.<ext>`: the images that people attached to the messages of a chat. No sandbox mount shows
  them. They are removed when the chat is deleted for good.

The workspace id must be letters, digits, `_` and `-` (at most 64). A brain path must be relative, with no `.`, `..`, empty or
hidden part, no backslash, no control character, and in Unicode form NFC. Both are checked before any key is made.

## Publish

`publish(change)` writes the files and removes the ones the change names, then writes one history entry. Each file is written
only over the version the change started from (`change.base`, the R2 etag): a file that someone changed in the meantime is a
conflict (409), and nothing is written. When a write fails half way, the store puts back what it wrote. The storage caps are
checked before anything is written (413).

## Storage and the owner's delete

The tab "Largest files" of the Brain page (the cloud only) lists them. No page shows the storage caps or what the brain takes of
them. The owner of the workspace can delete files there. The page sends the version of each file that the person saw: if one changed since then, nothing
is deleted. `CLAUDE.md` cannot be deleted there. A delete is in the history, with its undo, before the first file goes, so a Worker
that is stopped halfway leaves an undo that puts the removed files back. The undo works until the brain changes again.

## Limits of the cloud

- One change (a publish, an import, an undo) writes or removes at most 1,000 files: each file takes a few R2 calls, and a Worker
  has a limit of calls per request.
- One request of an import takes a zip of at most 26 MB, with at most 50 MB of files and 5,000 files. It may add or change at most 1,000 of
  them. A Replace that would also remove more than that is refused at the
  import. Only an owner of the workspace can use Replace, as for a delete of files; a teammate who may chat can use Merge.
- A zip above that, or one that changes more than 1,000 files, goes in parts (`import-parts.ts`), so a big export comes back in too. The page reads the zip on
  the person's computer (at most 4 GB and 5,000 files), and `?mode=check` checks the whole list before the first part: paths,
  sizes, and room. The person sees which files are replaced. Then each part goes as a small zip with `?mode=part`, and gets every
  check of an import again. A part is taken only over the versions that the person saw. An import in parts is always a Merge and has
  no Undo. After a stop, the same zip chosen again goes on: the files that are in already are the same.
- Each file that the store writes keeps its SHA-256 in the object's metadata, so an import compares the zip's files with the
  brain without reading them back. A change of 1,000 files makes about 3,000 to 4,000 R2 calls (a copy for the undo, the write,
  a check), plus a few calls for the list, the lock and the history. The Worker's limit of calls per request must be above that
  (10,000 is the default of a paid plan).
- A Worker has 128 MB for all its requests, so an import holds neither its zip nor a large file in memory. The upload goes to
  `brain-upload/` as it comes in (`withUpload`). The store then reads the zip's directory (at most 4 MB) and one file after the other
  (`zip-read.ts`): a file up to 1 MB whole, a bigger one in pieces of 64 KB, from the bucket through the unpack and its checks to its
  place in the bucket. The undo copies go from the bucket to the bucket too. Each file is unpacked twice: for the look, and when it is written.
- The export has no limit of its own below what a zip can hold (4 GB, 65,534 files): everything that may be stored can be
  exported. The zip streams. A file up to 4 MB is read whole, a few files (at most 8 MB) before their turn; a bigger file is read
  twice as a stream, first for its CRC-32, then for its bytes, of the same version. A file that is removed during the export ends
  the download with an error, never a zip without it. The page first asks `?check=1` (204, or the reason of a refusal), then the
  browser saves the zip as it comes in. `limits.cpu_ms` of the web app's Worker (120 s) is made for a brain at the default cap of
  500 MB: raise it too when a workspace gets a much larger one, or its export can stop halfway.
- A self-hosted Madison takes a zip of up to 50 MB, 200 MB unpacked.
- A path is at most 800 bytes in UTF-8, so that its longest R2 key (the undo copy) stays under R2's 1,024 bytes. A new file is at most 32 levels deep, its folders and its name; one that is deeper already can still be read, changed, deleted and exported, but an import refuses a zip that has it.
- A publish is all or nothing for errors that the store sees: it puts back what it wrote. A Worker that is stopped while it writes
  (a deploy, a crash) can leave a change half written, with no history entry. The lock is then taken over after 10 minutes.
- A Merge that brings a product file also removes Madison's example product, only while its text is one that Madison shipped, and only
  when the preview said so (`example`, with a token of its own; `apps/server/src/example-product.ts`). It stays when the index of the
  products in the zip names it or is not UTF-8 text. An import in parts never does.
- In the cloud, each person of the workspace who may chat can import with Merge. Replace, which removes the files that the zip does not have, is for an
  owner. Self-hosted, only the owner can import.

## The sandbox mount

The workspace's sandbox mounts its brain with `S3Mount` of the Sandbox SDK 1.x. `brainMount()` (`mount.ts`) gives the
options:

- `keyPrefix`: `ws/<id>/brain`. The mount sees the brain and nothing next to it (history, undo copies, sessions).
- `access`: `read-only`. A chat works in its own copy of the brain; what it learns reaches R2 only through a publish.
- The Worker's `S3Gateway` checks each request against the prefix and the access mode, and signs it. The container never holds an
  R2 credential. The R2 API token (Object Read & Write, the brain bucket only) is a Worker secret.

The `wrangler.jsonc` of each Worker names the bucket, for example `acme-brain`.

## What the cloud's other parts do

- The Workspace Durable Object mounts the brain at `/mnt/brain` when it starts the sandbox. Before each run of a chat, it lists the
  brain's versions (the run's base) and copies the mount to the agent's folder, `/workspace`, at the paths of self-hosted (`skills/` is
  `.claude/skills/` there), with the chat's own staged files on top and Madison's defaults under them, then lists each file of the four
  paths with its SHA-256 (`infra/worker/src/brain-copy.ts`). A default that the run does not change is never staged; one that it changes
  becomes the company's own file. A job gets the same folder, with the assets as the read-only mount, and nothing of it is staged.
  After the run, the copy is listed again; only a changed file is read back. A path is looked at only if the run changed it or
  the chat staged it before, so a file the copy lacked from the start is never taken for a removal. What changed in
  `CLAUDE.md`, `knowledge/`, `assets/` and `skills/` (never `madison.yaml` or an env file), and differs from the brain as it is
  now, is staged in `chat-staged/<chat id>/`, and the chat gets `session.staged`, as from madison-agentd. A path staged
  earlier keeps the version it first started from, unless the brain now holds exactly what the run started from (the
  chat's own edit was published meanwhile): then it starts from the brain's version now. A staged file that the run did
  not change is kept as it is in R2, with no read back from the sandbox. Limits: 1000 files and 24 MB staged per chat (one Workers RPC to the app),
  25 MB per file hashed and 10 MB per file read, and 3 minutes each for the copy and the staging (the sandbox's `timeout`
  ends each command a little sooner). The card's diffs stay under the object's SQLite row size.
- Approve (the chat's card, or the set-up's Brain step, for any staff member as self-hosted; in the cloud from a page of this
  app) makes the app read the staged set and its version from the object and call `publish(chatStagedChange(...))` as that
  person: a file changed since the chat started from it is a 409, and the files stay staged. That 409 carries each changed file
  as it is now against the chat's edit (`compareStaged`, `details.conflict`); the card and the Brain step show it, and "Publish
  my version" sends back the versions the person saw (`seen`). The publish then goes over exactly those: a file changed again,
  or a staged set changed since, is a new 409 with a new look. `session.staged` and the Brain step's run carry the version of the set, and
  an Approve names it: for another set than the staged one it is a 409, and the chat's card gets the set as it is now. A set that
  removes files is published by an owner of the workspace only (403), and a removal of `CLAUDE.md` is never staged. An edit that the brain already has asks nothing. Then the object drops that version
  of the set and tells the chat (`session.committed`, with no git sha: the card says "Published to the brain"). If a turn
  staged again meanwhile, its set stays, less the files the brain now has as staged. Reject drops the set the person saw
  (`session.discarded`). The app reads the set only while no turn of the chat runs. If a turn starts before the decision
  reaches the object, an Approve only tells the chat, and what the brain now has leaves the set once the turn ends; a
  Reject is refused until the turn ends. A turn writes its set only over the manifest it started from, so it never
  replaces a set that a decision changed meanwhile. A staged file that R2 does not have with the SHA-256 its manifest names
  (a write that failed partway) is not laid on the next copy, and an Approve of that set is refused (409): the person
  rejects it, or asks Madison to make that change again. The chat's next turn leaves the file out of the set unless its
  run writes the file again (the run does not see the lost edit in its copy). A purge of the chat drops its set.
- Staged files are outside the storage caps until a publish; the per-chat limit above bounds them.
- The web app's Worker has the R2 binding `BRAIN` and registers the resolver at its start.
- The export and the delete of a whole workspace (`workspace-exit/`) take `workspaceBrainStoreOn(env.BRAIN)` from `r2.ts`,
  registered with `registerWorkspaceStores`. Its delete removes every object under `ws/<id>/`: the brain, its history and the saved
  sessions of the chats. Its export has the brain's files under `brain/`, streamed as the Brain page's export; self-hosted has
  `brain.zip` instead.
- The storage caps: the cloud entry passes `caps` to `R2BrainStore` (`workspaceStorageCaps`, `apps/web/worker/cloud-stores.ts`),
  built from the workspace limits (`packages/core/limits/policy.ts`): `maxBytes` is `storageMb` and `maxFileBytes` is `fileMb` of the
  workspace's `effectiveCaps` (the install's caps and the workspace's overrides), in bytes. Without it, the store uses the same
  public defaults (500 MB, 25 MB).
