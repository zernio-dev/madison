# Back up and restore

For a Madison that runs with `docker compose` ([`self-hosting.md`](self-hosting.md)). Run the commands in Madison's folder: `~/madison` after an install with `npx` or `curl`, or your clone.

## Back up

```sh
scripts/backup
```

It writes one file: `backups/madison-<date>-<time>.tar.gz`. Git ignores that folder. To write in another folder, for example on another disk: `scripts/backup /path/to/folder`.

The web app, the scheduler and the agent stop while the data is read, and then start again. This takes a minute or more. An answer that Madison is writing at that moment stops, so do it when no chat is busy. Ctrl-C stops a backup, and Madison then starts again: wait until the command ends.

**The file is private.** It has your chats and what Madison knows about your company, and it is not encrypted. Only your user can read it. Keep a copy on another disk: a backup on the same computer is lost together with it.

## What is in the file

| in the file                                                                                                                                                                  | not in the file                                                                                                                                                           |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| the database: chats, findings, proposals, routines, and your Zernio login, or the Zernio key that you pasted in the web app (encrypted, with its last 4 characters readable) | your login to the web app: you log in again                                                                                                                               |
| the company folder, with its git history                                                                                                                                     | files with keys, also in the company folder: `.env`, `.env.*` (but `.env.example` and the like are in it), `.envrc`, `.netrc`, `.git-credentials` and `.credentials.json` |
| what a chat needs to go on: Claude's conversation, the files of the chat, the images that you attached to messages, and the learnings that you did not approve yet           | logins in the web addresses that git keeps for the company folder, and the usual settings of git that hold a key                                                          |
|                                                                                                                                                                              | `.env` and `.env.claude` of Madison, your Claude login, and your ChatGPT login                                                                                            |
|                                                                                                                                                                              | the conversation that Codex (OpenAI) or Gemini keeps of a chat: after a restore you can read the chat, and your next message in it starts a new conversation              |

`scripts/backup` names each file that it leaves out. If one of them is committed in the git history of your company folder, put it back after a restore. Until then git sees it as deleted, and your next commit there can delete it. It cannot find a password that somebody wrote in a chat, a knowledge file, a git hook or an unusual git setting, or a key that was committed to git: those are in the backup. In the folder of a chat, files larger than 1 GB are left out too.

## Export your data

A backup is for a restore. An export is for you to keep or to read: one zip of your workspace, with none of your stored keys in it. Log in to the web app, then open `/api/workspace/export` on the same address (for example `http://127.0.0.1:3000/api/workspace/export`; a login at `127.0.0.1` does not count at `localhost`). The browser downloads `<workspace>-export-<date>.zip`:

- `rows/<table>.json`: every row of your workspace in each of Madison's tables, as JSON. A big table goes on in `rows/<table>.2.json`, `rows/<table>.3.json` and so on.
- `brain.zip`: the company brain, the same zip as **Export** on the Brain page.
- `manifest.json`: the workspace, the time, and the number of rows of each table. It is the last file: a zip without it is not complete.

Left out: the encrypted keys (their last 4 characters stay) and the ids of invites. Each export writes one line in the audit log (`madison_audit`). A hosted Madison has the same export for the owner of the workspace, with a button in **Settings › Your data**; there, the messages of each chat are in `chats/<id>.json` (a long chat goes on in `chats/<id>.2.json`), and the brain's files are in the folder `brain/` in place of `brain.zip`. Deleting a whole workspace is for a hosted Madison only, in the same place: on your own computer, stop Madison and remove its database and the company folder yourself.

## Keep `.env` apart

Keep a copy of `.env`, and of `.env.claude` if you have one, in a safe place, for example a password manager, and not next to the backup. Without them, a restore still works. You then make new secrets, and you fill in your Zernio key and your Claude login again.

`MADISON_SECRET_KEY` in `.env` encrypts your Zernio login, or the Zernio key that you paste in the web app. A restore with another `MADISON_SECRET_KEY` brings the chats and the rest back, but Madison cannot read the stored key, and nobody can log in with it. Put the key in `.env` as `ZERNIO_API_KEY`, run `docker compose up -d`, and log in with that key.

Use one copy of a Madison at a time. Two copies with the same Zernio login (a backup restored on a second computer while the first one runs) end that login at Zernio: both then show **Reconnect Zernio**. Press it in the copy that you keep.

### Change `MADISON_SECRET_KEY`

Each stored key has a key of its own, and `MADISON_SECRET_KEY` seals those. To change it, for example after a copy of `.env` got out:

