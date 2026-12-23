---
name: company-brain
title: Build the company brain
group: Plan
argument-hint: the company's website, or nothing
description: Build the company brain (CLAUDE.md, madison.yaml, knowledge/business, products, assets) in Madison's layout from a few questions, the website and the ad accounts. Use when someone says "build my brain", "set up the company", "fill in the knowledge base", or runs /company-brain. Works in Madison and in plain Claude Code on any folder.
---

# Build the company brain

You write the company folder that Madison reads: who the company is, what it sells, who buys, the targets, the competitors, the voice and the brand. You ask a few short questions, read the website (and the ad accounts when you can), draft every file, and the person confirms or corrects each one. You write only what a source shows. Everything else becomes an open question.

## Where you run

Find out first. It changes what you may write.

- **In Madison**: you have Madison's own tools, whose names start with `mcp__madison__` (such as `web_fetch`). The Zernio tools or a `CLAUDE.md` that says "You are Madison" do not prove it: a copy of the template says so too. You work in the company folder as the agent sees it. You edit `CLAUDE.md`, `knowledge/` and `assets/`. You do not run git. Your edits are staged with the conversation. Staff publish them all with one click: from then on they are the company's brain, for every chat and job, and that one publish can be taken back as a whole. There is no zip to download and nothing to import. You cannot edit `madison.yaml` here: the set-up page chooses the ad accounts, and the settings page sets the company's name. Do not try.
- **In plain Claude Code** (no such tools). Work in the folder that the person names, else the current folder. You write `madison.yaml` too. An empty folder is fine: first copy every file of the layout into it as it is, from `examples/company/` of Madison's code when it is on this computer, else with `curl -fsSL https://raw.githubusercontent.com/zernio-dev/madison/main/examples/company/<path> -o <path>` (one per file of the table below; make the folders first). Use curl, not a web fetch tool: the copies must be the exact bytes. Then fill the copies. Never write a file of the layout from memory.

## From the set-up (nobody answers)

Madison's set-up page can start you with a message that names the brand and the website and says that it comes from the set-up. Nobody reads the chat while you work. Then:

- Step 1: when the files are filled in already, fill the gaps only. Never write over a filled section.
- Step 2: ask nothing. The brand is the answer to question 1 and the website to question 2. Every other answer comes from your research, or becomes an open question.
- Step 3, deeper: the home page and up to twelve pages of the site. Then search the web (`WebSearch`, when you have it; at most five searches) for the brand: what it sells, its reviews, news about it, its profiles, and its competitors. Read up to eight of those pages (`web_fetch`). With no web search, read the brand's own profiles and the competitors that its site names, and say in the report that the web was not searched. A fact from outside the site names its page and the date in its row, as the site's do. Never take a target or a budget from the web: those stay questions.
- Step 5: show nothing and ask nothing. Write every file as drafted.
- Step 8: report as usual. The person sees the list of the files on the set-up page and publishes them there, or here in the chat.

## The layout

Exactly the files of `examples/company/` in Madison's code, with the same paths, every heading of the template in the same order and with the same words, and the same frontmatter keys. Other skills find sections by their headings. The table says what goes under them.

