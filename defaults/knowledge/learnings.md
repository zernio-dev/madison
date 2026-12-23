---
title: Learnings log
description: What to record as a learning, which file it goes in and how, then the dated log of what staff taught Madison: who said it, the learning, its kind and its file.
updated: 2026-12-14
---

# Learnings log

One row for each thing Madison learned in a conversation with staff and recorded in its files. It answers "what have you learned?", "what did I teach you last week?" and "where did that rule come from?".

This is the list, not the home of the fact. The fact lives in the file named in the last column (Where it goes, below, says which file); the row says that it was learned, when, from whom, and where to find it.

## What to record

Record a fact when it is durable and would save the next session work:

- a schema or tool detail that was missing or wrong in `knowledge/` (a column name, a required parameter, a time-zone surprise);
- a tool call that failed and the call that then worked: record the working form (tool, parameters, the error it avoids) in the matching file, in the same turn, so the next session calls it right the first time;
- a query that answers a question staff ask repeatedly;
- a business or brand fact a staff member states (a target, who owns what, what a campaign is for, a competitor, a word the brand does not use);
- copy, a headline or a creative staff approved or rejected, with the reason: the next request should start from it;
- a wrong statement in these files.

## Where it goes

| kind of fact | file |
|---|---|
| Zernio MCP tool, parameter, limit | `knowledge/data-sources/zernio-mcp.md` |
| how the Google Ads account is read, change history, sweeps, checks | `knowledge/data-sources/google-ads.md` |
| how the Meta Ads account is read, its checks and change origin | `knowledge/data-sources/meta-ads.md` |
| which source answers which question | `knowledge/data-sources/INDEX.md` |
| a tool that appeared, disappeared or changed what it allows | `knowledge/tools.md` |
| an ad format, a character limit, a policy rule of a platform | `knowledge/platforms/google-ads.md` or `meta-ads.md` |
| a business fact stated in passing (a target, ownership, what a campaign is for, a traffic quirk) | `knowledge/business/facts.md`, with the date and who said it |
| something about one product: what it does, a new page, what shipped, its keywords, the campaigns that advertise it | that product's file in `knowledge/products/`, in the section it belongs to (keep every heading) |
| a correction to what a business file says (a price, a plan, an audience, a competitor, a voice rule) | the matching file in `knowledge/business/`, and one dated line in `facts.md` |
| approved or rejected copy, a new tagline, a proof point | `assets/copy/`, in the matching file, with the date, who decided and why |
| a new asset (a file staff attach or point at) | under `assets/`, plus its row in `assets/INDEX.md` |
| a better way to do a kind of task | the skill's `SKILL.md` in `.claude/skills/` |

Company facts go in `knowledge/business/facts.md` with the date and who said it (and in the business file they correct, when they correct one); standing rules go in the matching section of `knowledge/guidelines.md`. When staff approve or reject a headline, a tagline or an angle, record it in `assets/copy/` with the reason.

## How to record it

Edit the file with the Edit tool, in the file's own style, keep its frontmatter `updated` date current, add one row to `knowledge/learnings.md` (the date, who said it, the learning in one sentence, its kind, the file it went into), and tell the staff member in one line ("Noted in the knowledge files, waiting in Changes for you to publish: ..."). The service stages the edit with this conversation and shows it under Changes › Knowledge, where a staff member publishes it (everything staged becomes one learn commit) or discards it. Until then it stays with this conversation, and you see it in your own files. Never run git yourself. Never edit `apps/server/**`.

A new file needs three things or it will not be found: the frontmatter (`title`, `description`, `updated`), a row in the index of its folder (`knowledge/INDEX.md` or `assets/INDEX.md`), and a name in lowercase with hyphens and no spaces, because the chat uses the path as an `@` reference.

Every chat loads `CLAUDE.md`, `knowledge/guidelines.md`, `knowledge/INDEX.md` and `knowledge/data-sources/INDEX.md`, and their total size has a limit. A change that takes them over it cannot be published. Put the rule there in one or two lines, and its detail in a file read on demand.

## How to add a row

- In the same turn as the edit that records the learning. The row is staged with that edit, so staff publish or discard both together.
- One row per learning, appended at the end. Never rewrite an old row: when a learning is corrected or withdrawn, add a new row that says so and names the date of the one it replaces.
- `who` is the staff member who said it, as they are named in the chat. When Madison found it without being told (a tool call that failed and the form that worked), write "Madison" and say in the learning what showed it.
- `learning` is one sentence a person can read without opening the file. No numbers of the day, no credentials, no customer data.
- `kind` is one of: rule (how Madison should work or answer), business fact, product fact, data or tool fix, copy decision, skill improvement, correction (a wrong statement in these files).
- `recorded in` names the file, and the section when the file is long.

Not here: facts found by research rather than told by staff (each file names its own sources), and anything a staff member asked to keep out.

## The log

| date | who | learning | kind | recorded in |
|---|---|---|---|---|
