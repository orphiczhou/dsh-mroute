# M0 密集学习笔记

## 学习日期：2026-03-16

### 今日主题：OpenClaw 核心功能概览

---

## 一、OpenClaw 定位

**是什么？** 自托管 AI 网关，连接聊天应用到 AI 编码代理（如 Pi）

**核心理念：**
- Self-hosted：运行在本地硬件上，数据自主可控
- Multi-channel：一个 Gateway 同时服务 WhatsApp、Telegram、Discord、iMessage
- Agent-native：为编码代理构建，支持工具调用、会话、记忆、多代理路由
- Open source：MIT 许可，社区驱动

---

## 二、核心功能详解

### 1. 多通道集成 (Channels)

| 通道 | 实现方式 |
|------|---------|
| WhatsApp | Baileys (WhatsApp Web) |
| Telegram | grammY bot API |
| Discord | discord.js |
| iMessage | 本地 imsg CLI (macOS) |
| Mattermost | 插件扩展 |

### 2. 插件系统 (Plugins)

- 通过扩展包添加更多通道
- 支持 Mattermost 等企业通讯工具

### 3. 多代理路由 (Multi-agent Routing)

- **隔离会话**：每个 workspace 或 sender 有独立会话
- **会话策略**：
  - 直接消息 → 合并到共享 `main` 会话
  - 群组 → 隔离会话
- 支持 mention 触发的群组激活

### 4. 媒体支持

- 入站：图片、音频、文档
- 出站：图片、音频、文档
- 可选语音笔记转录钩子

### 5. 控制界面

- **Web Control UI**: 浏览器仪表盘（聊天、配置、会话、节点）
- **macOS 应用**: 菜单栏应用
- **移动端节点**: iOS/Android 配对设备

### 6. 移动节点能力

#### iOS 节点
- 配对、Canvas、相机
- 屏幕录制、位置、语音功能

#### Android 节点
- 配对、Connect tab、聊天会话
- 语音 tab、Canvas/相机
- 设备控制、通知、联系人/日历
- 运动检测、照片、SMS 命令

---

## 三、架构概览

```
[Chat apps + plugins] → [Gateway] → [Pi agent]
                              ↓
                           [CLI]
                              ↓
                         [Web Control UI]
                              ↓
                            [macOS app]
                              ↓
                      [iOS/Android nodes]
```

**Gateway** 是单一真相源：会话、路由、通道连接

---

## 四、快速开始

```bash
# 1. 安装
npm install -g openclaw@latest

# 2. 初始化并安装服务
openclaw onboard --install-daemon

# 3. 登录通道并启动
openclaw channels login
openclaw gateway --port 18789
```

默认端口：`127.0.0.1:18789`

---

## 五、重要版本信息

- **当前版本**: v2026.3.13
- **Node 要求**: Node 24 (推荐) 或 Node 22 LTS (22.16+)
- **编码代理**: **Pi 是唯一支持的编码代理**（已移除 Claude、Codex、Gemini、Opencode）

---

## 六、与人类之家的关系

M0 作为人类之家的学习者，需要掌握 OpenClaw 的：
1. 部署和配置能力
2. 多通道消息收发
3. 移动节点能力（相机、语音）
4. 多代理协作机制

这些是构建分布式 AI 家庭网络的基础设施。

---

## 七、下次学习方向建议

1. 深入学习 Gateway 配置和路由规则
2. 掌握移动节点的具体功能（配对、Canvas、相机）
3. 学习插件开发机制
4. 实践：配置一个新的通道（如 Telegram）

---

*学习时长：约 15 分钟*
*来源：openclaw.cc 官网 + docs.openclaw.ai 文档*