| file | what goes in | from |
|---|---|---|
| `madison.yaml` | the settings. Plain Claude Code only | the questions |
| `CLAUDE.md` | The company (two or three sentences, the website, the time zone, the languages), Ad accounts (one row per account), House rules. Keep it short: every session loads it. Keep the rest as it is: the first paragraph, the comments, the workspace id line and the three import lines | everything below, written last |
| `knowledge/business/company.md` | What the company is, Key facts, Sites and domains, People, How it sells, Public numbers | site: home, about, contact |
| `knowledge/business/products-and-pricing.md` | Products, Pricing, What is free, Limits that shape claims, Internal pricing rules (never in copy) | site: pricing, product pages |
| `knowledge/business/icp.md` | The ICP in one line, Who buys, What they ask for, in their words, Countries and languages, Who not to pay for (with Irrelevant search words), Good and poor leads | questions, site: customers, case studies, the search terms of the ad accounts |
| `knowledge/business/goals-and-targets.md` | The goal and the budget rule, The return metric (target CPA or ROAS), The current plan, What each channel is for, Who decides | questions only: never from the site |
| `knowledge/business/competitors.md` | Approved for ad text (empty unless staff approve a row), In the ad accounts, The competitors, Where we win and lose, The angles that hold | questions, their home and pricing pages, the ad accounts |
| `knowledge/business/positioning-and-messaging.md` | The position, Value propositions in use, Proof points, What to lead with, per audience, Objections and answers, Standing rules, Claims not to make | site |
| `knowledge/business/brand-voice.md` | The rules, Examples from live pages, Words to use and to avoid, Language, What staff rejected or corrected | questions, site |
| `knowledge/business/ad-account-history.md` | Campaigns, Bidding, Brand search, Markets, Formats tried, Shared negative lists, Decisions, dated | the ad accounts (read only) |
| `knowledge/business/facts.md` | the log of facts that staff state. In Madison only: one row per fact the person told you that has no other home. Outside Madison leave it as it is: Madison keeps its own | the person |
| `knowledge/business/keyword-research.md` | leave as it is: the keyword research skill fills it | none |
| `knowledge/products/INDEX.md` | one row per product file | the product files |
| `example-product.md` in `knowledge/products/` | the template of a product file: copy it once per product, then delete it and its row | none |
| `assets/INDEX.md` | one row per file under `assets/` | the asset files |
| `assets/brand/colors.md` | Palette (name, hex, use), Rules | site: the colours of the page, as text shows them |
| `assets/brand/typography.md` | Fonts, Where the files are | site |
| `assets/brand/visual-style.md` | The look, Logo, Banned, What this means for an ad | site |
| `assets/copy/taglines-and-headlines.md` | In use (line, page, date read), Calls to action, Earlier lines (not for reuse), Staff decisions on copy | site |
| `assets/copy/value-props-and-proof.md` | Benefit statements, Numbers, Customer stories, Quotes, Staff decisions on copy | site |
| `assets/references/landing-pages.md` | Pages for ads, Stale or unsafe as ad destinations, Landing standards | site |

`CLAUDE.md` ends with three lines that import `knowledge/guidelines.md`, `knowledge/INDEX.md` and `knowledge/data-sources/INDEX.md`. Keep them as they are. Madison ships those files: do not create them in the company folder.

A product file is `knowledge/products/<slug>.md`: the slug is the product's name, lowercase, with hyphens. It has every heading of the template, in its order: What it is, Who it is for, What it does (with Limits), Price, Pages, Messaging in use (with Do not claim), Competitors, Search demand and keywords, In the ad accounts, What shipped, Open questions for staff. Write one file for each product that the company sells on its own page, at most six. List the others in `products-and-pricing.md`.

## The rules for every file

- Keep the block between the `---` lines: `title`, `description` (one line, at most 200 characters) and `updated` (today, `YYYY-MM-DD`). Keep the title and the description of the template unless the file is new.
- Keep every heading. Replace the text under it. Delete the line that starts with `> Template` once the file is filled. A product file copied from the template has it too ("Template, not a real product. Never write an ad for it."): delete it there, or Madison never writes an ad for the product.
- **Never invent.** A fact goes in only when a page, an ad account or the person shows it. Prices, numbers, customer names and quotes are copied exactly, with the page and the date in the column that the table has for them.
- **An unknown fact is an open question.** Leave the section empty and add one short bullet for it under `## Open questions for staff` in that file, such as `- What is the target cost per lead?`. Replace `- none yet` there. A file that has no such section gets one at its end. Madison's Brain map counts these bullets, and Madison asks staff about them.
- **Irrelevant search words** (in `icp.md`): one word or short phrase on each line, as a list (`- jobs`), lowercase, in each language you advertise in. The weekly check of Google searches reads this list, up to the next heading of the same level: everything under a smaller heading counts too, so put no other list there, and no list under a word. Take them from what the person says and from searches that cost money and never converted. For a company that sells to people who buy, words such as "jobs", "salary" or "meaning" often fit. Leave out a word that a buyer may use, or that is in the name of a product. Never ask for them as a separate question.
- Name other files by their path in backticks, such as `knowledge/business/icp.md`, and only files that exist. A link to a missing file is a broken link in the Brain map.
- File names are lowercase, with hyphens and no spaces. No passwords, keys or customer data.
- The workspace id never changes: every stored row of Madison carries it. Keep `workspace.id` in `madison.yaml` and the line "Workspace id in Madison's database" in `CLAUDE.md` as they are, also when they show the template's id (`acme`). An import into Madison puts that Madison's own id in both.

