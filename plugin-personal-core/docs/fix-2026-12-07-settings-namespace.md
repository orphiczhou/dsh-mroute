# 修复记录：设置页「没有暴露 personal-core 配置命名空间」

日期：2026-12-07。症状：DSH 设置页「参谋长」分区显示
「宿主没有暴露 personal-core 配置命名空间：插件可能未启用，或当前 DSH 构建不支持在设置页编辑。」

## 根因（源码证据）

`@deepseek-ai/dsh-settings` 的 `describe()` 只收录 `volatileForm(schema) !== undefined` 的插件条目
（`app.asar/dsh/node_modules/@deepseek-ai/dsh-settings/lib/index.js:413-419`）。
`volatileForm()`（同文件 122-131）在根 schema 无 `meta.volatile` 时，只递归对象字段；
**一个 volatile 字段都没有的 Config 返回 `undefined`**，该插件就不会出现在命名空间列表。

personal-core 的 Config 原来全部是普通字段，所以宿主设置面看不到它；插件本身已启用，工具也正常。
不是 DSH 构建不支持，也不是 `describe()` 入口错误。

## 修法

`lib/config-schema.js` 给六个设置页字段加 `.volatile()`：
`assistant_workspace`、`auto_create_assistant_workspace`、`identity_scope`、
`memory_boot_chars`、`max_recall`、`ui_always_on_top`；
`ui_enabled`/`ui_width`/`ui_height` 保持普通字段。

volatile 字段读出来是访问器（`.get()`），新增 `lib/config-value.js` 的
`readConfigValue(value)`，把全部配置读取改走它；否则宿主传访问器时字符串/数值比较会失效。

## 验证

- `npm run check` 通过；`npm run selfcheck` **58/58**（含新增 `schema.test.mjs` 两条：
  volatile 标记、访问器解包）。
- 只读子会话调用临时诊断工具读 `settings.describe()`：`has_personal_core:true`，共 30 个命名空间，
  `personal-core` 在列表中；证明宿主已收录。
- 设置页需要**关闭再打开**（或刷新页面）才会重新拉取命名空间；已打开的旧页面不会自动重取。

## 备注

临时诊断工具 `assistant_debug_settings` 已在验证后删除；未留在发布代码里。
