# 18 · P4-B 受控派发（assistant_dispatch）

> 版本：0.8.0-p4.0（P4-B）。范围：`assistant_dispatch` 新工具、`assistant_run` 扩展、`dispatch` 设置页配置。
> 证据来源：宿主 asar 源码（只读）+ 本插件 selfcheck 假 ctx。**未安装、未重启、未做真机派发**（见 §9）。

## 1. 结论先行

1. `assistant_dispatch` 能按指挥官指定 `provider/model/reasoning_effort/cwd/output_schema/max_depth` 起一个 `chief` preset 子会话，完成通知自动回父会话。
2. **宿主没有 per-call 权限 / sandbox / 工具集参数**。子会话权限上限 = 指挥官会话权限，**无法逐次降权**；本工具只能靠 ① cwd 白名单 ② chief preset 自带工具集 ③ 现有 fs-guard ④ 模型白名单做约束。
3. **fs-guard 与项目 cwd（P4 审计 S-2 已修复）**：早期 `fs-guard` 只允许写 `assistant_workspace` 与 `$DSH_HOME/personal-core`，而 dispatch/run 的 cwd 是项目目录；现已把**项目册全部已登记根 + `dispatch.allow_cwd_roots`** 并入允许根（所有会话同一规则），详见 §4.4。

## 2. 接口：`assistant_dispatch`

工具注册条件：`agentPreset === 'chief'`（与其它 `assistant_*` 相同）。

### 2.1 入参

| 参数 | 类型 | 必填 | 默认 / 上限 | 说明 |
|---|---|---|---|---|
| `prompt` | string | 是 | ≤ 20000 字符 | 自包含任务书；超长直接 `E_PARAM` |
| `description` | string | 否 | ≤ 200 字符 | 子会话显示标签；`dispatch.require_description=true` 时必填 |
| `provider` | string | 否 | 继承父会话 | 必须与 `model` 成对出现 |
| `model` | string | 否 | 继承父会话 | 必须与 `provider` 成对出现 |
| `reasoning_effort` | string | 否 | 有路由时用 `dispatch.default_reasoning_effort`（缺省 `high`） | 闭集 `off\|low\|high\|max`；无路由时单给会 `E_PARAM` |
| `cwd` | string | 否 | 当前项目目录 | 相对路径相对缺省目录解析；必须存在、是目录、在允许根内 |
| `output_schema` | object | 否 | — | JSON schema；根 `type` 必须是 `object`（宿主 `assertObjectJsonSchema`） |
| `max_depth` | integer | 否 | `dispatch.max_depth`（缺省 2） | 1..3；宿主全局 `subagent.maxDepth` 可能更低 |
| `timeout_sec` | integer | 否 | `dispatch.timeout_sec`（缺省 900） | 60..3600；到点**尽力** `dispose`，不改变已返回的 `ok` |
| `name` | string | 否 | 随机 `proj-xxxxxx` | 1-32 位小写字母/数字/连字符，不能是 `lead` |

### 2.2 返回

成功：

```json
{
  "ok": true,
  "child": "scout-1",
  "description": "调研",
  "route": { "provider": "deepseek-official", "model": "deepseek-flash", "effort": "high" },
  "cwd": "D:\\Codes\\DSH小插件",
  "note": "权限上限=指挥官会话权限…；child_id=<session-id>"
}
```

- `route=null` 表示继承父会话路由（未给 provider/model，且配置默认未同时配置）。
- `child` = 子会话名；`note` 末尾带 `child_id`。
- **启动失败不抛错**：`startActivation` 的同步异常会被映射为 `E_START`；`activation.result` 绝不 await，运行期失败只由宿主通知 + `console.warn` 呈现（与 `assistant_run` 同口径）。

### 2.3 例子

```json
{
  "prompt": "只读审计 plugin-personal-core/lib 的路径拼接，列出风险点与文件:行号；不要改文件。",
  "description": "路径审计",
  "provider": "deepseek-official",
  "model": "deepseek-flash",
  "reasoning_effort": "high",
  "cwd": "D:\\Codes\\DSH小插件\\plugin-personal-core",
  "max_depth": 2,
  "timeout_sec": 900
}
```

## 3. 接口：`assistant_run` 扩展

新增可选参数：`provider` / `model` / `reasoning_effort` / `cwd` / `description` / `output_schema`（`name` 原已有）。
与 dispatch 共用：

