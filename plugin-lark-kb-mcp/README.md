# lark-kb-mcp

`@local/lark-kb-mcp` — a tiny DSH plugin wrapper that mounts the host's
`@deepseek-ai/dsh-mcp-client` inside a plugin context that explicitly injects
the `credentials` service, so a Lark/Feishu knowledge-base MCP server
(`@larksuiteoapi/lark-mcp`) can be started with `${credential:...}` template
values resolved from the DSH credentials domain.

It ships no upstream code: it imports `@deepseek-ai/dsh-mcp-client` (distributed
with the DSH host) and re-exports its `Config`, then applies it with your
config. See `NOTICE.md` for provenance.

## Why a wrapper

`@deepseek-ai/dsh-mcp-client`'s own `inject` list only contains `tools`. When it
is inserted as a standalone plugin entry, `ctx.get("credentials")` may not be
visible to it, and `${credential:DSH_FEISHU_APP_ID}`-style templates in the MCP
server `env` would not resolve. This wrapper declares
`inject: ['tools', 'credentials']` and mounts the MCP client inside that
context, which makes credential templates work for the Lark MCP server.

## What you get

Once enabled, DSH sessions can call the Lark/Feishu tools exposed by the
bundled `cordis.patch.yml` configuration, e.g.:

- Bitable (multi-dimensional tables): create/patch/delete apps and tables,
  list fields, create/update/search/batch-create records
- Docs: `docx.builtin.import`, `docx.v1.document.rawContent`
- Drive: add permission members
- Wiki: list nodes of a knowledge space

Tool scope, language and token mode are controlled by the lark-mcp CLI flags
(`-t`, `-l zh`, `-c snake`, `--token-mode tenant_access_token`) in the patch.

## Requirements

1. DSH (DeepSeek Harness) with `@deepseek-ai/dsh-mcp-client` available.
2. Node.js and the official Feishu/Lark MCP server installed locally, e.g.:
   `npm install -g @larksuiteoapi/lark-mcp` (or any local install path).
3. A Feishu/Lark custom app with `APP_ID` / `APP_SECRET` and the scopes needed
   by the enabled tools.
4. Those secrets registered in the DSH credentials domain as
   `DSH_FEISHU_APP_ID` and `DSH_FEISHU_APP_SECRET` (environment / credential
   store — the plugin reads them via `${credential:...}` templates; nothing is
   hard-coded in the browser layer).

## Configuration

The plugin re-uses `McpClient.Config`, configured through the `config:` block of
the `- insert:` entry in `cordis.patch.yml`. Key fields:

| Field | Meaning |
|---|---|
| `serverName` | MCP server label shown in DSH (`lark-kb`) |
| `transport` | `stdio` in this setup |
| `command` / `args` | Absolute path to your `node` executable and to `lark-mcp`'s `dist/cli.js`, plus the lark-mcp CLI flags (`mcp -t <tools> -l zh -c snake --token-mode tenant_access_token`) |
| `env` | `APP_ID` / `APP_SECRET` via `${credential:...}`, `LARK_DOMAIN` (`https://open.feishu.cn` for Feishu; use the Lark domain for international tenants) |
| `expandTemplates` | Must be `true` for `${credential:...}` to resolve |
| `toolCallTimeoutMs` | Per-call timeout (60000 by default here) |
| `failOnStartupError` | `false` — the host still boots if Lark is not configured yet |
| `reconnect` | Exponential-backoff auto-reconnect (500ms → 30s, max 10 attempts) |

> **Note:** the bundled `cordis.patch.yml` contains the original author's
> machine-specific absolute paths (`C:\Program Files\nodejs\node.exe`, the
> local `lark-mcp` install path). After installing this plugin, edit `command`
> and `args` to point at your own Node.js and `@larksuiteoapi/lark-mcp`
> installation before enabling it. With `failOnStartupError: false` a wrong
> path simply leaves the server idle instead of breaking startup.

## Enabling

Install the plugin (source install from this repo subdirectory, or a link
install), then add/keep the `- insert:` block from `cordis.patch.yml` in your
DSH profile so the entry `id: lark-kb-wrapper` /
`name: '@local/lark-kb-mcp'` is loaded. Configure the credentials, adjust the
paths, restart DSH, and check the MCP client's server list for `lark-kb`.

## 中文说明

本包是一个「让 dsh-mcp-client 在注入了 credentials 服务的上下文中启动」的薄包装，
用于把官方 `@larksuiteoapi/lark-mcp`（stdio）挂进 DSH，提供飞书多维表格（bitable）、
云文档（docx）、云文档权限、知识库（wiki）等工具。凭据通过
`${credential:DSH_FEISHU_APP_ID/SECRET}` 从 DSH 凭据域读取，不写死。启用前请把
`cordis.patch.yml` 里的 node 与 lark-mcp 绝对路径改成你自己机器的路径，并在 DSH
凭据域里登记你的飞书应用 APP_ID / APP_SECRET。

## License

MIT — see `LICENSE`. Wrapper only; `@deepseek-ai/dsh-mcp-client` remains under
its own terms, distributed with the DSH host.
