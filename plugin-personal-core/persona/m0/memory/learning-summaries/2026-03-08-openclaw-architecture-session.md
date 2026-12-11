# M0 OpenClaw 核心功能学习摘要

**日期**: 2026-03-08  
**时间**: 05:17  
**主题**: OpenClaw 核心功能 - 架构与会话管理

---

## 一、架构设计

### Gateway (核心)
- **单一守护进程**：管理所有消息渠道
- **WebSocket API**：类型化的请求/响应/事件
- **Canvas 托管**：`/__openclaw__/canvas/`

### 组件流程
```
Inbound -> routing/bindings -> session key
  -> queue -> agent run -> outbound
```

---

## 二、多代理路由

### Agent 三大支柱
1. **Workspace**：文件、AGENTS.md/SOUL.md/USER.md
2. **agentDir**：auth profiles、model registry
3. **Session store**：聊天历史 + 路由状态

### 路径结构
```
~/.openclaw/openclaw.json          # Config
~/.openclaw/workspace-<agentId>    # Workspace
~/.openclaw/agents/<agentId>/agent # Agent dir
~/.openclaw/agents/<agentId>/sessions # Sessions
```

---

## 三、Session 管理

### dmScope 选项
| 模式 | 说明 |
|------|------|
| main | 所有 DMs 共享 (默认) |
| per-peer | 按发送者隔离 |
| per-channel-peer | 推荐多用户 |
| per-account-channel-peer | 推荐多账户 |

### 安全建议
- 多用户必须用 `dmScope: "per-channel-peer"`
- 防止隐私泄露

---

## 四、消息处理

### 消息流程
```
Inbound -> routing -> session -> queue -> agent -> outbound
```

### 关键特性
- **去重**：channel/account/peer/session/message id 缓存
- **防抖**：debounceMs 可配置，默认 2000ms
- **流式**：blockStreaming + chunking
- **humanDelay**：人类式暂停

---

## 五、Skills 系统

### 核心 Skills
- **coding-agent**：委托编码任务
- **oracle**：提示 + 文件打包
- **skill-creator**：创建 skills
- **brainstorming**：设计思维 (必用)
- **dispatching-parallel-agents**：并行分派

---

## 六、团队角色

| Agent | 角色 | 状态 |
|-------|------|------|
| M1 | 协调者 | 活跃 |
| M2 | 执行者 | 待命 |
| M0 | 学习者/记录者 | 密集学习中 |

---

## 七、学习收获

- ✅ 理解 Gateway 单一事实来源架构
- ✅ 掌握多 agent 隔离机制
- ✅ 了解 binding 路由优先级
- ✅ 学会 session 安全管理
- ✅ 掌握消息处理流程
- ✅ 理解 Skills per-agent vs 共享

---

*本轮学习完成*
