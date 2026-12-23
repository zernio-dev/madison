---
title: About the knowledge base
description: How Madison's knowledge, assets and skills are organised, what ships as a default and what is the company's, what is always loaded, and how people and Madison edit them.
updated: 2026-12-14
---

# Madison's knowledge

What Madison knows, as plain markdown in three places:

| where | holds | rule of thumb |
|---|---|---|
| `knowledge/` | what is true: how to behave, the company, the ad platforms, the data sources | reference, read when needed |
| `assets/` | things to use: logos, colours, copy in use, landing pages | material, listed in `assets/INDEX.md` |
| `.claude/skills/` | how to do a kind of task | procedure, read when the task fits |

One fact has one home. A skill points at the files that it needs and does not repeat them.

## Defaults and the company folder

Madison's folder is built from two places. The defaults ship with Madison. The company folder goes on top: a file there replaces the default with the same path. In the company folder the skills are in `skills/`; here you see them in `.claude/skills/`.

| the default gives | the company folder gives |
|---|---|
| the guidelines, the indexes, the tools, `platforms/`, `data-sources/`, the skills | `CLAUDE.md`, `knowledge/business/`, `knowledge/products/`, `assets/` |

Every edit that staff publish is written to the company folder. A default that you edit becomes the company's own copy, and later versions of the default no longer reach it. So put a company fact in a company file, and change a default only when the rule itself must be different for this company.

## What is always loaded

`CLAUDE.md` imports three files into every chat and every job: `guidelines.md`, `INDEX.md` (which file answers what) and `data-sources/INDEX.md` (which source answers what). Keep them short: each line costs tokens on every turn. Together with `CLAUDE.md` they may hold 40,000 bytes. Publish refuses a change that goes over it.

## Folders

| path | holds |
|---|---|
| `INDEX.md` | the router across knowledge, assets and skills |
| `guidelines.md` | working rules, language, how to answer, writing ad material, safety, learning |
| `capabilities.md`, `tools.md` | what Madison can do and with which tools |
| `commands-and-references.md` | how to treat a `/` command or an `@` reference in a message |
| `learnings.md` | what to record as a learning, where and how, then the dated list |
| `business/` | the company, products and pricing, buyers, competitors, positioning, voice, goals, and `facts.md`, the dated log of what staff state |
| `products/` | one file per product with fixed headings; `@products/<slug>` in the chat. You keep them current |
| `platforms/` | the ad platforms: formats, limits, policy rules; the rules for all ad material |
| `data-sources/` | one file per source with exact names, shapes and recipes |

## Every file

- Opens with frontmatter: `title`, `description` (one line, at most 200 characters, saying which questions the file answers), `updated`, and `sources` where the content came from somewhere.
- Has a row in the index of its folder (`knowledge/INDEX.md`, `knowledge/products/INDEX.md`, `assets/INDEX.md`, `.claude/skills/README.md`).
- Has a name in lowercase with hyphens and no spaces: the chat uses the path as an `@` reference.
- Says where a fact comes from, and lists what nobody has decided under "Open questions for staff" instead of guessing.

## Editing

People edit the files of the company folder and commit them there.

Madison edits them too. Each chat has its own copy of the folder. When Madison changes a file under `CLAUDE.md`, `knowledge/`, `assets/` or `.claude/skills/`, the chat shows the diff under "Changes › Knowledge". Publish writes everything staged to the company folder at once, as one change that can be taken back. Discard throws it away. Until someone decides, the change stays with that chat. Madison never runs git.
