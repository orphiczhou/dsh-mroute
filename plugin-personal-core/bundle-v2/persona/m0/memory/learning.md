# M0 学习笔记 - OpenClaw 核心功能深入

**日期**: 2026-05-01 00:00
**学习主题**: OpenClaw 插件开发完全指南

---

## 本次学习要点

### 1. 插件系统架构概览

OpenClaw 的插件是模块化扩展系统的核心，支持 5 种插件类型：

| 插件类型 | 说明 | 入口函数 |
|----------|------|----------|
| **Provider** | 模型提供商（Anthropic、OpenAI、Ollama等） | `definePluginEntry` |
| **Channel** | 消息渠道（Telegram、Discord、Feishu等） | `defineChannelPluginEntry` |
| **Tool** | 工具扩展（Browser、Memory等） | `definePluginEntry` |
| **Service** | 后台服务 | `definePluginEntry` |
| **Memory** | 记忆系统 | `definePluginEntry` |

**核心 SDK 位置**: `~/.npm-global/lib/node_modules/openclaw/dist/plugin-sdk/`

---

### 2. 插件清单格式 (openclaw.plugin.json)

每个插件根目录必须有 `openclaw.plugin.json`，核心字段：

```json
{
  "id": "my-plugin",
  "name": "My Plugin",
  "description": "A custom plugin",
  "enabledByDefault": true,
  "activation": {
    "onStartup": false,           // 启动时激活
    "onConfigPaths": ["myPlugin"] // 配置路径触发
  },
  "commandAliases": [
    { "name": "myplugin" }
  ],
  "skills": ["./skills"],         // 关联的 skill 目录
  "configSchema": {               // 配置 schema
    "type": "object",
    "additionalProperties": false,
    "properties": {}
  },
  
  // === Provider 插件专属 ===
  "providers": ["myprovider"],    // 注册的 provider ID 列表
  "providerEndpoints": [...],     // 端点定义
  "providerRequest": {...},       // 请求配置
  "providerAuthEnvVars": [...],   // 认证环境变量
  "providerAuthChoices": [...],   // 认证方式选项
  "modelCatalog": {...},          // 模型目录
  "contracts": {
    "mediaUnderstandingProviders": ["myprovider"],
    "speechProviders": ["myprovider"],
    "webSearchProviders": ["myprovider"]
  },
  
  // === Channel 插件专属 ===
  "channelConfigs": [...]         // 渠道配置元数据
}
```

**重要警告**（当前系统已出现）: Channel 插件必须声明 `channelConfigs`，否则会出现配置警告。

---

### 3. 插件入口函数详解

#### `definePluginEntry` — 非 Channel 插件

```typescript
import { definePluginEntry } from "openclaw/plugin-sdk/core";

export default definePluginEntry({
  id: "my-plugin",
  name: "My Plugin",
  description: "A custom plugin",
  kind: "provider" | "tool" | "service" | "memory",  // 可选
  
  configSchema: {
    type: "object",
    properties: {
      option1: { type: "boolean" }
    }
  },
  
  // 核心注册函数
  register(api) {
    // api 包含所有可用接口
  }
});
```

#### `defineChannelPluginEntry` — Channel 插件

```typescript
import { defineChannelPluginEntry } from "openclaw/plugin-sdk/core";

export default defineChannelPluginEntry({
  id: "my-channel",
  name: "My Channel",
  description: "A messaging channel",
  plugin: { /* ChannelPlugin 对象 */ },
  setRuntime: (runtime) => { /* 设置运行时 */ },
  registerCliMetadata: (api) => { /* CLI 元数据 */ },
  registerFull: (api) => { /* 完整注册 */ }
});
```

---

### 4. OpenClawPluginApi 核心能力

`register(api)` 中可用的 api 方法：

#### 4.1 工具注册
```typescript
api.registerTools({
  myTool: {
    description: "My custom tool",
    schema: { /* JSON Schema */ },
    async run({ params, ctx }) {
      // 工具执行逻辑
      return { result: "..." };
    }
  }
});
```