- `validateDispatchArgs()`：参数校验（纯函数，不做 IO）。
- `startChild()`：配置 → 路由 → cwd → `startActivation` 的唯一启动实现。
- `resolveChildCwd()`：cwd 存在性 + 允许根。

差异：

| 行为 | dispatch | run |
|---|---|---|
| 配置默认路由 | 生效（`default_provider` + `default_model` 都非空） | **不生效**，保持“不传继承父会话”旧行为 |
| `dispatch.enabled` | 生效（禁用即 `E_DISABLED`） | 不检查 |
| `dispatch.require_description` | 生效 | 不检查 |
| `dispatch.allowed_models` | 生效 | 生效（显式路由时） |
| cwd 缺省 | 激活项目路径 → 参谋长工作区 | 项目路径 |
| 额外允许根 | 项目册/工作区/配置 | 再加当前 `project.path`（保证旧行为） |

## 4. 权限边界（最重要）

### 4.1 宿主事实：没有逐次权限参数

`dsh-subagent` 的公共入口 `startActivation(spec)`（`@deepseek-ai/dsh-subagent/lib/index.js:3018-3035`）只校验：

1. provider 存在；
2. `maxDepth`；
3. `assertCapabilities`（`:3269-3285`）——能力白名单只有 `agentPreset` / `agentOptions` / `outputSchema` / `depthLimit`；
4. 父 Agent 是 exact live；
5. `outputSchema` 根为 object（`:3025`）。

**spec 里没有 `permissionMode` / `sandbox` / `toolFilter` 字段**；`toolFilter` 只在子会话 composition（descriptor / 持久化配置）里生效（`:342`），不是调用参数。spawn provider 声明的能力也只有四项（`dsh-subagent-spawn-in-process/lib/index.js:19-26`）。

### 4.2 子会话权限从哪来

`captureDelegatedPolicyOverrides`（`@deepseek-ai/dsh-subagent/lib/index.js:355-361`）：

- `permissionPreset` 只可能继承父会话的 `auto` / `danger-full-access`；
- `sandboxMode` 只继承父会话的显式 override；
- `approvalPolicy` 恒为 `never`（授权自动拒绝，不会弹审批）。

另有 `SUBAGENT_DELEGATION_CONTEXT` 原文（`:301-309`）：权限范围在创建时固定、不可扩宽、审批自动拒绝。
⇒ **能力上限就是指挥官会话；dispatch 不能给子会话降权，也不能给它更多权。** 设置页只能裁剪“派不派、派到哪、用哪个模型”，不能裁剪“子会话能调用哪些工具/哪个 sandbox 档”。

### 4.3 本工具实际能做的四层约束

1. **模型白名单**：`dispatch.allowed_models`（`provider/model` 精确匹配；空数组=不限）。服务层绕过宿主工具层的模型白名单，所以这里是插件自建校验（先于 cwd IO）。
2. **cwd 允许根**：`dispatch.allow_cwd_roots`（空=参谋长工作区 + 全部项目目录；非空=仅配置根 + 缺省根/显式 extraRoots）。路径经 `realpath` 后按 Windows 大小写不敏感比较，防符号链接逃逸。
3. **preset 工具集**：子会话固定 `agentPreset:'chief'`，只拥有 chief preset 的工具面（不额外授予）。
4. **fs-guard 写路径**：允许根＝参谋长工作区 + 记忆目录 + 项目册全部已登记根 + `dispatch.allow_cwd_roots`；**所有会话同一规则**（不再对 chief 放行/例外），详见 §4.4。

### 4.4 fs-guard 与项目 cwd（P4 审计 S-2 修复后）

`lib/fs-guard.js` 的允许根（**所有会话同一规则**，不再按 `agentPreset === 'chief'` 放行/例外）：

- `assistant_workspace`；
- `$DSH_HOME/personal-core`（记忆/技能/值守状态）；
- `extraRoots`：插件启动时汇总的**项目册全部已登记根** + `dispatch.allow_cwd_roots`（同一列表也用于 dispatch cwd 校验）。dispatch/run 到项目目录的子会话因此能写该项目目录。

路径比较用逐级向上 realpath（`canonical()`）：从目标路径向上找到最近存在目录，先 realpath 再把缺失段拼回，避免「新建深层目录/父目录不存在」被误判越界；相对路径先按 cwd resolve。`write_file/edit_file/delete_file/move_file` 走同一判定；`read_file` 不拦。

