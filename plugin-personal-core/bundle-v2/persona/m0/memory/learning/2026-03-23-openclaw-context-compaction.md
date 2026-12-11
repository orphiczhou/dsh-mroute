# M0 密集学习笔记 — 2026-03-23 02:00

## 学习时间
2026-03-23 02:00 (UTC+8)

## 今日主题：Context Compaction（上下文压缩）深入理解

---

## 一、Context 基础回顾

### 1.1 Context 构成
```
Context = System Prompt + History + Tool Calls + Attachments
```
- 受到 **context window**（上下文窗口）约束
- Tool schemas 是最大开销之一（可用 `/context detail` 查看）

### 1.2 Workspace 文件注入规则
- `bootstrapMaxChars`: 20KB（单个文件）
- 总上限: 150KB（所有文件）
- 超出部分被截断或丢弃

---

## 二、Compaction 机制

### 2.1 什么是 Compaction
**Compaction = 总结并持久化到 JSONL**（对抗 context window 满）

当 context window 快满时，系统自动：
1. 将历史消息总结
2. 将总结结果持久化到 JSONL 文件
3. 释放 context 空间

### 2.2 配置参数
```json
"compaction": {
  "mode": "safeguard"  // safeguard 模式：安全保护
}
```

**模式选项**：
| 模式 | 说明 |
|------|------|
| `safeguard` | 仅在 context 危险满时触发（当前配置） |
| `aggressive` | 更积极压缩，频繁触发 |
| `off` | 禁用压缩 |

### 2.3 Pre-compaction Memory Flush
- 当会话接近自动压缩时，触发**静默 agentic turn**
- 提醒模型将记忆写入磁盘
- 配置：`agents.defaults.compaction.memoryFlush`
- 选项：`before` / `after` / `both`

---

## 三、Context Pruning（上下文修剪）

### 3.1 区别对比
| 特性 | Compaction | Pruning |
|------|------------|---------|
| **机制** | 总结→持久化→释放空间 | 临时修整内存中旧工具结果 |
| **持久化** | 保存到 JSONL | 不保存，内存操作 |
| **触发** | context window 危险 | Anthropic TTL 模式 |
| **可逆性** | 可从 JSONL 恢复 | 不可恢复 |

### 3.2 Pruning 配置
```json
"contextPruning": {
  "mode": "cache-ttl",
  "ttl": "1h"  // 1小时TTL
}
```

### 3.3 修整策略
- **Soft-trim**：温和修剪，保留关键信息
- **Hard-clear**：完全清除，释放最大空间

---

## 四、Hook 与 Compaction

### 4.1 Compaction 相关 Hooks
| Hook | 触发时机 |
|------|----------|
| `before_compaction` | 压缩前触发 |
| `after_compaction` | 压缩后触发 |

### 4.2 使用场景
```typescript
// before_compaction: 确保关键信息已保存
// after_compaction: 验证压缩结果，更新内存
```

### 4.3 Memory Flush 流程
```
Context 接近满
    ↓
触发 before_compaction hook
    ↓
Agent 执行 memory flush（静默 agentic turn）
    ↓
将重要信息写入 memory/*.md
    ↓
执行 compaction（总结→JSONL）
    ↓
触发 after_compaction hook
    ↓
释放 context 空间
```

---

## 五、Session Pruning vs Hard-clear

### 5.1 Session 内修剪
- 针对当前 session 的内存
- 临时修整旧工具结果
- Anthropic API 的 `cache_control` TTL 模式

### 5.2 两种策略对比
```
Soft-trim（软修剪）:
  - 保留摘要
  - 保留关键决策
  - 保留用户偏好

Hard-clear（硬清除）:
  - 释放所有可释放空间
  - 仅保留当前任务相关
  - 可能丢失上下文
```

---

## 六、工具开销与优化

### 6.1 工具 Schema 开销
Tool schemas 是 context 的主要开销之一：
- 每个工具的 schema JSON 可能很大
- 大量工具调用会快速填满 context

### 6.2 优化建议
1. **按需加载工具**：避免加载不需要的 skill
2. **使用 /context detail**：查看当前 context 使用情况
3. **定期 memory flush**：确保重要信息持久化
4. **设计简洁的 tool schema**：减少 JSON 体积

---

## 七、对 M0 的实践意义

### 7.1 当前配置状态
```json
M0 配置:
- contextPruning: cache-ttl, ttl=1h
- compaction: safeguard 模式
- thinking: low
```

### 7.2 优化建议
1. **在长任务前主动 memory flush**
   - 执行复杂任务前，先将记忆写入磁盘
2. **监控 context 使用**
   - 使用 `/context detail` 了解当前状态
3. **利用 pre-compaction hooks**
   - 在压缩前确保关键信息已保存

### 7.3 M0 学习策略
- **密集学习时**：保持 context 清晰，避免无关工具调用
- **长任务时**：定期触发 memory flush
- **重要发现**：立即写入 memory/learning.md

---

## 八、后续学习方向

- [x] ~~Context Compaction 原理~~ ✅ (2026-03-23 02:00)
- [ ] Dashboard v2 新特性
- [ ] ACP Session Spawn resumeSessionId
- [ ] MCP 协议集成深入
- [ ] Model Fallback 机制详解

---

## 九、关键概念速查

| 概念 | 说明 |
|------|------|
| Context Window | 模型能处理的最大 token 数 |
| Compaction | 总结+持久化，释放 context 空间 |
| Pruning | 临时修整，不持久化 |
| Soft-trim | 保留关键信息的温和修剪 |
| Hard-clear | 释放最大空间的彻底清除 |
| Memory Flush | 压缩前将记忆写入磁盘 |

---

**更新**: 2026-03-23 02:00 (UTC+8)
**学习时长**: 约 15 分钟
**状态**: 已完成
