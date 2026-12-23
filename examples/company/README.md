# A company folder

Madison's instructions come from two folders. `defaults/` ships with Madison and is the same for everyone. The company folder goes on top and holds what is true only for your company. This is a template for it.

## Start

Run `scripts/setup` in the folder of the code. It copies this folder to `company/` and makes it a git repository of its own. Madison commits there what staff publish from the chat. It has no remote and needs none: `scripts/backup` keeps a copy of it.

## Fill in, in this order

Commit your changes in this folder, on `main`: the chats read the last commit.

1. `madison.yaml`: the ad accounts, the schedules, who may log in. Madison does not start without it.
2. `CLAUDE.md`: who the company is and which ad accounts it has. Madison reads it in every chat and every job, so keep it short.
3. `knowledge/business/goals-and-targets.md`: the target and the budget rule. Without them Madison reports numbers but does not judge them.
4. `knowledge/business/`: products and prices, buyers, competitors, positioning, voice.
5. `knowledge/products/`: one file per product. Copy `example-product.md`, keep every heading, add a row to `INDEX.md`, then delete the example and its row.
6. `assets/`: colours, type, logos, copy in use, landing pages. Each file needs a row in `assets/INDEX.md`.

You can also ask Madison to fill in a file from your website. The edits wait under "Changes" until you publish them.

## Rules

- Keep the headings. The skills look for them by name.
- Keep the block between the `---` lines at the top of each file: `title`, `description` (at most 200 characters) and `updated`.
- File names are lowercase, with hyphens and no spaces.
- Do not write a password, a key or a customer's data in these files.
- A file here replaces the default with the same path. To change a skill, copy it from `defaults/skills/<name>/SKILL.md` to `skills/<name>/SKILL.md` and edit the copy. Your copy does not get later updates.