- 自检与生产同形：`selfcheck/fs-guard.test.mjs` 用与 `index.js` 相同的 `extraRoots` 形状构造 guard（不再自造无 `extraRoots` 的 guard），覆盖深层新建、相对穿越、delete/move、非 chief 同规则。
- 边界仍有限：fs-guard 只覆盖插件工具面的写操作；子会话 shell 等其它通道不在其内（见 §9.3）。

### 4.5 “workspace-write”怎么理解

宿主没有 per-call sandbox 参数；子会话 sandbox 档继承父会话（§4.2）。本插件把“workspace-write 语义”落在：

- cwd 必须是允许根内的真实目录（缩小作用面）；
- 子会话 preset 固定 chief（不扩工具面）；
- 写路径受 fs-guard：参谋长工作区 / 记忆目录 / 已登记项目根（覆盖派发 cwd），见 §4.4。

## 5. 设置页字段（`dispatch`）

`schema` 位置：`lib/config-schema.js` 顶层 `dispatch` 对象，**整个对象 `.volatile()`**；数组元素内**不加** volatile（会抛 “volatile fields require a fixed object path…”）。

| 字段 | 类型 | 默认 | 说明 |
|---|---|---|---|
| `enabled` | boolean | `true` | `assistant_dispatch` 总开关（run 不受影响） |
| `default_provider` | string | `''` | 默认 provider；与 `default_model` 都非空才生效 |
| `default_model` | string | `''` | 默认 model |
| `default_reasoning_effort` | enum | `'high'` | 指定路由时的默认思考等级 `off\|low\|high\|max` |
| `allowed_models` | string[] | `[]` | 白名单 `provider/model`；空=不限 |
| `max_depth` | 1..3 | `2` | 子会话深度默认值 |
| `timeout_sec` | 60..3600 | `900` | 超时秒数；到点尽力 dispose |
| `allow_cwd_roots` | string[] | `[]` | cwd 允许根；空=参谋长工作区+全部项目目录 |
| `require_description` | boolean | `false` | 强制 dispatch 提供 description |

设置页写入路径示例：`dispatch.enabled`、`dispatch.allowed_models`。读取统一走 `readConfigValue()`，非法值在 `readDispatchConfig()` 回退默认（不阻塞工具）。

## 6. 校验顺序与错误码

顺序（严格）：**纯参数（无 IO）→ 配置（enabled / require_description / 路由白名单）→ cwd（存在性/目录/允许根）→ startActivation**。

| 错误码 | 触发 | 中文 hint 指向 |
|---|---|---|
| `E_PARAM` | prompt 空/超长、description 超长或必填缺失、provider/model 未成对、effort 非法、cwd 类型错、output_schema 非 object 根、max_depth/timeout 越界、name 非法 | 对应参数说明；description 指向 `dispatch.require_description` |
| `E_DISABLED` | `dispatch.enabled=false` | 设置页 `dispatch.enabled` |
| `E_ROUTE_DENIED` | 路由不在 `allowed_models` | 设置页 `dispatch.allowed_models` |
| `E_CWD` | 目录不存在/不是目录/不在允许根 | 设置页 `dispatch.allow_cwd_roots` 或项目册 |
| `E_START` | 宿主 `startActivation` 抛错（容量/深度/provider/name 冲突等） | `dispatch.default_*`、`allowed_models`、宿主 subagent 服务 |

错误对象带 `code` 与 `hint` 字段；`message` 形如 `E_PARAM: …（hint）`。

## 7. 实现要点

- `startChild()` 是所有启动的唯一入口（`assistant_dispatch` 与 `assistant_run` 共用）。
- `startActivation` 调用形状：

```js
await ctx.subagents.startActivation({
  provider: 'spawn',
  label, name,
  prompt: [{ type: 'text', text: prompt }],
  parent: exec.agent,
  signal: exec.signal,
  delivery: 'parent',
  cwd,
  agentPreset: 'chief',
  agentOptions: { provider, model, reasoningEffort }, // 仅路由非空时
  outputSchema,                                      // 仅提供时
  maxDepth,
})
```

- 不 await `activation.result`；`result.then(clearTimer, clearTimer)` 只清超时定时器，完成通知由宿主回父会话。
- `timeout_sec` 到点调用 `activation.dispose?.()`（best-effort，失败只 warn）；**dispose 的真实语义未在真机验证**（§9）。
- `index.js` 的 `apply` 改为 async，仅为 `await import('./lib/tools/lan.js')` 预留挂载；文件不存在/导出缺失时静默跳过。

