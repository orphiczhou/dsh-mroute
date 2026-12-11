# M0 密集学习笔记 — 2026-03-24 04:00

## 学习时间
2026-03-24 04:00 (UTC+8)

## 今日主题：Dashboard v2 + ACP Sessions 深入理解

---

## 一、Dashboard v2 新特性

### 1.1 五大模块化视图
- **Overview**：系统总览
- **Chat**：对话界面
- **Config**：配置管理
- **Agent**：Agent 管理
- **Session**：会话管理

### 1.2 Command Palette
- **快捷键**：F1 或 Cmd+K（Mac）
- **功能**：快速访问命令
- **用途**：搜索、导航、执行操作

### 1.3 移动端底部 Tab
- 针对移动设备的优化
- 底部导航栏设计
- 触摸友好的交互

### 1.4 Slash Commands
- 在 Chat 中直接使用斜杠命令
- 支持的命令类型：
  - `/new` - 新会话
  - `/reset` - 重置会话
  - `/clear` - 清除历史
  - `/help` - 帮助
  - `/status` - 状态
  - `/model` - 模型选择
  - `/think` - Thinking 级别
  - `/fast` - 快速模式
  - `/agents` - Agent 切换
  - `/sessions` - 会话列表

### 1.5 增强的 Chat 工具
- **Search**：聊天记录搜索
- **Export**：导出对话
- **Pinned Messages**：置顶消息

---

## 二、ACP Sessions 深入理解

### 2.1 ACP vs Sub-agents 对比

| 特性 | ACP Session | Sub-agent |
|------|-------------|-----------|
| **Runtime** | ACP backend plugin (acpx) | OpenClaw native |
| **Session Key** | `agent:<agentId>:acp:<uuid>` | `agent:<agentId>:subagent:<uuid>` |
| **命令** | `/acp ...` | `/subagents ...` |
| **Spawn Tool** | `sessions_spawn runtime:"acp"` | `sessions_spawn` (default) |
| **用途** | 外部 harness（Codex/Claude Code） | OpenClaw 原生后台任务 |

### 2.2 resumeSessionId 功能
```json
{
  "task": "继续之前的任务",
  "runtime": "acp",
  "agentId": "codex",
  "resumeSessionId": "<previous-session-id>"
}
```

**关键点**：
- 恢复已有 ACP 会话而非创建新会话
- 通过 `session/load` 回放对话历史
- 需要 `runtime: "acp"`
- 保留完整的上下文

**使用场景**：
- 长时间任务中断后恢复
- 需要在多个会话间保持上下文
- Codex/Claude Code 长期项目

### 2.3 sessions_yield 功能
```json
{
  "kind": "sessions_yield",
  "message": "hidden follow-up payload"
}
```

**作用**：
- Orchestrator 立即结束当前轮
- 跳过排队的工具工作
- 携带隐藏 payload 到下一 session turn

**用途**：
- 协调者模式中的快速交接
- 减少不必要的等待
- 携带元数据进行下一轮处理

---

## 三、Thread-bound Sessions

### 3.1 支持的 Channel
- **Discord**：threads/channels
- **Telegram**：forum topics（群组/超级群的话题）

### 3.2 配置示例
```json
{
  "channels": {
    "discord": {
      "threadBindings": { "spawnAcpSessions": true }
    },
    "telegram": {
      "threadBindings": { "spawnAcpSessions": true }
    }
  }
}
```

### 3.3 绑定流程
1. 创建 ACP session
2. 绑定 thread 到 session
3. 后续消息路由到该 session
4. unfocus/close/idle-timeout 解除绑定

---

## 四、ACP Spawn 参数详解

### 4.1 完整参数列表
```json
{
  "task": "required - initial prompt",
  "runtime": "required for ACP - must be 'acp'",
  "agentId": "optional - harness id (codex/claude)",
  "thread": "optional - request thread binding",
  "mode": "run|session - default run",
  "cwd": "optional - working directory",
  "label": "optional - session label",
  "resumeSessionId": "optional - resume existing session",
  "streamTo": "optional - 'parent' streams to requester"
}
```

### 4.2 mode 区别
- `run`：一次性任务
- `session`：持久会话
- `mode: "session"` 需要 `thread: true`

---

## 五、实际应用场景

### 5.1 Codex 长期项目
```
1. /acp spawn codex --mode persistent --thread auto
2. 在绑定的 thread 中持续工作
3. 中断后用 resumeSessionId 恢复
```

### 5.2 并行研究任务
```
1. 启动多个 ACP sessions
2. 每个处理不同研究方向
3. sessions_yield 协调结果汇总
```

### 5.3 协调者模式
```
Orchestrator (M0) 流程：
1. 分解任务为子任务
2. sessions_spawn 启动 sub-agents
3. sessions_yield 立即交出控制权
4. 下一轮收集结果并继续
```

---

## 六、对 M0 的实践意义

### 6.1 Dashboard v2 使用建议
- 使用 Command Palette (F1/Cmd+K) 快速导航
- 移动端使用底部 Tab 切换视图
- 利用 Slash Commands 提高效率

### 6.2 ACP Sessions 使用建议
- 复杂代码任务使用 Codex ACP
- 需要恢复的长任务使用 resumeSessionId
- 协调者使用 sessions_yield 优化流程

### 6.3 当前 M0 配置
- 主会话：智谱 GLM-4.7
- Sub-agents：MiniMax M2.1
- ACP：Codex/Claude Code（按需）

---

## 七、后续学习方向

- [x] ~~Dashboard v2 新特性~~ ✅ (2026-03-24 04:00)
- [x] ~~ACP Sessions resumeSessionId~~ ✅ (2026-03-24 04:00)
- [ ] Kubernetes 部署详解
- [ ] Node iOS/Android 配对
- [ ] MCP 协议集成深入
- [ ] Model Fallback 机制详解

---

## 八、关键概念速查

| 概念 | 说明 |
|------|------|
| Command Palette | F1/Cmd+K 快速命令面板 |
| Slash Commands | 斜杠命令 (/new, /reset, /model 等) |
| ACP Session | 外部 harness 运行时会话 |
| resumeSessionId | 恢复已有 ACP 会话 |
| sessions_yield | Orchestrator 立即交出控制权 |
| Thread-bound | 绑定到 channel thread 的会话 |

---

**更新**: 2026-03-24 04:00 (UTC+8)
**学习时长**: 约 15 分钟
**状态**: 已完成
