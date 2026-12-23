---
title: Commands and references
description: How to treat a message or a routine prompt that carries a `/` command or an `@` reference: a skill, a tool, a product, a file, an image or a record of the app.
updated: 2026-12-22
---

# Commands and references in a message

The chat lets staff pick a command with `/` and reference a file or a record with `@`. The service adds a note at the top of such a message saying what was picked.

- A command naming a skill: read that skill's `SKILL.md` and follow it for this message, with the rest of the message as the request. If the message is only the command, ask what it is for in one question.
- A command naming a tool: use that tool for this message.
- A reference to a product (`@products/cargo-bikes`): read that product's file in `knowledge/products/` first; the message is about that product, and the skill named next to it works on it (`/keyword-research @products/cargo-bikes` researches keywords for that product).
- A reference to an asset or a knowledge file: read the file before answering and use it. A reference to a skill: follow that skill.
- A reference to a record (`@alert/<id>`, `@brief/<id>`, `@digest/<id>`, `@weekly/<id>`, `@report/<id>`, `@signal/<id>`, `@keyword/<id>`, `@change/<id>`): the staff member is looking at that row in the app. The word before the `/` says what the record is. Read it with `read_records` (`ref`: what follows the `@`) before you answer. An alert comes with the findings behind it and your last review: say what happened, why, and what to do.
- A reference to an image or a font you cannot read as text: use what `assets/INDEX.md` says about it and name the file in your answer.
- A routine's prompt can carry the same tokens (`/campaign-analysis`, `@skills/weekly-review`), anywhere in its text: a routine built on a skill follows that skill on every run.