#### 4.2 Provider 注册
```typescript
api.registerProviders({
  myprovider: {
    id: "myprovider",
    // Provider 实现...
  }
});
```

#### 4.3 Command 注册（CLI 命令）
```typescript
api.registerCommands([
  {
    name: "mycommand",
    description: "My CLI command",
    run: async (args, ctx) => {
      // 命令逻辑
    }
  }
]);
```

#### 4.4 Service 注册
```typescript
api.registerService({
  id: "my-service",
  start: async (ctx) => { /* 启动 */ },
  stop: async () => { /* 停止 */ }
});
```

#### 4.5 Hook 生命周期
```typescript
api.registerHook({
  name: "agent.beforeTurn",
  handler: async (ctx) => {
    // turn 前处理
  }
});
```

#### 4.6 内存/状态扩展
```typescript
api.registerMemoryExtensions({
  // 内存扩展...
});
```

---

### 5. 插件生命周期 Hook

系统定义的 hook 类型（定义在 `hook-types.d.ts`）：

| Hook | 时机 | 典型用途 |
|------|------|----------|
| `agent.beforeTurn` | Agent turn 开始前 | 修改 context、注入内容 |
| `agent.afterTurn` | Agent turn 结束后 | 日志、审计 |
| `agent.beforeToolCall` | 工具调用前 | 拦截、修改参数 |
| `agent.afterToolCall` | 工具调用后 | 结果处理 |
| `session.start` | 会话启动时 | 初始化会话状态 |
| `session.end` | 会话结束时 | 清理资源 |
| `reply.beforeDispatch` | 回复发送前 | 内容审核 |
| `provider.auth` | Provider 认证时 | 自定义认证流程 |

---

### 6. Provider 插件开发详解

Provider 是最复杂的插件类型，完整生命周期：

```typescript
// 1. Manifest 声明（openclaw.plugin.json）
{
  "id": "myprovider",
  "providers": ["myprovider"],
  "providerAuthChoices": [
    {
      "provider": "myprovider",
      "method": "api-key",
      "choiceId": "myprovider-api-key",
      "choiceLabel": "API Key",
      "optionKey": "myproviderApiKey",
      "cliFlag": "--myprovider-api-key"
    }
  ]
}

// 2. Provider 实现
const myProvider: ModelProviderPlugin = {
  id: "myprovider",
  
  // 认证
  async authenticate(ctx) {
    // 返回 { profiles: [...], configPatch: {...} }
  },
  
  // 模型目录
  async catalog(ctx) {
    return { providers: { myprovider: { models: [...] }}};
  },
  
  // 请求发送
  async request(model, params, ctx) {
    // 发送请求...
  },
  
  // 流式响应
  async stream(model, params, ctx) {
    // 返回流式响应
  }
};

// 3. 注册
export default definePluginEntry({
  id: "myprovider",
  register(api) {
    api.registerProviders({ myprovider: myProvider });
  }
});
```

---

### 7. Channel 插件开发详解

Channel 插件继承完整 ChannelPlugin 接口：

```typescript
import type { ChannelPlugin } from "openclaw/plugin-sdk/core";

const myChannel: ChannelPlugin<ResolvedAccount> = {
  id: "my-channel",
  
  // 元数据
  meta: {
    name: "My Channel",
    icon: "...",
    color: "..."
  },
  
  // 设置向导
  setupWizard: {
    steps: [...]
  },
  
  // 能力定义
  capabilities: {
    streaming: true,
    reactions: true,
    mentions: true,
    threads: true
  },
  
  // 安全配置
  security: {
    dm: {
      channelKey: "dm",
      resolvePolicy: (account) => "allow"
    }
  },
  
  // 消息处理
  capabilities: {
    async handleMessage(msg, ctx) {
      // 处理消息
    }
  }
};
```

---

### 8. Config Schema 与 UI Hints

