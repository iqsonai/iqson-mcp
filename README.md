<p align="center">
  <a href="https://iqson.ai"><img src="https://iqson.ai/icon.png" alt="IQ Son" width="96" height="96"></a>
</p>

# IQ Son MCP server

Use [IQ Son](https://iqson.ai) from any MCP client: Claude Desktop, Claude Code, Cursor, Windsurf, VS Code, Zed and
others. Your assistant can ask an IQ Son model for a second opinion, hand a whole coding task to the IQ Son Coder
agent, make an image, and check your wallet.

[![Indexed on TensorBlock MCP Index](https://mcp-index.tensorblock.co/v1/servers/github-iqsonai-iqson-mcp-d7d8a4cb/badge.svg)](https://www.tensorblock.co/mcp/servers/github-iqsonai-iqson-mcp-d7d8a4cb)

[![iqsonai/iqson-mcp MCP server](https://glama.ai/mcp/servers/iqsonai/iqson-mcp/badges/score.svg)](https://glama.ai/mcp/servers/iqsonai/iqson-mcp)

On the [Glama listing](https://glama.ai/mcp/servers/iqsonai/iqson-mcp) you can browse the tools, see the quality score and try the server online before installing it.

## Tools

| Tool | What it does |
| --- | --- |
| `iqson_ask` | Sends a prompt to an IQ Son model and returns the answer. |
| `iqson_code_task` | Gives a coding task to the IQ Son Coder agent in a project folder. The agent edits files and runs commands there on its own, then reports. With `plan_only` it only reads and answers with a plan. |
| `iqson_models` | Lists the models your key can use, with prices. |
| `iqson_wallet` | Shows your wallet balance and free coding allowance. |
| `iqson_image` | Makes one picture from a description (optionally saves it to a file). |

## Set up

1. Open <https://iqson.ai/developer> and press **Create coding key**. Copy the key (it starts with `iq-`).
2. Add the server to your MCP client. You need Node.js 18.17 or newer.

**Claude Code**

```
claude mcp add iqson --env IQSON_API_KEY=iq-your-key -- npx -y iqson-mcp
```

**Claude Desktop, Cursor, Windsurf** (and other clients with an `mcpServers` file)

```json
{
  "mcpServers": {
    "iqson": {
      "command": "npx",
      "args": ["-y", "iqson-mcp"],
      "env": { "IQSON_API_KEY": "iq-your-key" }
    }
  }
}
```

**VS Code** (`.vscode/mcp.json`)

```json
{
  "servers": {
    "iqson": {
      "command": "npx",
      "args": ["-y", "iqson-mcp"],
      "env": { "IQSON_API_KEY": "iq-your-key" }
    }
  }
}
```

If you already use the IQ Son terminal tool (`npm install -g iqson-coder`) and signed in there, the server finds
that key by itself and `IQSON_API_KEY` can be left out.

## Good to know

- Every request is paid from your own IQ Son wallet. `iqson_wallet` shows the balance; top it up on
  <https://iqson.ai/wallet>.
- `iqson_ask` sends only the text your assistant passes to it. `iqson_code_task` sends the task and the parts of
  the project the agent reads to iqson.ai. [Privacy policy](https://iqson.ai/en/privacy) ·
  [Terms of use](https://iqson.ai/en/terms)
- `iqson_code_task` changes files and runs commands in the folder you give it without asking again. Your MCP client
  asks you before each tool call; use `plan_only` when you only want a plan. A task is stopped after 20 minutes
  (`IQSON_TASK_TIMEOUT_MS` changes that).
- `iqson_image` never overwrites an existing file.

## Settings

| Variable | Meaning |
| --- | --- |
| `IQSON_API_KEY` | Your IQ Son key. |
| `IQSON_TASK_TIMEOUT_MS` | Longest time for one coding task, in milliseconds. Default 1200000. |
| `IQSON_CLI` | Path to another copy of the IQ Son terminal tool's `dist/cli.js`. Rarely needed. |

## Licence

MIT