1. In `.env`, move the current value to `MADISON_SECRET_KEY_V1`, and put a new one in `MADISON_SECRET_KEY` (`openssl rand -hex 32`). Run `docker compose up -d`. The stored keys still open, with the older key.
2. Seal them again with the new key. The first command only says what it would do:

   ```sh
   docker compose exec -T -w /app/apps/scheduler scheduler node --import tsx src/rotate-keys.ts
   docker compose exec -T -w /app/apps/scheduler scheduler node --import tsx src/rotate-keys.ts --apply
   ```

3. Run the first command (the dry run) once more. It also sees a key that the web app stored during step 2. Only when it says that every stored key is sealed with `MADISON_SECRET_KEY`, remove `MADISON_SECRET_KEY_V1` from `.env` and run `docker compose up -d`. If it names a key that does not open, keep the older key, and type that key again in the web app. `compose.yaml` passes `MADISON_SECRET_KEY_V1` only: finish one rotation before you start the next.

Keys stored before this version open as before, and step 2 also moves them to the new form. An older image of Madison cannot read the keys that this version stores: after a downgrade, type them again.

## Restore

```sh
scripts/restore backups/madison-<date>-<time>.tar.gz
```

It reads the whole file first. There must be room on the disk for the old and the new data together. It stops, and changes nothing, when the file is damaged or comes from a Madison with a higher version or a newer database. An older backup works: Madison updates the database when it starts.

Then it asks. When you type `yes`:

- the database and the chats of now are replaced, and cannot come back. Make a backup first if you can need them;
- the owner of then is the owner again. When another person took over since (`scripts/new-owner`), run that command once more after the restore;
- the company folder of now is kept beside the new one, as `company.before-restore-<date>`. Delete it when you do not need it. A company folder that is a disk or a mount of its own cannot be renamed, so there a restore stops and gives the old data back.

Madison starts again if it was running. `scripts/restore --yes <file>` does not ask.

When a restore does not work, Madison gets its old data back. Only the last step, the files of the chats, cannot be undone. If that one fails, Madison stays off and the command says so: run it again with the same file. When a restore that was stopped, by you or because Docker went down, says that a container can still write, Madison stays off too: do what the command says. If the terminal was closed, the next `scripts/backup` or `scripts/restore` says it again.

The company folder comes back with its git hooks and git settings, which can start programs. So restore only a file that you made yourself.

### On a new computer

**With `npx` or `curl`:** install Madison there ([`self-hosting.md`](self-hosting.md#install-with-one-command)), the same version as before or a newer one. If you have a copy of the old `.env`, put its `MADISON_SECRET_KEY` in the new `.env`: then the stored Zernio login still opens. Copy also every line that you set there for your model (its key or token, `MADISON_PROVIDER`, and the address of a gateway, `..._BASE_URL`) and for Zernio (`ZERNIO_API_KEY`, `ZERNIO_RULES_API_KEY`), and the file `.env.claude` if you have one. Then run `docker compose up -d --wait`. In Madison's folder, run `scripts/restore <file>`, and log in again. With your Claude subscription, also log in with it again, in the page or with `npx @zernio/madison claude-login` (`scripts/setup --claude-login`). With your ChatGPT subscription, log in again in **Settings > Connections**. These logins are not in the backup.

**With a clone:**

1. Clone Madison, the same version as before or a newer one ([`self-hosting.md`](self-hosting.md#start-from-a-clone)). If you have a copy of the old `.env` and `.env.claude`, put them in the folder of the clone. On Linux, set `MADISON_UID` in `.env` to the number that `id -u` prints here.
2. `scripts/setup --no-start`. It makes a new `.env` when there is none, and a company folder with examples. It asks for a Claude login and a company name: press Enter at both, or give the same name as before. The restore replaces the company folder.
3. If you use an API key or a token, `.env` is new and you pressed Enter at the login, put it in: `ANTHROPIC_API_KEY` or `CLAUDE_CODE_OAUTH_TOKEN` of [`self-hosting.md`](self-hosting.md#the-claude-login). Leave the company folder as it is.
4. Build the images: `docker compose build`. In a clone of a release this does nothing, and the next step downloads them.
5. `scripts/restore <file>`. Your own company folder comes back. The one with examples is then `company.before-restore-<date>`, and you can delete it.
6. `docker compose up -d --wait`
7. If you use your Claude subscription, log in again: `scripts/setup --claude-login`. If you use your ChatGPT subscription, log in again in **Settings > Connections**. These logins are not in the backup.

## Update Madison

[`self-hosting.md`](self-hosting.md#update) has the steps, and how to go back to the old version with a backup.
