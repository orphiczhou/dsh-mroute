# NOTICE

本包（`@local/lark-kb-mcp`）是本地包装插件，不复制上游代码。

它导入并复用以下宿主包：

- `@deepseek-ai/dsh-mcp-client`（DeepSeek Harness 自带，随宿主分发，未随本包再分发）。

包装目的：让 `dsh-mcp-client` 在一个显式注入 `credentials` 服务的插件上下文中启动，从而支持 `${credential:...}` 模板。上游 `dsh-mcp-client` 的 `inject` 仅含 `tools`，在独立 insert 场景下 `ctx.get("credentials")` 可能不可见。

本包只包含 `lib/index.js` 与 `cordis.patch.yml`，无第三方源码。