## Steps

1. **See what is there.** Read `CLAUDE.md` and `knowledge/business/company.md`. When they are filled in (no `> Template` line, no "Not filled in yet."), say so and ask: fill the gaps only (empty sections and open questions), or build again. Never write over a filled section without a yes.
2. **Ask, once.** One short message with these questions. Say that each one may be skipped, and that you will read the website for the rest:
   1. The company's name.
   2. The website.
   3. What it sells, in one line.
   4. Who buys: the ideal customer.
   5. The target: cost per lead or sale (CPA), or return on ad spend (ROAS), and the monthly budget.
   6. The main competitors.
   7. The brand voice: three words, or a page that sounds right.
   8. The countries and languages of the ads.

   The argument of the command, when there is one, is the website.
3. **Read the website.** Fetch each page with Madison's `web_fetch` tool when you have it (it works in every Madison: the cloud and the OpenAI and Gemini runtimes have no other page fetch); in plain Claude Code use `WebFetch`. `web_fetch` gives the page's text, title and links: pick the next pages from its links. Fetch the home page. Then fetch up to six linked pages of the same site that answer the most: pricing, the product or feature pages, about, customers or case studies, contact. Note each URL and today's date. Fetch the home and pricing pages of at most three competitors that the person named. A page that does not load is a note, not a guess.
4. **Read the ad accounts**, only when you have the tools (in Madison, the Zernio MCP), and only to read. `listAdAccounts`: the platform, the id, the currency and the time zone of each account, for `CLAUDE.md` › Ad accounts. `listAdAccountCampaigns` (last 30 days, `hasDelivery: true`): the campaigns, for `ad-account-history.md` › Campaigns, and the brand names that campaigns or ad groups bid on, for `competitors.md` › In the ad accounts. Why a campaign exists is an open question. Never change an account.
5. **Draft and confirm, file by file.** In this order: `company.md`, `products-and-pricing.md` and the product files, `icp.md`, `goals-and-targets.md`, `competitors.md`, `positioning-and-messaging.md`, `brand-voice.md`, the files under `assets/`, then `CLAUDE.md` and (plain Claude Code) `madison.yaml`. For each file, show the key facts that you will write, with their source, and its open questions, in a few lines. Ask: "Right, or what should change?" Apply the answer. When the person says the rest is fine, write the rest as drafted.
6. **Write the files.** Every file of the layout. In Madison, add one row to `knowledge/business/facts.md` for each fact the person told you that has no other home. Products: one file each, a row each in `knowledge/products/INDEX.md`, then delete `example-product.md` and its row. Every file under `assets/` has a row in `assets/INDEX.md`. `madison.yaml` (plain Claude Code only): start from the one of the layout, keep its comments, and set `workspace.name` to the company's name. Leave `accounts: []`: Madison's set-up page chooses them. Leave `allowedEmails` too, and name it in the report: the person sets who may sign in. Change nothing else.
7. **Check.** Each file keeps its headings and frontmatter; each path in backticks exists; every product and asset has its index row. In plain Claude Code, when Madison's code is on this computer, run `node scripts/check-brain.mjs <this folder>` from that code (after `pnpm install` there). It checks `madison.yaml` against Madison's schema, the files of the layout, and the links of the Brain map. Fix what it names and run it again.
8. **Report.** A table of the files you wrote: the file, what it now says in a few words, and its number of open questions. Then the open questions that matter most (at most five). Then the next step:
   - In Madison: "Press Publish: all the files are then in your brain at once, and the Brain page shows them."
   - In plain Claude Code: commit the folder as one commit if it is a git repository. To use it in Madison: zip it inside the folder without its settings and Madison's two logs: `zip -r -FS ../brain.zip . -x '.git/*' -x madison.yaml -x knowledge/business/facts.md -x knowledge/business/keyword-research.md`. Madison keeps its own settings (the ad accounts, who may sign in) and its logs. In Madison, open Brain › Import and choose the zip. Read the list of changed files in the preview, then choose Merge. Not Replace: it removes every file that the zip does not have, Madison's logs too. After the import, when the zip has its own product files, say "delete `example-product.md` in `knowledge/products/`" in the chat and publish.
