# Run Madison on your own computer

`docker compose` starts all of Madison: the web app, the scheduler, the agent service with Claude Code, and a Postgres database. Only this computer can open it, with Docker 28 or later: an older Docker on Linux also lets other machines in the same network reach the ports.

You need a [Zernio](https://zernio.com) account, a key for your model (Claude, OpenAI or Gemini) or your own login for Claude or OpenAI, git, and Docker 28 or later with Compose 2.26 or later. The `npx` command also needs Node.js 20 or later. It runs on a Mac, on Linux, and on Windows in WSL. On Linux, use a normal user that may run Docker, not root. There the one-command install works only for the user with the id 1000 (`id -u` prints it): with another id, [start from a clone](#start-from-a-clone).

**On a new Linux server** you are often root. As root, install git and [Docker Engine](https://docs.docker.com/engine/install/) with its Compose plugin. The `npx` command also needs Node.js 20 or later; [the curl command](#without-node-curl) does not. Then use the normal user with the id 1000: `id -nu 1000` says its name (often `ubuntu`). If there is none, make one: `adduser madison`. Let it run Docker: `usermod -aG docker <its name>`. Go on as that user (`su - <its name>`), and install there. Madison answers only on the server itself: open it from your own computer [with an SSH tunnel](#what-to-know). A user that may run Docker can become root through it, so use one that only you have.

## Install with one command

```sh
npx @zernio/madison
```

The command checks Docker, downloads the files of the release that it belongs to (into `~/madison`, or the folder of `--dir`), makes your settings and your company folder, starts Madison, and opens it in your browser when it answers. The terminal shows only the progress. With no Docker, it says so, opens the download page of Docker Desktop, and stops: it never installs Docker. The rest is in the browser:

1. Press **Log in with Zernio**, set **Ads** to **Read and write** there, keep **Accounts and profiles** at **Read and write** (Madison needs both for its alerts) and say yes, or press **Use an API key** and paste a Zernio API key. The first Zernio account that connects is the owner, and the page then closes to everyone else.
2. Type your company's name. The page asks for it once, and Madison saves it in the settings of your company (`company/madison.yaml`). The company's id stays what it was when Madison first started (`acme` when no name was given): it is an internal key that nobody sees, and the name is what people read.
3. Choose a model when you first need one: Madison asks at your first chat message, your first review, or the first rule that you describe. Until then you see your ads and the alerts of your rules. Paste an Anthropic API key there. Madison installs Claude Code itself: you do nothing for it. To use your own Claude subscription (personal use only), press **Use your Claude subscription** and log in at Anthropic, in the window that opens: Madison goes on by itself when you are logged in.
4. When there is data of an earlier Madison on this computer, the command keeps it, and the first page says so. To delete it there, press **Start fresh**: a window says what goes, and you type `delete`. See [An earlier Madison on this computer](#an-earlier-madison-on-this-computer).

The page answers on this computer only (127.0.0.1). The secrets that Madison's services share are made by the install and kept in `.env`, mode 600. The command never prints them.

| Command                                         | What it does                                                                                                                                                                                                                       |
| ----------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npx @zernio/madison`                           | Installs (the first time) and starts. Run it again at any time: it asks only for what is missing.                                                                                                                                  |
| `npx @zernio/madison start` / `stop` / `status` | Starts Madison, stops it (your data stays), or shows what runs (exit code 0 when it is all healthy).                                                                                                                               |
| `npx @zernio/madison@latest update`             | Makes a backup, gets the newest release, and starts it. `company/` is not touched, and the settings of `.env` stay (setup adds new ones). It refuses a git clone.                                                                  |
| `npx @zernio/madison uninstall`                 | Asks what happens to rules that change ads without asking, then removes the containers. Your data stays. It prints the command that deletes it. In Zernio, [Madison's rules and its access](#madison-in-your-zernio-account) stay. |

Options: `--dir <folder>`, `--no-open`, `--terminal`, `--fresh`, `--yes`, and with `--yes` or `--terminal` `--company "<name>"`.

Madison checks the Anthropic API key of the page with Anthropic (a call that costs nothing) and stores it encrypted in its database, as it does the Zernio key. Settings can replace or remove it. A Claude login in `.env` always wins over it.

**In the terminal:** `npx @zernio/madison --terminal` asks for your Claude login in the terminal (an Anthropic API key, or a subscription token for personal use), and what to do with the data of an earlier Madison. The browser then asks for Zernio and the company's name. `--fresh` deletes the data of an earlier Madison first: it lists what goes, and you type `delete`.

**For an agent, with no browser:** `npx @zernio/madison install --yes --company "<name>" --zernio-key-file <path> --claude-api-key-file <path>`. For personal use by the one person who runs Madison, `--claude-token-file <path>` (a token of `claude setup-token`) works in place of the API key; with both, the API key wins. The same values can come from `MADISON_COMPANY_NAME`, `ZERNIO_API_KEY`, `ANTHROPIC_API_KEY` and `CLAUDE_CODE_OAUTH_TOKEN`. A Claude login given in a file wins: then neither Claude variable of the environment counts. A secret is never taken from the command line: it would show in `ps`. The command starts Madison, signs in with the key (the first valid key is the owner), and prints the address. Optional: `--brain-zip <path>` imports a zip of a brain, or `--brain-website <url> --brand "<name>"` has Madison build it from the website in a chat, where you publish it (on every runtime: Codex and Gemini read the site with Madison's `web_fetch`). `npx @zernio/madison status` exits 0 only when all of Madison is healthy. Under the hood it runs `scripts/setup --browser` of the release: the clone path below does the same, and asks for the Claude login in the terminal.

### Without Node: curl

It needs bash, curl and tar in place of Node.

```sh
curl -fsSL https://github.com/zernio-dev/madison/releases/latest/download/install.sh | sh
```

`install.sh` is a file of the GitHub release, and it belongs to that release: it knows its own version. It does the same as the command above: it checks Docker, downloads the release's archive and `SHA256SUMS`, checks the checksum, takes out only the files that an install needs, runs the release's `scripts/setup --web --open`, and opens Madison in your browser. Run it again at any time: it goes on where it stopped, and it never changes `.env` or `company/`. It has no `start`, `stop`, `status` or `update` of its own: use `docker compose` in the folder to start and stop. To change the release, run `npx @zernio/madison@latest update --dir <folder>` (it needs Node, and it works on this folder because the install wrote `.madison-release`): it backs up first. There is no update without Node yet.

To read the script before you run it, download it first: `curl -fsSL -o install.sh <url>`, then `sh install.sh`. Options go after `sh -s --`: `--dir <folder>`, `--company "<name>"`, `--no-open`, `--terminal`, `--fresh`, `--yes`, `--zernio-key-file <path>`, `--claude-api-key-file <path>`, `--claude-token-file <path>` and `--provider claude|codex|gemini` (with `--yes` or `--terminal`; see [model providers](https://github.com/zernio-dev/madison/blob/main/docs/user/model-providers.md)), with the same meaning as above. A secret in the command line is refused (exit 2).

The checksum finds a broken or cut download. It does not find a release that was replaced on GitHub, because `SHA256SUMS` comes from the same place: you trust HTTPS and the GitHub repository. The `npx` command compares each file with checksums that are in its npm package. The release workflow makes the files with `scripts/release/release-assets`.

## Start from a clone

Get the files of a release. [The list of releases](https://github.com/zernio-dev/madison/releases) has the newest one:

```sh
git clone --branch v0.1.10 https://github.com/zernio-dev/madison
cd madison
```

To use the newest code, leave out `--branch v0.1.10`. The steps are the same: your computer then builds the images itself.

Run these in that folder.

1. Make your company folder and the settings file, answer the questions, and start Madison. One command:

   ```sh
   scripts/setup
   ```

   It shows a title and four steps, then builds or downloads the images and starts Madison, with a spinner (the first time takes some minutes), and ends with a box: `Madison is running → http://127.0.0.1:3000`. If the start fails, it shows the last 50 lines of the log and says where the whole log is. The marks and colours show only on a terminal with UTF-8 and without `NO_COLOR`; elsewhere the output is plain text. It does not start while the company's name is still open (the name must come before the first start): then its box shows the command to start. `scripts/setup --no-start` never starts Madison, and `--verbose` also names the settings that it writes in `.env`. It asks for these. You never open a file:

   - **Your Claude login.** Setup offers two kinds. 1: an Anthropic API key, recommended. 2: the token of your Claude subscription, for personal use by the one person who runs Madison: if Claude Code is on your computer, setup offers to run `claude setup-token`, which opens a browser and prints a token. Paste the key or the token in the terminal (nothing shows while you paste). Setup checks its form and writes it in `.env` (mode 600). It never shows it again. When your terminal has an `ANTHROPIC_API_KEY`, setup asks before it uses it. To do this later, press Enter: setup says what is missing, and asks again the next time you run it.
   - **Your company's name.** Setup writes it in `company/madison.yaml` as `workspace.name`, makes `workspace.id` from it, and commits both. It does this only while `madison.yaml` is the example as it is, and before the first start: the rows in the database carry the id, so a new id would hide them.
   - **A port**, only when the default one is taken by another program: 3000 for the web app, and 5432 for the database. It proposes the next free one. `scripts/setup --ask-ports` asks for both at the first run, also when the default ones are free. To change a port later, set `MADISON_PORT` or `MADISON_POSTGRES_PORT` in `.env`, and run `docker compose up -d --wait`.

   Zernio is not one of them: you connect it in the web app, at the first start.

   It makes `company/` from `examples/company`, and `.env` with new secrets. It changes nothing that is there already, so you can run it again: it asks only for what is missing. Run it as your own user, not as root, and with Docker started. If there is data of an earlier Madison on this computer (the Docker volumes `madison_postgres`, `madison_data`, `madison_claude-code` and `madison_claude-agent-sdk`: every clone of Madison shares these names), and `.env` has no `MADISON_POSTGRES_PASSWORD`, setup asks: keep it, or delete it and start fresh. See [An earlier Madison on this computer](#an-earlier-madison-on-this-computer).

   Until setup has finished, `docker compose` stops at once with `Run scripts/setup first`, and pulls nothing. A stop of setup does not change that.

   It also decides where the images come from. In a clone of a release, they are the published ones. In any other clone, such as `main`, it writes a line in `.env` to [build them from source](#build-from-source). It writes that line first, before it asks or stops for anything, so that a later `docker compose up` never tries to pull images that are not published. It does that too on Linux when `id -u` does not print 1000, because the published images are for the user 1000.

   **Without questions**, for a script: `scripts/setup --yes` asks nothing. It also asks nothing when `MADISON_SETUP_NONINTERACTIVE=1` is set, or when its input is not a terminal. Give the answers as environment variables: `ANTHROPIC_API_KEY` (recommended) or `CLAUDE_CODE_OAUTH_TOKEN`, `MADISON_COMPANY_NAME`, `MADISON_PORT` and `MADISON_POSTGRES_PORT`. With both a key and a token, setup writes only the key: the API key wins. A key of another form next to a token is not used, and the token is. If a default port is taken, it takes the next free one and says so. The list at the end of its output names what is still missing.

   ```sh
   ANTHROPIC_API_KEY=... MADISON_COMPANY_NAME="Acme Bikes" scripts/setup --yes
   ```

2. Keep a copy of `MADISON_SECRET_KEY` from `.env` in a safe place, for example a password manager. It encrypts your Zernio login, or the Zernio key that you paste in the web app. Without it, Madison cannot read them any more: put a Zernio API key in `.env` as `ZERNIO_API_KEY`, and log in with it. A `ZERNIO_API_KEY` that the terminal exports wins over the one in `.env`.

3. Optional now: fill in the other files of `company/` as far as you can. `company/README.md` explains them. The ad accounts need no file: a new install has none, and after the login the page asks you to choose your ad account. If you change a file, commit it, because **the chats read the last commit**. Git must know your name (`git config --global user.name` and `user.email`):

   ```sh
   git -C company add -A && git -C company commit -m "My company"
   ```

   To see the folder in the browser, open **Brain > Files**. It is read-only. A browser cannot open your file manager, so the page shows where the folder is on your computer (`./company` in your Madison folder, or the path in `MADISON_COMPANY_DIR`) with a button to copy it.

4. Setup has started Madison. The first start downloads the images, or builds them, which takes some minutes. Then a small service, `claude-code`, gets Claude Code from Anthropic, about 300 MB. The images do not have it, because Anthropic's licence does not clearly let others publish it. To start it again later, or after `scripts/setup --no-start`:

   ```sh
   docker compose up -d --wait
   ```

   If the start stops with "Docker does not see the folder ./company, but it is there" (or Docker says `bind source path does not exist` for a folder that you can see), Docker Desktop on a Mac keeps an old view of that path. It happens after you delete a clone and clone it again in the same place. Restart Docker Desktop, then run `scripts/setup` again: it keeps what it made, and starts Madison.

5. Open <http://127.0.0.1:3000> (or the port of `MADISON_PORT`), and press **Log in with Zernio**. You log in the same way each time. With an API key: press **Use an API key**, paste it, and press **Open Madison**. Make one at zernio.com/dashboard/api-keys.

6. When you choose an ad account, on the set-up page or on the **Ad accounts** page, Madison makes its [rules](#madisons-rules) on it by itself, if it has none of them. The row of the ad account says when they are ready. If that fails, the scheduler tries again by itself, and the commands there do it at once.

## Madison's rules

Zernio checks your ads for Madison, with ad rules and one automation that belong to Madison. They only watch and give alerts: they never change an ad. Madison's server makes them when you choose an ad account that has none of them. It goes on when you close the page. If that try fails, the scheduler tries again after 5 minutes, 30 minutes and 2 hours, and then every 6 hours, until they are made. Each try is one line in the scheduler's log (`docker compose logs scheduler`), and the row of the ad account on the set-up page and on the **Ad accounts** page says when the next try is. Madison never makes them when one of its rules is on the ad account already. Two Madisons that reach the same ad account through different connections in Zernio do not see each other's rules: each makes its own, and you get each alert twice. When a rule there has one of Madison's names but Madison does not know it as its own, or a try failed after it made some of them, the row says so, and there is no new try: do what the row says (rename that rule or turn it off in Zernio), then run the second command below, which also clears the row. After that, only these commands change them, and they also change a rule that is not the same as your settings any more. This shows what it would make, and writes nothing:

```sh
docker compose exec -T -w /app/apps/scheduler scheduler node --import tsx src/sync-rules.ts
```

This makes them, in the Zernio account of your key. That key, in `.env` or typed in the web app, or your Zernio login, must be one that may write. With two keys in `.env`, it uses `ZERNIO_RULES_API_KEY`:

```sh
docker compose exec -T -w /app/apps/scheduler scheduler sh -c 'ZERNIO_RULES_API_KEY="${ZERNIO_RULES_API_KEY:-$ZERNIO_STAFF_API_KEY}" node --import tsx src/sync-rules.ts --apply'
```

You can run the second command again at any time: it makes or changes only what is different. If you changed or paused one of Madison's rules (on the Rules page or in Zernio), it lists that rule and asks before it writes over it. Add `--yes` after `--apply`, inside the quotes, to answer yes; with `-T`, as here, there is no terminal to ask, so such a rule is left as it is (the run says so) until you add `--yes`.

**Expect fewer hourly checks.** Some of them need hourly numbers. Zernio keeps those for at most 10 ad accounts of a workspace, and for a limited number of ad accounts in all. On the others, both commands say `left out, not possible here` for each rule that needs them, and the rest is made. You do not have to fix anything: Monitoring shows "Ads showing" in light grey, as not available on this ad account, and on Meta "Spend pace" too. When Zernio starts to keep the hourly numbers of your ad account, Monitoring says that these checks are not set up: run the second command again, and it makes the missing rules. "Click price spike" is light grey on every ad account that does not have its rule already: Madison makes no new one for now. On Google, "Spend pace" still runs with the one rule that needs no hourly numbers: by default it then sees only a campaign that spends twice its daily budget in the 3 days after a budget change. With `budgetMultiple: null` under `checks: spend-pace:` of the ad account in `madison.yaml`, it is light grey there too.

| when      | without hourly numbers too                                                                                                                                                                                                                           | only with hourly numbers                                             |
| --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| each hour | a campaign that the platform or a person stopped; alerts of the ad rules that you made yourself, in Zernio or on the page **Rules**. On Google also: a campaign that spends twice its daily budget in the 3 days after a budget change (the default) | ads that stopped showing; money that is spent too fast or too slowly |
| each day  | the click price against the weeks before; conversions that stopped; people who see the same ad too often. On Google also: campaigns that the budget holds back, search terms with expensive clicks                                                   |                                                                      |
| each week | on Google: search terms and keywords that cost money and bring nothing, keywords that your own negative keywords block, and searches with a word of your brain's list                                                                                |                                                                      |

So without hourly numbers, Madison does not tell you within hours that ads stopped showing or that a campaign spends too fast, apart from that one case on Google.

Run both again after you add an ad account to `company/madison.yaml` or change a threshold there, and after an update of Madison. [`check-defaults.md`](https://github.com/zernio-dev/madison/blob/main/docs/user/check-defaults.md) lists each check, its default and the setting that changes it. Rules that you made yourself are never changed. To stop Madison's rules, turn them off in Zernio: `docker compose down` does not.

### Madison in your Zernio account

Zernio runs the rules, not your computer. So after you stop or uninstall Madison, these stay in your Zernio account until you remove them there: Madison's own rules, the rules that you made (also one that changes ads without asking), and the access of Madison or its API key. `npx @zernio/madison uninstall` and `--fresh` look for rules that change ads without asking, on the ad accounts that Madison has now. If one is on, you choose: pause these rules, or keep them on. Rules that only alert, and rules that ask first, stay on. If Madison cannot read the rules (it is off, or Zernio does not answer), it says so, and you cancel or go on. In a script, choose with `--rules pause-automatic` or `--rules keep`: without it, `uninstall` ends with an error and changes nothing while such a rule is on, or when Madison cannot read the rules. `pause-automatic` also ends with an error, and leaves Madison there, when a rule could not be paused, or when Madison is off or not sure that all are paused. It names the rules that are paused and the ones that are still on. `--rules keep` always goes on. `npx @zernio/madison stop` asks nothing: it only says that such rules go on. There is no question when you remove the containers with Docker (`docker compose down`) or delete the folder: press **Stop all automatic rules** on the **Rules** page first. The button is there while such a rule is on, or when Madison cannot read all rules. With a key that can only read, pause the rules in Zernio. Then delete the rules that you do not need, and remove Madison's access or the key in Zernio. The button and the command pause the rules on the ad accounts that Madison has now: look in Zernio for rules on an ad account that you used before.

On this computer, the volumes stay (your data; `npx @zernio/madison uninstall` prints the command that deletes them), the Docker images (`docker image ls` shows them), and Madison's folder, with `.env`, `company/` and `backups/`. They hold your keys and your chats: delete them yourself when you do not need them.

## The set-up page

After the login, Madison opens its set-up (`/setup`). The rest of the app opens when you finish it: until then every page leads back to the set-up, at the step where you are. The set-up is a page of its own, without the menu of the app: a short story, one step at a time, and each shows its number ("Step 1 of 3"):

1. **Connect your ads**: Zernio and the ad accounts. One ad platform is enough. If your Zernio has no ad account, press **Continue without an ad account**: the chat and the brain work without one.
2. **Teach Madison your company** (optional): import a brain, or build it from your website. This step shows only when Madison has a model. Without one, the **Brain** page has it later.
3. **Choose your starter alerts** (optional): accept or deny the suggested alert rules. Nothing is saved without your click.
4. **Madison is ready**: when the daily and weekly checks run, from `schedules` in `madison.yaml`. **Open Madison** starts the first check and opens Monitoring. With no ad account, **Connect** opens step 1 again.

**Back**, or the browser's Back, shows an earlier step. The brain has **Skip**. A build from your website ends with **Publish to the brain**; **Continue without publishing** leaves the files, and the Brain page then says that they wait. Madison keeps the step in its database, so a reload or a second window opens the same one. A step that worked and then stops (a key or a login that Zernio refuses) is the current step again. The first step has no **Skip**: Madison needs Zernio. The set-up does not ask for a model. While there is none, a bar on Monitoring says so, and **Choose a model** there opens a panel for the API key or the login. The planned reviews and the routines wait until then. After **Open Madison** the steps do not come back by themselves, and the app stays open: if a connection stops working, Monitoring shows a notice, and **Ad accounts** in the menu, or your avatar for **Settings**, has a mark. Settings is in the menu that your name and avatar open; on a phone the menu button has the mark. **Ad accounts** shows each connected ad account: its state, whether Madison monitors it, its currency and time zone, the last check, and the spend of the last 7 days. Settings shows the Zernio login or key and the model with their health, and a link to the set-up steps. A Madison that you used before an update to this version is open at once; its **Set up** tab stays until you press **Open Madison** in it. The **Theme** (light, dark or system) is in the account menu, which opens from your name at the foot of the sidebar. An agent does the same steps through the API and the flags of the install (`AGENTS.md`).

**The Zernio login.** Press **Log in with Zernio** on the login page, and say yes in Zernio. For alerts, **Ads** and **Accounts and profiles** need **Read and write** there. With **Read**, Madison reads your ads and cannot make its alerts. Madison registers itself at Zernio the first time (each install has its own registration, and there is no secret in the code), stores the login encrypted, and makes you the one owner. It renews the login by itself. When the login ended (Madison was off for more than 30 days, or you took its access away in Zernio), Settings and the login page connect it again, and your rules, chats and settings stay.

- **Settings > Connections** says which of the two is in use: your Zernio login or an API key. The owner can change from one to the other there. A check that runs at that moment can fail; the next one uses the new one.
- What Madison can read: with your Zernio login, your ads, your connected accounts and profiles, and the usage and billing of your Zernio account. With an API key, all that this key opens. A full key also opens your messages, contacts and posts. In a hosted workspace, the members use the workspace's connection in their chats, so Madison can read the same for them: invite only people who may see that.
- There is one owner. Another Zernio account does not get in, with a login or with a key. The login and the key must be of the same Zernio account. While the login is in use, a key logs you in only when it may do everything (read and write, all profiles).
- **Madison keeps its Zernio workspace** once it has an ad account or made a rule: a login or a key of another workspace is refused, also after `scripts/new-owner`. Its ad accounts and rules are in that workspace, and its rules would go on there without Madison. To move Madison to another one: turn its rules off in Zernio, write `accounts: []` in `company/madison.yaml` (and commit it), and delete the ids of its rules (`<id>` is the `id` under `workspace` in `company/madison.yaml`). Then connect the other workspace, and choose the ad account again.

  ```sh
  docker compose exec postgres psql -U madison -d madison -c "DELETE FROM madison_own_rules WHERE workspace_id = '<id>'"
  ```

- An access that is read only does not replace a key that works: Madison says so, and the key stays in use.
- With `ZERNIO_API_KEY` in `.env` there is no Zernio login: that key is the one in use, and the one that logs in. When the install knows its owner from a Zernio login, the key must be of that same Zernio account: Madison asks Zernio at the login. It does not compare the Zernio workspace of that key: use one of the workspace that has your ad accounts.
- **From a key in `.env` to the login:** log in with the key, take every Zernio key out of `.env` (`ZERNIO_API_KEY`, and `ZERNIO_RULES_API_KEY` when you have it), run `docker compose up -d`, and in that same browser press **Log in with Zernio** in **Settings > Connections**. The open session tells Madison that you are the owner, when it does not know that from an earlier login.
- **Another person takes over** (the owner leaves, or connected the wrong account): only who runs this computer can do it, with one command in Madison's folder, while Madison runs. First take every Zernio key out of `.env` and run `docker compose up -d`: the command stops while one is there, because that key still logs in. Without Docker it is `scripts/new-owner --no-docker`, with `DATABASE_URL` set as for the web app: stop the agent service before it, and start it again after it.

  ```sh
  scripts/new-owner
  ```

  It asks once. Then the agent stops for a moment (an answer that it writes ends), and Madison forgets its owner with their login or stored key, and logs everybody out. The chats, reports, brain and settings stay. The next person who presses **Log in with Zernio**, or uses an API key, is the owner, as at a new install: do it at once. To use a key in `.env`, put one of the new owner there now, and run `docker compose up -d`. The command ends nothing at Zernio: the old owner removes Madison's access, or the key, in their Zernio account. A backup of before brings the old owner back: after such a restore, run the command again.

**The Zernio key.** With an API key, the key is also how you log in. At the first start, press **Use an API key** and paste it: Madison tries it at Zernio, stores it encrypted, and makes you the one owner. Or put it in `.env` as `ZERNIO_API_KEY`: then you paste that same key on the login page, and Madison compares it with the one in `.env` and calls Zernio only to read a name for you (and, when it knows its owner from a Zernio login, to ask whose key it is). A key in `.env` always wins, and then Settings has no input for one. After a change of `.env`, run `docker compose up -d` again.

- The page asks for the key (or for Zernio) at every login, because the port is open to every program on this computer, the agent's too. The key is the one secret that they do not have. It gives no more power than it already has: with it, anyone can change your ads through Zernio directly.
- Madison never sends the key back to the browser, and never writes it in a log. After five wrong keys in a minute, it answers "too many tries" to wrong keys until the minute is over. Once a key is on file, wrong tries never lock the right key out. After you connected with Zernio, that is true for the key that you logged in with last; another key of yours waits for the minute to end, and **Log in with Zernio** always works. The very first login waits too; with `ZERNIO_API_KEY` in `.env` there is no first login to block.
- There is one owner. A key that Zernio knows does not make a second one: when Madison has a user, or a stored key that it cannot read (you lost `MADISON_SECRET_KEY`), and no key in `.env`, nobody new logs in until you put the key in `.env` as `ZERNIO_API_KEY`, or run `scripts/new-owner` (above).
- The first login decides who the owner is: whoever connects a Zernio account, before you do. Log in at once after the first start. To close this window from the start, put the key in `.env` as `ZERNIO_API_KEY` before you start Madison: then only that key logs in.
- If you keep two keys (a read-only `ZERNIO_API_KEY`, and a read-write `ZERNIO_RULES_API_KEY` for the web app, as `.env.example` says), you log in with `ZERNIO_RULES_API_KEY`, the key that may write. A session then never has more power than the key that you typed, and the read-only key signs nobody in.
- When you replace the key in Settings, Madison logs every other browser out. The one where you changed it stays. A key that you change in `.env` does not end sessions: to end them then, change `BETTER_AUTH_SECRET` in `.env` and run `docker compose up -d`: a new secret logs everyone out.
- The first login can come before yours when Madison starts without you (a server, a restart script). Put `ZERNIO_API_KEY` in `.env` for such a start.
- You cannot remove the key in Settings, because then nobody could log in. You can replace it with another key, or with your Zernio login.

- Without Zernio Madison runs, but no sweep and no routine does. The scheduler's log says so once. The first sweep after you connect it runs at its next time.
- The page tries a pasted key at Zernio and then stores it in Madison's database, encrypted with `MADISON_SECRET_KEY` of `.env`. That is a secret of 64 characters, 0-9 and a-f (`openssl rand -hex 32` makes one). Without it the page cannot store a key.
- Keep a copy of `MADISON_SECRET_KEY`. If you lose or change it, Madison cannot read the stored key any more. Then put the key in `.env` as `ZERNIO_API_KEY`.
- The Rules page lists the ad rules, and you make, change, pause, copy and delete them there, with your Zernio key. A click on a rule opens it as a diagram of what it checks and does. "New rule" opens a side panel with two ways: "Describe it", where you write the rule in your own words and Madison fills in the form for you to check and save, and "Set it up manually". "Edit" opens the same form: the ad account, the level (campaigns, ad sets, ads, keywords, search terms), which campaigns, ad sets and ads by name, conditions, when it checks (also quiet hours), and what it does. A preview of the rule is drawn as you type. A rule that changes ads is always saved paused, and you turn it on after a review of what it would change. It asks you before each change. If you choose **Change ads automatically** and confirm it, that rule changes ads without asking, within the limits that you set in it. While such a rule is on, or when Madison cannot read all rules, **Stop all automatic rules** on the page pauses every rule of that kind at once. A rule with settings that the form does not have (nested groups, top and bottom ranks, notification destinations and more) opens in Zernio: the page has a link to it. Madison's own checks are in the tab "Madison's checks" and open like any rule; if you change or delete one, its check follows (or goes quiet), and `sync-rules --apply` asks before it writes over it. Only the logged-in owner can write; the Zernio key stays on the server.
- A new key replaces the old one, without a restart. The page shows a check mark and never sends the key back.
- The agent never gets the key or the secret. The agent service asks the web app for the key and adds it to the calls that the agent makes to Zernio. This works only with `AGENT_MCP_PROXY=on`, as in the container. An agent service that runs without it needs the key in its own settings.

**Connect Google Ads or Meta Ads.** Each ad platform row, on the set-up page and on the **Ad accounts** page, shows one thing to do. With no login of that platform in Zernio, it has a **Connect** button (**Reconnect** when the login ended). It opens Zernio's own login page, in the same tab, with Zernio's look: it is not white label. When you are done, Zernio sends you back to the same page of Madison, and the row says how it goes. When the login worked, the choice of the ad account opens by itself, with the new ad account in the list. After **Reconnect**, the page looks at the ad account that you chose before, and says that it is connected again, or that it still has the login that ended. When it failed, or you left it before the end, the row says why and has **Try again**. With a login and no ad account chosen, the row has **Choose ad account** and a way to **Connect another account**. Once an ad account is chosen, the row shows it, with **Change ad account**, **Connect another account** and, when the other platform has an ad account too, **Remove** (some of them in its small menu). Your ad platform login is never typed into Madison. Zernio keeps it.

Madison reads the ad accounts that your key reaches. On the **Ad accounts** page you choose the ad account that Madison works on, one for each platform. Madison writes it in `company/madison.yaml` and in the table of ad accounts in `company/CLAUDE.md`, where the agent reads it, and commits both. If it cannot change that table (you removed it, or the file is a link, is not in the git history, or has changes that are not committed), the page says so. New chats use it. Madison changes neither file while `madison.yaml` is a link, is not in the git history, or has changes that are not committed: the page then says why. Say in that table what a result is, for example a paid plan or a lead. The web app and the scheduler use it at once, with no restart. Another ad account starts with the default limits: the limits and competitors of the old one go out of `madison.yaml`, and git keeps them. If `company/` has a remote, Madison takes in its new commits first, and then pushes `main`, with the commits that you have not pushed yet. If you use one platform only, choose an ad account for that platform only.

Only you can choose, in the page. The agent cannot connect an account or change which ad account it works on through Zernio.

### How the connect button works

- The button calls `POST /api/setup/connect` of Madison with `{"platform":"google"|"meta","from":"setup"|"accounts"}` (`from` is optional: `accounts`). Madison answers `{"url","state"}`: `url` is the login link of Zernio, and the page opens it. Only the logged-in owner of a self-hosted Madison can ask, and only from a page of Madison (the `Origin` header is the host of the request, and it is `127.0.0.1`, `localhost` or `[::1]`). The Zernio key stays in the server.
- Madison asks Zernio's API v2: `POST /v2/connections` with `{"platform":"googleads","profileId","redirectUrl"}` for Google Ads, and `{"platform":"metaads","loginMode":"business","profileId","redirectUrl"}` for Meta Ads (Facebook Login for Business: it needs no Facebook account in Zernio). Zernio answers `status: "awaiting_authorization"` and an `authUrl`. The workspace needs the ads add-on, or Zernio refuses and Madison shows its words. `profileId` is the profile of an ad connection of that platform that the key already has, else the default profile.
- `redirectUrl` is where Zernio sends the person after the login. Zernio accepts any absolute `http(s)` address, and adds `connected`, `accountId` and `profileId` (or `error` and `error_message`). Madison gives only its own address: the origin of the request, one of two fixed paths (`/setup` or `/ad-accounts`), and `?connect=<state>`, 128 random bits that Madison made for this one request. A made-up `from`, `redirectUrl` or other field in the request is refused, so the return cannot be an open redirect.
- The page that the person comes back to does not believe the address. It asks `GET /api/setup/connect?state=<state>`, and Madison asks Zernio `GET /v2/connections/{connectionId}` for the state it remembers (`connected`, `failed` with Zernio's message, or not finished). When Zernio refused the login for its billing, the page also passes on two words of the address, `reason` and `can_add_card`. Madison takes only words of a fixed list, and uses them only when Zernio's own answer is `payment_required`. A state that Madison did not make gets one fixed line, with nothing of the address. Madison keeps the states in memory for 3 hours, as Zernio keeps the login (at most 20): after a restart, the person comes back to the same page, which says that the login link is old, and presses **Choose ad account**.

## The company folder

`company/` is a git repository of its own. Madison commits there what it learns and you approve, on the branch `main`. So you can see each change with `git -C company log -p`, and take one back with `git -C company revert --no-edit <commit>`. When you change a file yourself, commit it: a chat sees only what is committed, and Madison does not write over a change that is not. Madison's jobs see a new file before you commit it, but not one that the folder's own `.gitignore` leaves out, or that is closed to other users (the file, or a folder inside `company/` that it is in). A file of the brain (`CLAUDE.md`, `knowledge/`, `assets/`, `skills/`) that git tracks shows, also when it is closed to other users. **Brain > Files** shows you every file that is not hidden. If a learning does not fit on what you committed, the chat says why, and you can discard it there.

`scripts/setup` makes it with one first commit, a second one with your company's name, and no remote, so nothing leaves your computer. If your folder is a git repository already, `scripts/setup` does not touch it, except for the name: it writes that only in an unchanged copy of the example, on `main`, with no remote. A folder that is a repository already:

- **With no remote**, Madison commits to its `main`. The folder must be on that branch.
- **With a remote**, Madison pushes to `main` of `origin`. Its container has no access to a private remote repository, so with Docker that does not work: add no remote, and keep a copy with `scripts/backup`.

## The Claude login

Madison has no login of its own, and its code does not read Claude Code's own login files. Compose passes a login of `.env` to the agent's container only. The login of your subscription is in the folder of Claude Code, which only the agent's container and `madison-claude-login` have. Use one of these:

- **An Anthropic API key (recommended):** `scripts/setup` asks for it first, and writes it in `.env` as `ANTHROPIC_API_KEY`. It works for one person and for a team. Make the key for one workspace in the Anthropic Console: a key for the whole organization does not work in Madison.
- **Your Claude subscription:** for personal use by the one person who runs Madison. Press **Use your Claude subscription** in the panel that asks for a model or in **Settings > Connections**, and log in at Anthropic ([how it works](https://github.com/zernio-dev/madison/blob/main/docs/user/claude-login.md#log-in-with-your-claude-subscription)). When your browser is on another computer than Madison, run `npx @zernio/madison claude-login` there, or `scripts/setup --claude-login` in a clone.
- **A token of your Claude subscription, in `.env`:** for personal use by the one person who runs Madison. `scripts/setup` runs `claude setup-token` for you when [Claude Code](https://code.claude.com/docs/en/setup) is on your computer, and writes the token in `.env` as `CLAUDE_CODE_OAUTH_TOKEN`. To do it by hand, run `claude setup-token`, approve it in the browser, and set the token that it prints there.
- With both in `.env`, the API key wins. A key or a token in the terminal that runs `docker compose` wins over `.env`.
- **An Anthropic API key typed in the page:** with no Claude login in `.env`, the panel that asks for a model and **Settings > Connections** take an Anthropic API key. Madison checks it with Anthropic, stores it encrypted with `MADISON_SECRET_KEY`, and shows a check mark. The agent takes it with no restart. A key or a token in `.env` wins over it. The page never takes a subscription token.
- **Cloud credentials for a team:** make a file `.env.claude` beside `.env`, and run `chmod 600 .env.claude`. Put one of these in it:
  - for Amazon Bedrock: `CLAUDE_CODE_USE_BEDROCK=1`, `AWS_REGION=…`, and `AWS_BEARER_TOKEN_BEDROCK=…` or your AWS access keys.

## The model provider

Madison runs on Claude by default. In **Settings > Connections**, and in the panel that opens at the first chat or review, you choose Claude, OpenAI or Gemini, a model, and the provider's key (in Settings, **Change** in the row of the model has the first two, and the key has its own row), which Madison stores encrypted like the Anthropic key. With OpenAI chosen (in the page, or `MADISON_PROVIDER=codex` in `.env`), everything runs on OpenAI through Codex; with Gemini, everything runs on Gemini (chats, titles, the start check, jobs and rule drafts). On each, a job only reads: no file write and no web fetch. Then no Claude login or Claude Code is needed for new work (a chat that started on Claude stays on Claude). The page can start OpenAI or Gemini only with the MCP proxy on (`AGENT_MCP_PROXY=on` and `AGENT_USER`, as in the container); without it, the page shows them turned off and says why. After a change to `.env`, run `docker compose up -d`. On Codex, an OpenAI key, or an endpoint and its key, typed in the page is used. `MADISON_PROVIDER` (`claude`, `codex` for OpenAI, or `gemini`), `OPENAI_API_KEY`, `OPENAI_BASE_URL`, `CODEX_MODEL` and `GEMINI_API_KEY` in `.env` win over the page. A subscription sign-in (Claude or ChatGPT) is for one person; a team or a company uses an API key. `docs/user/model-providers.md` has the steps and the terms.

## Every day

| to                                          | run                                                                                                                                                                                                                                                                                                                  |
| ------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| see what happens                            | `docker compose logs -f`                                                                                                                                                                                                                                                                                             |
| use a changed file of `company/`            | `git -C company add -A && git -C company commit -m "My changes"`. Changed ad accounts in `madison.yaml` need no restart. For any other setting in it, then also `docker compose restart web scheduler agent`.                                                                                                        |
| use a changed `.env` or `.env.claude`       | `docker compose up -d --wait`                                                                                                                                                                                                                                                                                        |
| use a changed `MADISON_UID`                 | back up first: `scripts/backup`. Then `scripts/setup --no-start`, which adds the line for a [build from source](#build-from-source), `docker compose down`, `docker volume rm madison_data` (this deletes the agent's copy of the chats), `docker compose up -d --build --wait`, and `scripts/restore` with the file |
| back up                                     | `scripts/backup` ([`backup.md`](backup.md))                                                                                                                                                                                                                                                                          |
| get a new version                           | see [Update](#update)                                                                                                                                                                                                                                                                                                |
| stop                                        | `docker compose down`                                                                                                                                                                                                                                                                                                |
| start again                                 | `docker compose up -d --wait`. After a restart of the computer, Madison starts by itself as soon as Docker runs                                                                                                                                                                                                      |
| give Madison to another owner               | `scripts/new-owner` ("Another person takes over", above)                                                                                                                                                                                                                                                             |
| stop, and delete the database and the chats | back up first, then `docker compose down -v`. The volumes are shared by every clone of Madison on this computer, so this deletes the data of all of them                                                                                                                                                             |

## Update

A release is a version, such as 0.1.10. [The list of releases](https://github.com/zernio-dev/madison/releases) says what changed.

**Madison tells you.** When there is a newer release, the side menu has the button **Update to** with its number. It opens the command for your install, which you copy and run in a terminal, or this guide when the computer has no Node.js: Madison never updates by itself. For this, Madison asks `https://github.com/zernio-dev/madison/releases/latest` for the number of the newest release, at most once in 24 hours, and only while you have a page of Madison open. The request has no version, no id, no cookie and no other data of your install: only the name `Madison`, and the same general headers as every program that uses this kind of request. GitHub sees the internet address of your computer, as when you install or update. When GitHub cannot be reached, nothing happens. To turn it off, go to **Settings > Check for new versions**: then Madison asks nothing. A clone of another repository, such as your own copy, gets its new versions from there: then Madison asks nothing, and Settings has no such switch.

**Installed with `npx` or `curl`:** run `npx @zernio/madison@latest update` (with `--dir <folder>` when Madison is not in `~/madison`). It needs Node.js 20 or later: when you installed with `curl` and have no Node, [install Node](https://nodejs.org/en/download) first. It backs up first, and prints the name of the backup. Keep that name: [Go back](#go-back) needs it.

**In a clone:** run `scripts/update` in Madison's folder. It works on a release and on `main`, and it needs Docker and `curl`:

1. It checks that this is a clone of `zernio-dev/madison` with no changed files of Madison, and that there is a newer release. `.env` and `company/` are yours, and do not count as changed.
2. It backs up, with `scripts/backup`. When that fails, it stops there.
3. It gets the files of the newest release (on `main`: `git pull`), and starts it with `scripts/setup`.

When step 3 fails, it says how things are. If the files are still the old ones, there is nothing to undo. If git stopped half way, it prints the command that gets the old files back. If `scripts/setup` fails, it prints the commands of [Go back](#go-back), with your version and the name of the backup. It does not go back by itself.

**In a clone by hand,** when it has no `scripts/update` yet (0.1.8 and older), or when you work on another branch:

1. Back up. An update can change the database, and there is no way back without a backup:

   ```sh
   scripts/backup && git describe --tags --always
   ```

   Go on only when it gives no error. Write down the file, and the last line: that is the version you run now. [`backup.md`](backup.md) says what is in the file.

2. Get the files of the new release, and start it. On `main`, use `git pull` in place of `git checkout v0.1.10`:

   ```sh
   git fetch --tags && git checkout v0.1.10 &&
     scripts/setup
   ```

   `scripts/setup` adds what the new version needs in `.env`, changes nothing that is there, and starts the new version (it builds the images in a [build from source](#build-from-source)).

**Names.** The containers are `madison-web`, `madison-scheduler`, `madison-agent`, `madison-postgres`, `madison-claude-code` and `madison-claude-login`, and the images are `ghcr.io/zernio-dev/madison-web` (the web app and the scheduler) and `ghcr.io/zernio-dev/madison-agent`. An older install had containers with a `-1` at the end, such as `madison-web-1`: `docker compose up -d --wait` replaces them with the new names. **Your data stays.** The volumes keep their old names (`madison_postgres`, `madison_data`, `madison_claude-code` and `madison_claude-agent-sdk`), and `compose.yaml` now says those names. A container name is taken once on a computer, so a second Madison on it needs another project name (`name:` at the top of its `compose.yaml`), other `container_name` and volume `name` lines, and other ports. If you ever started Madison with another project name (`-p` or `COMPOSE_PROJECT_NAME`), your data is in volumes of that name: copy them to the new names before you update, or ask for help.

`compose.yaml` names the version of its images, so the files and the images change together. `MADISON_VERSION` in `.env` would win over it: do not set it, or the two can be of different versions.

**When the database changes.** The scheduler brings the database to the new version each time it starts, before it does anything else. The web app waits for that. There is nothing to run by hand. When a change fails, the scheduler stops, the web app does not start, and `docker compose logs scheduler` has the reason.

**Claude Code** has a fixed version in each release. The service `claude-code` gets the new one when it changed, and checks it against a checksum in the image. When nothing changed, the start needs no network.

### An earlier Madison on this computer

The volumes have fixed names, so every clone of Madison on one computer uses the same ones. A new clone next to an earlier install (a test, an older version) therefore finds its data.

**In the browser** (the one command, or `scripts/setup --web`): setup finds the folder of the earlier Madison from its containers, copies its `.env` and its company folder as **k** below does, and starts Madison with the data. Nothing is deleted. The first page says that it kept the data, and offers **Start fresh**: a window says what goes, and you type `delete`. When [rules in Zernio](#madison-in-your-zernio-account) change ads without asking, the window says how many. Madison turns them off first, or you choose to keep them running. When one of them stays on, the window names it, and nothing is deleted. When Madison cannot read the rules, or its key can only read, you can go on only after you choose to keep them running. Then setup, which waits in the terminal, deletes the volumes as **d** below does and starts Madison again, empty. Only the logged-in owner can choose, and only while setup waits: setup reads the choice from the web app on this computer with a key that it makes for this one run and then removes. When setup does not wait (you pressed Ctrl-C, or there is no terminal), the page says the data stays, and shows `scripts/setup --fresh`. When setup cannot find that folder, it asks in the terminal as below; with no terminal, it stops and deletes nothing.

**In the terminal:** when `.env` of the new clone has no `MADISON_POSTGRES_PASSWORD`, `scripts/setup` stops and asks:

```text
Found data from an earlier Madison on this computer.
Keep it (you need its .env and its company folder) or delete it and start fresh? [k/d]
```

- **k** keeps it. Setup asks for the folder of that Madison (you can drag the folder into the terminal), and copies its `.env` and its company folder here, with the git history. You edit no file. In a script, or to skip the question, run `scripts/setup --from <that folder>` (it works with `--yes` too). The new clone keeps its own lines for the images, and gets the password of the database, the secret key that opens the stored Zernio key, and the other settings of the old `.env`. The data needs that company folder: every row carries the `workspace.id` of its `madison.yaml`, and with a new company folder Madison shows none of it (the sign-in page then says that the data is of another company folder). When the old `.env` names a company folder by a full path (`MADISON_COMPANY_DIR`), that folder stays where it is, and the new clone uses it there. It also copies the old `.env.claude` (the Claude login of a team) when the new clone has none, and it keeps the settings of the new `.env` that the old one does not have. Setup changes nothing in the old folder. A database that started without a password has the password `madison`: if the old `.env` has no `MADISON_POSTGRES_PASSWORD`, write `MADISON_POSTGRES_PASSWORD=madison` in the old `.env`, and run setup again. Note that `docker compose up` in the new clone replaces the containers of the earlier one, because every clone has the project name `madison`.
- **d** deletes it. Setup first asks about [the rules in Zernio](#madison-in-your-zernio-account) that change ads without asking, because they go on. Then it lists the volumes and asks you to type `delete`. Then it stops and removes all containers of the project `madison` (`docker compose down --remove-orphans`), also those of another clone that runs, and deletes those four volumes, by their names in `compose.yaml`: the chats and their files, the Claude Code files, and the database last. No other volume, image or container is touched. If a container still uses a volume, or Docker cannot delete one, setup stops and says which. Back up first if you may want the data (`scripts/backup`, in the clone that runs it): there is no way back.

`scripts/setup --fresh` asks the same **d** question at once, also when the data was kept before. `scripts/setup --yes`, or a run with no terminal, never deletes: it stops with the same reason. To run two Madisons at the same time, see **Names** above.

### Go back

The database does not go back by itself, and an older version may not work with a newer database. So put the backup back too. This replaces everything that happened after the backup: the chats, the findings and the company folder. The company folder of now stays beside the new one, as `company.before-restore-<date>`. Do it in Madison's folder.

**In a clone:** in the first two lines, write the file and the version that you wrote down:

```sh
backup=backups/madison-2026-01-31-180000.tar.gz
version=v0.1.0
test -s "$backup" && git checkout "$version" &&
  docker compose down &&
  docker compose create --build &&
  scripts/restore "$backup" &&
  docker compose up -d --wait &&
  echo "Madison is back at $version."
```

**Installed with `npx` or `curl`:** write the name of the backup in the first line. The backup knows its version:

```sh
backup=backups/madison-2026-01-31-180000.tar.gz
version=$(tar -xzOf "$backup" manifest.json | sed -n 's/.*"madison": "\([0-9.]*\)".*/\1/p')
test -n "$version" &&
  curl -fsSL -o madison-old.tar.gz "https://github.com/zernio-dev/madison/releases/download/v$version/madison-$version.tar.gz" &&
  docker compose down &&
  tar -xzf madison-old.tar.gz --strip-components=1 &&
  echo "$version" > .madison-release &&
  docker compose create &&
  scripts/restore "$backup" &&
  docker compose up -d --wait &&
  rm madison-old.tar.gz &&
  echo "Madison is back at $version."
```

It is done only when it says that Madison is back. It stops at the first error, and also when the backup is not there or is empty. `scripts/restore` asks before it changes anything, and refuses a backup from a newer version.

**When it stops before that,** Madison can be off. Read what it said, and take the first of these that is true:

1. **It said `The backup is back`.** The data is that of the backup, and only the start failed. Look at `docker compose logs`, then run `docker compose up -d --wait`.
2. **There is a file `backups/.half-way`** (it is hidden: `ls backups/.half-way` shows it). A restore stopped half way, now or in an earlier try, so the data is partly old and partly new. Do not start any version. Run the same commands again, with a good backup, until it says `The backup is back`.
3. **Anything else.** Your data of now is still there. Do not start the older version: it would use the newer database. Correct what it said and run the same commands again. Or go back to the new version. In a clone: `git checkout` of it, `scripts/setup`, and `docker compose up -d --build --wait`. Installed with `npx` or `curl`: run the lines with `curl`, `tar` and `echo "$version"` again, with the number of the new version in `version=`, and then `docker compose up -d --wait`.

If you use `main`, the version is a commit, and `git checkout main` goes to the newest code again. If that older version has no file `compose.build.yaml`, delete the line `COMPOSE_FILE` from `.env` first: it always builds its images.

A version before 0.1.9 has no `scripts/update`. After you go back to one, Madison can still show that command: use the steps under "In a clone by hand" of [Update](#update).

## Build from source

`compose.build.yaml` builds the images from this folder, in place of the published ones. This line in `.env` turns it on. `scripts/setup` writes it when your clone is not a release:

```ini
COMPOSE_FILE=compose.yaml:compose.build.yaml
```

On Windows without WSL, add the line `COMPOSE_PATH_SEPARATOR=:` too. Then every `docker compose` command on this page uses both files. Without the line, the next command would go back to the published images. Start it. The first time takes some minutes:

```sh
docker compose up -d --build --wait
```

To use the published images again, check out a release and delete the line.

The steps of [Update](#update) are the same.

## The agent's commands

The agent runs shell commands, and a text that it reads can try to misuse that. So in its container, three Linux users share the work:

| user     | runs                       | has                                                                  |
| -------- | -------------------------- | -------------------------------------------------------------------- |
| `node`   | the service                | every key, the data, the company folder                              |
| `claude` | Claude Code                | the Claude login, and keys that work only at the service's MCP proxy |
| `agent`  | every command of the agent | no key                                                               |

So a command of the agent cannot:

- read the Claude login, the Zernio key or another key;
- call Zernio or another MCP server itself. Claude Code calls them through the service, which checks each call;
- open the company folder or its `.git`. The agent works on a copy of the company's knowledge in each chat, and the service commits what you approve;
- change the settings of Claude Code.

The service checks this each time it starts, and stops when one of these is open.

**Without the containers, there is no such wall, unless you set up a separate user on a Linux server.** Without that user, the agent's commands run as your user, and can read what you can read, the keys of Madison included. Madison refuses some commands by their text, but another command can get around that check. Read [`agent-user.md`](agent-user.md) before you install it that way.

What stays open:

- The agent's commands can use the internet, and can reach the network that this computer is in: other computers there, and on a cloud server its metadata address. They can read the company's knowledge, and read and change the files of every chat. So they could send those to someone, and you must read a change before you approve it. Keep passwords and customers' data out of the company's knowledge.
- A scheduled routine, which nobody watches, runs no commands and writes no files: it gives its answer, and to keep what it learned you ask in its chat. A hook in `.claude/` or in a skill (a command that Claude Code starts by itself) does not run in it either, and in the containers it does not run in a chat. An install without Docker has no separate user for the agent's commands, unless you set one up ([`agent-user.md`](agent-user.md)). Without it, a scheduled routine is not protected from settings that an earlier chat changed, so use the containers for routines. Its page tools, and the Zernio reads and prepared ad changes that carry a web address, open only the sites that its text names (the whole site, also when it names one page: on a site that many people share, such as a file host, that is everybody's pages) and the website that you typed in the set-up (without one, name it in the routine). With `MADISON_SHELL_IN_ROUTINES=true` in `.env`, on Claude, it runs commands and edits files as a chat does: then a text from outside that the routine reads, such as a search term or a web page, can try to make it send the company's knowledge out, and nobody is there to see it. It can still search the web.
- The wall is the Linux user, in one container. A bug in Linux or in `sudo` could open it. Use a Claude login and a Zernio key that you can revoke.

## What to know

- **Do not publish the port on another address, and do not put a public tunnel or a proxy in front of it.** The login is made for one person on this computer, and it works only at `http://127.0.0.1` or `http://localhost`.
- **Madison on a server.** Open it from your own computer with an SSH tunnel: run `ssh -L 3000:127.0.0.1:3000 <user>@<server>`, keep it open, and go to <http://127.0.0.1:3000>. Use the same port on both sides. **Log in with Zernio** and the API key both work there.
- **A chat or a routine that you delete** stays in **Deleted** for 30 days, and you can restore it there. **Delete forever** removes it at once, and after the 30 days Madison does that by itself. A chat goes with its files, its reports and its staged edits. What you published to the company folder stays, and so do a backup that you made before and an ad change that waits in Zernio. Confirmed ad changes that Madison did not send yet are not sent. Without Docker, a chat that ran on Codex needs Codex for this: if you uninstalled it, install it again and press **Delete forever** again. Madison keeps those chats in the folder `codex` of its data folder: it and the folders in it must be real folders that Madison can read, not links, or the chat stays in **Deleted**. Codex's own database can keep old bytes of a deleted chat until it uses that space again.
- If Madison goes through an HTTP proxy, use only a proxy that you trust, and do not put a password in the address of the company folder's git remote.
- `MADISON_POSTGRES_PASSWORD` counts at the first start only. To change it later, change it in Postgres too.
- The database is in another network than the agent, because with it the agent could approve its own ad changes. With Docker Desktop (Mac, Windows), a container can reach the ports of the computer. There only `MADISON_POSTGRES_PASSWORD` keeps the agent out, so never leave it at its default.
- Keep the lines `cap_drop` and `cap_add` of the agent in `compose.yaml`, and the volume on `/data`. Without them the container does not start.
- The "Run the hourly / daily / weekly checks now" buttons in the web app ask the scheduler to sweep now, through its route `POST /sweep`. That route is on the compose network only (no port on your computer), and it answers to `CRON_SECRET` of `.env`, which `scripts/setup` makes. The agent does not get it. `CRON_SECRET` must have at least 32 characters. Without it the button says that no check can start by hand, with an error id. The log of the web app has the reason on the line with that id. The sweeps also run on the schedules in `madison.yaml`.
- A question that waits for an answer keeps one of the three places for chats and jobs that run at the same time, until someone answers it or presses Stop. After 24 hours it closes by itself. When another chat or a job waits for a place, it closes after 30 minutes. Then write a new message to go on.

Without containers for Madison itself: `MADISON_POSTGRES_PASSWORD=madison docker compose up -d --wait postgres`, then `pnpm install` and `pnpm start` runs the scheduler only (`apps/scheduler/README.md`).
