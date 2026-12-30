# Your own MCP servers

An MCP server gives an agent more tools, for example to read your own database or your ticket system. You can connect yours to a self-hosted Madison, and she can use its tools in a chat. This is experimental, and off until you turn it on.

## Turn it on

1. Put `MADISON_CUSTOM_MCP=true` in `.env`, and run `docker compose up -d`. It needs the MCP proxy (the container has it on).
2. In the message box of a chat, press the button with the plug, then **Add MCP server**. In **Settings**, **Add server** under **MCP servers** does the same.
3. Enter a name and the address, and the key if the server has one. Madison sends the key as `Authorization: Bearer`. For another kind of key, add the header by its name. A sign-in in the browser (OAuth) does not work yet.
4. For a server on your own network, turn on **On my own network**. Other servers need an `https` address. In Docker, `localhost` is Madison's own container and not your computer. A server that runs only as a command (stdio) does not work.
5. Press **Connect**. Madison asks the server for its tools, and shows them. She can use them from your next message on.

For example, the server of the Astro docs has the address `https://mcp.docs.astro.build/mcp` and needs no key.

You can add up to 10 servers. Madison makes at most 20 calls to them in one turn of a chat, and 200 in one day (UTC).

## What Madison may do with a tool

Each tool has a rule, and you can change it:

- **Ask** is the rule of each new tool. A card in the chat asks you before each call.
- **Allow** runs the tool with no card. When another of your servers already answered in the same chat, the card comes all the same.
- **Off** refuses the tool.

**Check again** reads the list of tools again. When a tool changed, its rule goes from **Allow** back to **Ask**.

Reports, checks and scheduled routines cannot use these tools. Only a chat can.

The button in the message box shows how many servers are on. An error sign on it means that the last check of a server did not work. Press the line under that server to see why.

## What goes where

Madison sends the server what a call needs: the name of the tool and its input, which can have data of the chat. Its answer goes to the model provider of that chat, and stays in the chat. Connect only a server that you trust.

Madison keeps the address and the key encrypted in her database. Settings shows only the name of the host, never the key, and the model gets neither the address nor the key.

## Turn it off

- The switch of a server stops its calls in all chats and keeps its settings. It is in the message box and in Settings. **Remove server** deletes its key and its rules.
- When the message box or Settings says that the agent did not take a change, press **Try again** there.
- What the tools answered stays in the chats, and in an old chat the model can still see the names and descriptions of the tools. Start a new chat after you remove a server.
- To turn all of it off, take `MADISON_CUSTOM_MCP` out of `.env`, and run `docker compose up -d`. This keeps your servers and their keys. To delete them, press **Remove server** first.
