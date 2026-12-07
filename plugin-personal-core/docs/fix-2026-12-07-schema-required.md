# 修复报告：personal-core tools schema 布尔 required（智谱端点 400/code 1210）

- 日期：2026-12-07
- 执行者：fix-personal-core（Lead 派发，任务书：schema 兼容性修复，6 处布尔雷）
- 状态：完成

## 1. 背景与口径

宿主每个模型请求携带全部已启用工具的 schema。智谱 coding 端点（glm-5.4 / glm-5.3-flash）对 tools schema 严格校验：**属性对象内出现布尔型 `required: true`（OpenAPI 写法）→ 整个请求 400 / code 1210**。数组形态（嵌套对象 schema 里的 `required: [...]`）是标准 JSON Schema，实测通过，未动。

修复口径（任务书冻结）：每处 =「删属性内布尔 `required: true`」+「同一 `parameters` 对象顶层补 `required: [...]` 数组」两步都做（必填语义原全由布尔承担，只删会丢必填约束）。除这 6 处外不改任何其他代码/逻辑/工具定义（ma_*、数组形态 required 均合法，与本修复无关）。

## 2. 改动表（文件:行号，行号为改后位置）

| # | 文件 | 属性（原行号，布尔） | 改动 | 顶层 required（新行号） |
|---|---|---|---|---|
| 1 | `lib\tools\goal.js` | `action`（原 L18） | 删 `required: true` | `required: ['action']`（L23） |
| 2 | `lib\tools\project.js` | `action`（原 L26） | 删 `required: true` | `required: ['action']`（L35） |
| 3 | `lib\tools\memory.js` | `text`（原 L39，assistant_remember） | 删 `required: true` | `required: ['text']`（L45） |
| 4 | `lib\tools\memory.js` | `query`（原 L91，assistant_recall） | 删 `required: true` | `required: ['query']`（L97） |
| 5 | `lib\tools\run.js` | `task`（原 L150，assistant_run） | 删 `required: true` | `required: ['task']`（L153） |
| 6 | `lib\tools\run.js` | `message`（原 L233，assistant_continue） | 删 `required: true` | `required: ['message']`（L236） |

新增测试：`selfcheck\tool-schema-required.test.mjs`（本文件即本报告）。

除上表外零改动：`lib\tools\brief.js`、`lib\tools\ui.js`、其余 lib/index/cordis.patch.yml/package.json 均未触碰（git status 复核：`plugin-personal-core/` 在父仓整体 untracked，父仓 `M ../AGENTS.md`/`M ../README.md` 为工作区既有改动，非本次所为）。

## 3. 验收

### 3.1 语法检查（`node --check`）

- 命令：`& 'D:\DSHarness\resources\runtime\primary-runtime\dependencies\node\bin\node.exe' --check <file>`（node v24.21.0），5 个涉及文件（4 改 + 1 新增测试）逐一通过（输出 `OK`，exit 0）。
- 全量：`npm.cmd run check`（19 个文件 `node --check` 链）exit 0。

### 3.2 既有 + 新增 selfcheck 全绿

命令（仓库根目录）：

```
& 'D:\DSHarness\resources\runtime\primary-runtime\dependencies\node\bin\node.exe' --test selfcheck/*.test.mjs
```

三行原始输出：

```
ℹ tests 35
ℹ pass 35
ℹ fail 0
```

（33 既有 + 新增 2，全绿；恢复 mutation 后复跑同为 35/35/0。）

### 3.3 新增测试内容

`selfcheck\tool-schema-required.test.mjs` 两个用例：

1. **walker 防回归**：构造本插件注册的全部 8 个工具（与 [index.js:143-152](../index.js) toolFactories 同名单，桩依赖、不执行 execute），递归遍历每个 `parameters`：对每个带 `properties` 的 object 节点，断言各属性对象 `typeof v.required !== 'boolean'`；递归 `properties` 各值、`items`（含数组形态）、`additionalProperties`（对象形态）、`anyOf/oneOf/allOf`。
2. **正向断言**：6 个带必填参数的工具（assistant_goal/assistant_project/assistant_remember/assistant_recall/assistant_run/assistant_continue）顶层 `required` 数组值正确（`['action']`/`['text']`/`['query']`/`['task']`/`['message']`），证明「补数组」到位、必填语义未丢。

### 3.4 mutation 证明测试咬人（红/绿记录）

mutation：临时把 `lib\tools\goal.js` L18 的 `action` 属性改回 `required: true`（`action: { type: 'string', required: true, enum: ['set', 'show', 'clear'], description: '操作' }`）。

**红**（`node --test selfcheck/tool-schema-required.test.mjs`）：

```
✖ tool-schema: 全部 8 个工具的属性对象内无布尔型 required（智谱端点 400 防回归）
ℹ tests 2
ℹ pass 1
ℹ fail 1
[exit code: 1]
```

失败信息精确定位雷点：

```
AssertionError [ERR_ASSERTION]: assistant_goal 属性对象内出现布尔 required（OpenAPI 写法，智谱端点 400/code 1210）：parameters.properties.action（required: true）
  actual: [ 'parameters.properties.action（required: true）' ],
```

**恢复后绿**（同命令）：

```
✔ tool-schema: 全部 8 个工具的属性对象内无布尔型 required（智谱端点 400 防回归）
✔ tool-schema: 6 个带必填参数的工具顶层 required 数组齐全且值正确
ℹ tests 2
ℹ pass 2
ℹ fail 0
```

随后全量复跑：`ℹ tests 35 / ℹ pass 35 / ℹ fail 0`。

## 4. 口径与偏离

无（严格按任务书 6 处「删布尔 + 补数组」，未越写域，未动其他文件，未 git commit）。

## 5. 残留

无。

（备注，非残留：本修复解决的是 schema 形态问题；智谱端点真实 400 复测与工具面回归属 Lead 统一收口环节——重载插件后用 glm-5.4 / glm-5.3-flash 单工具直连端点应 200。）