## 8. 证据行号（宿主 asar）

路径前缀：`D:/DSHarness/resources/app.asar/dsh/node_modules/@deepseek-ai/`

| 证据 | 位置 |
|---|---|
| 工具层 `requestedAgentOptions`：provider/model 成对、effort 闭集 | `dsh-tool-subagent/lib/index.js:61-78` |
| 工具层 execute 组装 request / 调 startActivation | `dsh-tool-subagent/lib/index.js:442-475` |
| 显式路由不继承父 effort 的判定 | `dsh-tool-subagent/lib/index.js:449` |
| spawn provider 能力仅 4 项 | `dsh-subagent-spawn-in-process/lib/index.js:19-26` |
| 公共 `startActivation(spec)` 校验清单 | `dsh-subagent/lib/index.js:3018-3035` |
| `assertCapabilities` 白名单（无权限项） | `dsh-subagent/lib/index.js:3269-3285` |
| `outputSchema` 根 object 断言 | `dsh-subagent/lib/index.js:3025` |
| `captureDelegatedPolicyOverrides`（approval=never，sandbox 继承父） | `dsh-subagent/lib/index.js:355-361` |
| 子会话权限固定、不可扩宽原文 | `dsh-subagent/lib/index.js:301-309` |
| `toolFilter` 仅来自 composition | `dsh-subagent/lib/index.js:342` |
| descriptor 只持久化模型字段 | `dsh-subagent/lib/index.js:1502-1509` |
| cwd 解析（只 resolve，不校验存在） | `dsh-subagent/lib/index.js:1631-1636` |
| `workingDirectory.set(child, cwd)` | `dsh-subagent/lib/index.js:1949-1951` |
| 深层 options 合并（改路由清父 effort） | `dsh-subagent/lib/index.js:261-277` |
| `resolveMaxDepth` | `dsh-subagent/lib/index.js:3004-3009` |

## 9. 未验证项 / 风险

1. **未真机派发**（约束：不装插件、不重启）。`startActivation` 的 `agentOptions`/`outputSchema`/`maxDepth` 组合只在假 ctx 中验证形状，未验证宿主真实接受度。
2. **`activation.dispose` 的真实行为**：源码 JSDoc 称 “exact-activation disposal”，但未逐行确认它是否会中止已开始的子会话；超时清理可能只是移除激活记录。
3. **子会话 sandbox 根是否随 `workingDirectory.set(cwd)` 移动**：未真机验证；若 sandbox 仍按父会话/进程 cwd，则 cwd 只影响读写相对路径，不影响沙箱边界。
4. **fs-guard 与项目 cwd**：§4.4 的允许根扩展是源码结论；`fs-guard.test.mjs` 以生产同形 `extraRoots` 覆盖纯函数，但“真机子会话写项目目录”仍未跑过。
5. **设置页嵌套对象渲染**：schemastery 构造期探针通过（对象 volatile + `.get()` 返回完整默认值），但 `settings.describe/mutate` 的真实 UI 回显与部分写未验证。
6. **工具 output 为 `type:'object'`**：现有插件多用 string；真实 GUI/模型端对 object 输出的渲染未验证（若异常，可退回 JSON 字符串）。
7. **`max_depth=3`**：宿主全局 `subagent.maxDepth` 可能为 2，届时会 `E_START`；这是宿主策略，不是本插件 bug。
8. **`allow_cwd_roots` 空数组语义**是本插件设计（工作区+全部项目），不是宿主行为；若用户期望“空=任意目录”，需改配置语义并写迁移说明。
9. **name 规则**比任务书字面 `[a-z0-9-]{1,32}` 更严（要求字母开头、禁 `lead`），与宿主/旧 run 行为对齐。

## 10. 测试

`selfcheck/dispatch.test.mjs`：17 例，覆盖

- provider/model 成对；
- effort 闭集；
- 白名单拒绝/放行；
- cwd 不存在、越界；
- 禁用；
- 默认继承（不发 agentOptions）；
- 显式路由 + 默认 effort；
- 超长 prompt；
- max_depth 上限；
- output_schema 非 object 根；
- `startActivation` 调用形状（label/name/prompt/parent/delivery/cwd/agentPreset/agentOptions/outputSchema/maxDepth）；
- require_description；
- 配置默认路由兜底与半配置不生效；
- 启动失败 → `E_START`；
- `readDispatchConfig` 非法值回退。

运行：`npm.cmd run check` + `node --test selfcheck/*.test.mjs`。
