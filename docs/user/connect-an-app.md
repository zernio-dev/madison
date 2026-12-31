# Connect another program to Madison

A program that speaks MCP, for example Claude Code, can ask your self-hosted Madison questions and give her work. It uses a key that you make. This is off until you turn it on. (For the other way round, tools that Madison uses, see [your own MCP servers](mcp-servers.md).)

## Turn it on

1. Put `MADISON_MCP_ADDRESS=true` in `.env`, and run `docker compose up -d`.
2. Open **Settings**. Under **Connect an app**, press **New key**.
3. Give the key a name, for example the name of the program, and press **Create key**.
4. Copy what you need. Madison shows the key only this one time.
   - For Claude Code, copy the **Command for Claude Code** and run it in a terminal.
   - For another program, copy the **Address** and the **Key**. The address is the one of your Madison with `/mcp` at the end, for example `http://127.0.0.1:3000/mcp`. The program sends the key as `Authorization: Bearer <key>`.
5. Press **Done**.

The command has the key in it as plain text. Your terminal can keep it in its history, and Claude Code keeps it in its settings. Do not share the command.

The address answers only on the computer that Madison runs on. When Madison is on a server, use the [SSH tunnel](self-hosting.md#what-to-know) that you open her page with.

You can have up to 20 keys. Make one for each program, so that you can remove one and keep the others.

## What a key may do

A key acts as the person who made it. Whoever has the key can read what that person can read here: the chats, the brain, the open problems, the reports, the rules and the ad changes that wait. So keep it as you keep a password.

| Tool              | What it does                                                          |
| ----------------- | --------------------------------------------------------------------- |
| `ask_madison`     | Asks Madison a question or gives her work, in a chat that you see too |
| `read_answer`     | Reads the answer, and waits for one that is not ready                 |
| `list_chats`      | Lists the last chats                                                  |
| `read_brain`      | Reads what Madison knows about your company                           |
| `list_problems`   | Lists the problems that are open now                                  |
| `read_reports`    | Reads the reports of the last month                                   |
| `list_rules`      | Lists your rules                                                      |
| `list_ad_changes` | Lists the ad changes that Madison prepared, and how they stand        |

Madison can prepare an ad change for the program. No tool confirms, applies or undoes one, answers a card, or changes a rule, a setting or a file. The program gets a link to the chat, and you decide there.

Each question is work for your model, and costs what a message in the chat costs. A key can ask 30 questions an hour and send 120 requests a minute, 4 at the same time.

A long answer is not lost: `ask_madison` waits up to 45 seconds, and the program can then wait again with `read_answer`. The answer is also in the chat.

What the program reads goes to the company of its model. Connect only a program that you trust with it.

## What a chat of a program cannot do

You can read a chat that a program started, and write in it. It has these limits, also for your own messages:

- It runs no commands, and changes no file. It opens only the brain and the files of the chat itself.
- It opens no web page and does no web search. So Madison cannot prepare a new ad there that has a link or a picture.
- It starts no other chat, and makes or edits no routine.
- Each call to one of your own MCP servers waits for you, also when its rule is **Allow**.

For such work, start a chat of your own in Madison. A program can read that chat, but it cannot write in it.

## Turn it off

- In **Settings**, under **Connect an app**, press **Remove** next to the key. The program with this key cannot use Madison any more. Its chats stay. In Claude Code, `claude mcp remove madison` takes Madison out of its list.
- A key also ends when its person may not use Madison any more, when you replace the key or the login that you sign in with, and with `scripts/new-owner`. A backup does not have the keys: after a restore, make new ones.
- To turn all of it off, take `MADISON_MCP_ADDRESS` out of `.env`, and run `docker compose up -d`. This keeps the keys, and they work again when you turn it on. To delete them, press **Remove** first.