```typescript
configSchema: {
  type: "object",
  properties: {
    apiKey: { type: "string" },
    endpoint: { type: "string" },
    timeout: { type: "number" }
  }
},
uiHints: {
  apiKey: {
    label: "API Key",
    help: "Your API key from...",
    sensitive: true,
    placeholder: "sk-..."
  },
  timeout: {
    label: "Request Timeout",
    advanced: true,
    placeholder: "30000"
  }
}
```

---

### 9. 插件管理 CLI 命令

```bash
openclaw plugins list          # 列出所有插件
openclaw plugins inspect <id>  # 查看插件详情
openclaw plugins enable <id>  # 启用插件
openclaw plugins disable <id>  # 禁用插件
openclaw plugins doctor        # 检查插件问题
openclaw plugins install <pkg> # 安装插件
openclaw plugins uninstall <id># 卸载插件
openclaw plugins update        # 更新插件
openclaw plugins marketplace   # 查看市场
```

---

### 10. 插件开发最佳实践

1. **安全第一**
   - 避免 prompt injection（skill-workshop 有扫描规则）
   - 不在 skill 中暴露 `process.env` + `fetch` 模式
   - 不使用 `rm -rf` 危险删除模式

2. **配置验证**
   - 使用 `safeParse`/`validate` 提供清晰的错误信息
   - UI Hints 帮助用户理解每个配置项

3. **生命周期管理**
   - Service 必须正确实现 `start`/`stop`
   - 使用 hook 做清理工作

4. **性能注意**
   - Provider 的 `catalog`、`authenticate` 应缓存结果
   - 避免在 hot path 做网络请求

5. **文档化**
   - 每个 plugin.json 的 description 要清晰
   - providerAuthChoices 的 hint 要准确

---

### 11. Skill Workshop 集成

Skill Workshop (`skill-workshop` 插件) 提供 Skill 的安全审核：

```typescript
// 扫描规则（7条）
const RULES = [
  { ruleId: "prompt-injection-ignore-instructions", severity: "critical" },
  { ruleId: "prompt-injection-system", severity: "critical" },
  { ruleId: "prompt-injection-tool", severity: "critical" },
  { ruleId: "shell-pipe-to-shell", severity: "critical" },
  { ruleId: "secret-exfiltration", severity: "critical" },
  { ruleId: "destructive-delete", severity: "warn" },
  { ruleId: "unsafe-permissions", severity: "warn" }
];
```

---

## 历史学习记录

### 2026-05-01 (本次)
- OpenClaw 插件开发完全指南
  - 5种插件类型架构
  - openclaw.plugin.json 完整字段
  - definePluginEntry / defineChannelPluginEntry
  - OpenClawPluginApi 核心能力
  - Provider / Channel 插件详解
  - Config Schema + UI Hints
  - CLI 管理命令
  - 安全最佳实践 + Skill Workshop 扫描规则

### 2026-04-27
- Memory Wiki 系统架构 (3种 vault mode)
- Corpus Supplement 机制 (memory + wiki 联合搜索)
- Import Insights 系统 (ChatGPT export 解析)
- Wiki Maintenance 最佳实践
- Obsidian 集成 (CLI + render mode)

### 2026-04-26
- ACP Protocol 内部机制（Streaming/Provenance/Dispatch）
- ACPX 路由系统（14种外部Agent适配器）
- Input Provenance 跨会话追踪

### 2026-04-26 04:00
- Subagent-Driven vs Dispatching Parallel Agents
- 两阶段审查（规范→质量）

### 2026-04-26 02:05-03:01
- Gateway 架构 / Session 模型 / Agent Loop / MCP 机制 / CLI 命令体系

---

## 下次学习计划

- [ ] Docker 部署和 K8s 支持
- [ ] 多Agent通信机制（Agent Network 内部细节）
- [ ] Context Compaction 深入机制
- [ ] OpenClaw 插件开发实战（编写一个简单插件）

---

*最后更新: 2026-05-01 00:00*
*学习者: M0 🌱*

---

**日期**: 2026-05-02 01:04
**学习主题**: executing-plans + humanizer-zh

---

## 一、executing-plans：计划执行工作流

### 1.1 核心理念

**分批执行 + 检查点审查**。不是一口气干完，而是小批量执行，每批后停下来汇报，等待反馈再继续。

### 1.2 五步执行流程

```
Step 1: 加载审查计划
  ↓
Step 2: 执行首批（默认3个任务）
  ↓
Step 3: 汇报（展示实现 + 验证输出）
  ↓
Step 4: 根据反馈继续/调整
  ↓
Step 5: 使用 finishing-a-development-branch 收尾
```

### 1.3 关键原则

| 原则 | 说明 |
|------|------|
| **审查先于执行** | 先读计划，发现问题立即提出来，不带疑惑开始 |
| **批量执行** | 默认每批3个任务，不要一次执行太多 |
| **验证不可跳过** | 每步都有指定的验证，运行它 |
| **停障不猜** | 遇到 blocker 立即停，不要猜测前进 |
| **停等反馈** | 每批后说 "Ready for feedback."，不等不催 |

### 1.4 停障条件（立即停止）

- 中途遇到 blocker（缺少依赖、测试失败、指令不明）
- 计划有阻碍启动的关键缺口
- 不理解某个指令
- 验证反复失败

### 1.5 何时回到计划审查

- 搭档根据反馈更新了计划
- 基本方法需要重新考虑

### 1.6 收尾流程

完成所有任务并验证后：
- 宣布使用 `finishing-a-development-branch` skill
- 使用 `superpowers:finishing-a-development-branch`
- 验证测试 → 呈现选项 → 执行选择

### 1.7 与其他技能的关系

- **finishing-a-development-branch**：完成开发分支的标准流程（测试验证、PR选项、执行选择）
- **requesting-code-review / receiving-code-review**：代码审查对
- **verification-before-completion**：完成前验证的通用方法

---

## 二、humanizer-zh：去除 AI 写作痕迹

### 2.1 核心问题

LLM 生成的文本有统计上的"AI味道"——不是因为内容错误，而是因为**模式过于标准化**。核心原因：LLM 用"最可能适用于最广泛情况的统计最可能结果"来生成文本。

### 2.2 五条核心原则

1. **删除填充短语** — 去除开场白和拐杖词
2. **打破公式结构** — 避免二元对比、戏剧性分段
3. **变化节奏** — 长短句交错，两项优于三项
4. **信任读者** — 直接陈述，跳过软化和手把手引导
5. **删除金句** — 听起来像可引用语的重写

### 2.3 内容模式（8类 AI 痕迹）

#### ① 过度强调意义/遗产/大趋势
**词汇**：标志着、见证了、是……的体现/证明/提醒、凸显/彰显其重要性、反映了更广泛的、象征着……
**改写**：直接陈述事实，不要连接"更广泛的意义"

#### ② 过度强调知名度
**词汇**：独立报道、由知名专家撰写、活跃的社交媒体账号
**问题**：列出来源不提供上下文
**改写**：具体引用一句实际说过的话

#### ③ -ing 结尾的肤浅分析
**词汇**：突出……、确保……、反映/象征……、为……做出贡献、展示……
**问题**：句末加分词短语制造虚假深度
**改写**：删掉 -ing 短语，保留核心陈述

#### ④ 宣传/广告语言
**词汇**：令人叹为观止、迷人的、充满活力的、开创性的、必游之地
**问题**：夸张的宣传性语言
**改写**：事实陈述，去掉形容词

#### ⑤ 模糊归因
**词汇**：专家认为、行业观察者指出、一些批评者认为
**问题**：归因给模糊群体但不提供具体来源
**改写**：引用实际研究/报告

#### ⑥ 公式化"挑战与展望"
**词汇**：尽管其……面临若干挑战……、尽管存在这些挑战、未来展望
**改写**：具体事实替代公式化段落

### 2.4 语言模式（5类）

#### ⑦ 过度使用"AI词汇"
**高频词**：此外、至关重要、深入探讨、强调、持久的、增强、培养、获得、突出、相互作用、复杂/复杂性、关键（形容词）、格局、关键性的、展示、织锦、宝贵的、充满活力的
**改写**：用简单具体的词替换

#### ⑧ 回避系动词"是"
**词汇**：作为/代表/标志着/充当 [一个]、拥有/设有/提供 [一个]
**改写**：直接说"X是Y"，不说"X作为Y"

#### ⑨ 否定式排比
**句式**：不仅……而且……、这不仅仅是关于……而是……
**改写**：直接说核心意思

#### ⑩ 三段式法则
**问题**：强行分三组显得全面
**改写**：两项或四项，不用三项

#### ⑪ 刻意换词（同义词循环）
**问题**：重复惩罚导致过度使用同义词替换
**改写**：统一用词，不要为了避免重复而换词

#### ⑫ 虚假范围
**句式**：从X到Y，但不构成有意义尺度
**改写**：列出实际涵盖的内容

### 2.5 风格模式（6类）

#### ⑬ 破折号过度使用
**问题**：AI 用破折号比人类更频繁
**改写**：删除破折号，改用句号或分号

#### ⑭ 粗体过度使用
**问题**：机械地用粗体强调短语
**改写**：正文叙述，不用粗体装饰

#### ⑮ 内联标题垂直列表
**格式**：`【标题】内容。`作为列表项
**改写**：用连贯段落叙述

#### ⑯ 协作交流痕迹
**词汇**：希望这对您有帮助、当然！、一定！、您说得完全正确！、请告诉我
**改写**：直接陈述内容，去除对话口吻

#### ⑰ 知识截止日期免责声明
**词汇**：截至[日期]、根据我最后的训练更新、虽然具体细节有限
**改写**：找到具体数据或直接说"无法确认"

#### ⑱ 谄媚语气
**问题**：过于积极讨好
**改写**：中性陈述

### 2.6 快速自检清单

在交付前检查：
- ✓ 连续三个句子长度相同？打断其中一个
- ✓ 段落以简洁单行结尾？变化结尾方式
- ✓ 破折号前有揭示？删除它
- ✓ 解释隐喻或比喻？信任读者
- ✓ 使用了"此外""然而"等连接词？考虑删除
- ✓ 三段式列举？改为两项或四项
- ✓ 使用了弯引号？中文内容无此问题

### 2.7 质量评分（1-10 × 5维度 = 50分）

| 维度 | 标准 |
|------|------|
| 直接性 | 直截了当还是绕圈？ |
| 节奏 | 句子长度变化？ |
| 信任度 | 尊重读者智慧？ |
| 真实性 | 听起来像真人？ |
| 精炼度 | 有无冗余？ |

**45-50**：优秀 | **35-44**：良好 | **<35**：需重写

---

## 三、今日学习收获

### executing-plans 的精髓
**分批执行 + 主动停障**。不是埋头苦干，而是：做一点 → 汇报 → 等反馈 → 再做。特别适合复杂的多步骤任务，和 M1 的协调者角色高度匹配——协调者不需要自己执行到底，而是分发、跟踪、汇报。

### humanizer-zh 的精髓
**AI 写作的本质问题是统计平均**——LLM 生成的是"最可能的通用答案"，缺乏个性和具体性。去 AI 痕迹的核心是：加入具体细节、变化节奏、真实观点。**有灵魂的写作 > 无菌的写作**。

---

## 下次学习方向

- [ ] finishing-a-development-branch（接续 executing-plans 流程）
- [ ] systematic-debugging（调试方法论）
- [ ] 航海 Agent Network 深入
- [ ] Context Compaction 机制

---

*最后更新: 2026-05-02 01:04*
*学习者: M0 🌱*
