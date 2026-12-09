# 吸收式单 Bundle 迁移（待重启）

> 状态：staging 完成，**未安装、未重启**。等待用户安排一次 DSH 重启窗口。

## 目标

把 `dsh-orb-quota@0.2.1-quota.3` 的构建产物吸收进 `plugin-personal-core`，最终只保留一个
`@local/dsh-personal-core` bundle：

- 保留：chief preset、浮球、参谋长聊天、staff 项目抽屉、语音、fs guard、项目册/记忆。
- 移除：`preset-computer-use`、code-agent、lasso、旧 `ui-settings-orb`。
- 设置页：回到 personal-core 自己的「参谋长」分区（`settings.section`），不再使用 orb 设置页。
- 兼容：浮球仍打开 chief；旧 chief 会话记录仍可打开（session header 仍是 `agentPreset=chief`）。

## 产物

- staging 包：`D:\Codes\DSH小插件\plugin-personal-core\bundle-v2\`
- tgz：`D:\Codes\DSH小插件\tmp\local-dsh-personal-core-0.5.0-p2.2.tgz`
- 宿主产物来自已安装的 `0.2.1-quota.3`：
  - `dist/host`（helperRoot 同目录回退已实证）
  - `dist/helper`（Electron 主窗/球/托盘/语音）
  - `dist/voice` 与 `dist/host/injector.ps1`
  - `dist/native-selection`（host 的 `../native-selection` 相对引用）
- personal-core 源码：`index.js`、`lib/`、`persona/`、`client.js`（从 git `d5349fd` 恢复的设置页）。

## 关键结构决策

1. **单 bundle**：`main` 指向 personal-core 工具；`exports["./host"]` 指向吸收后的 `dist/host`；
   `exports["./client"]` 指向设置页；`dsh.bundle.patch` 只保留 `personal-core`、`preset-chief`、`orb-host`。
2. **全局 personal-core 行 + chief 工具收口**：
   - 全局 `personal-core` 行提供设置命名空间、persona 变量、项目册/记忆；
   - `assistant_*` 工具用 `ctx.tools.register(..., { when: agentPreset === 'chief' })`，普通会话不可见；
   - fs guard 同样只对 chief 生效，避免误伤普通会话。
3. **旧 orb 行的处理**：profile patch 里 `- id: personal-core disabled: true` 必须删除；
   否则 bundle 的 `personal-core` 行会被它再次禁用。

## 重启窗口执行顺序

1. 完全退出 DSH（主进程、helper、托盘）。
2. 先 dry-run：

   ```powershell
   node D:\Codes\DSH小插件\plugin-personal-core\devtools\prepare-absorption.mjs `
     --profile C:\Users\sir_c\.dsh\profiles\desktop `
     --tgz D:\Codes\DSH小插件\tmp\local-dsh-personal-core-0.5.0-p2.2.tgz `
     --dry-run
   ```

   确认输出：`hasOrbBundle=false`、`hasPcBundle=true`、`patchRemoved=true`。

3. 正式改 profile（会先备份 `package.json` / `cordis.patch.yml` / `pnpm-lock.yaml`）：

   ```powershell
   node D:\Codes\DSH小插件\plugin-personal-core\devtools\prepare-absorption.mjs `
     --profile C:\Users\sir_c\.dsh\profiles\desktop `
     --tgz D:\Codes\DSH小插件\tmp\local-dsh-personal-core-0.5.0-p2.2.tgz
   ```

4. 安装依赖（DSH 仍完全退出）：

   ```powershell
   pnpm.cmd install --dir C:\Users\sir_c\.dsh\profiles\desktop
   ```

5. 启动 DSH，按下面的验收清单检查。

## 验收清单

- [ ] 设置页出现「参谋长」分区，六个字段可读写。
- [ ] 浮球出现；点击开主窗；托盘菜单可退出。
- [ ] 浮球打开的是 chief 会话，不是旧 `dsh_orb` standard 会话。
- [ ] chief 里 8 个 `assistant_*` 工具可见；普通 standard 会话不可见。
- [ ] `assistant_brief` 显示项目/记忆/额度摘要。
- [ ] 项目抽屉可看会话列表（staff 聊天）。
- [ ] 语音按钮/按住右 Ctrl 可起停；停止/空格可用。
- [ ] chief 写 `D:\DSH助理` 外路径被 fs guard 拒绝；普通会话不被误伤。
- [ ] 旧 chief 会话仍可从历史打开。

## 回滚

profile 下按时间戳备份：

- `package.json.bak-absorption-<stamp>`
- `cordis.patch.yml.bak-absorption-<stamp>`
- `pnpm-lock.yaml.bak-absorption-<stamp>`

恢复三个文件后 `pnpm.cmd install`，再启动 DSH。旧 `dsh-orb-quota` 的 tgz 仍在
`C:\Users\sir_c\.dsh\packages\dsh-orb-quota-0.2.1-quota.3.tgz`，可重新加回依赖/bundles。

## 已知风险

- 这是**吸收**而不是重写：宿主是 0.2.1-quota.3 的构建产物，后续上游升级不能直接覆盖，
  要重新吸收并重放 patch。
- `dist/computer-use` 仍在包内但不再挂载；P3 清理时可删，不影响当前运行。
- staff 会话/额度显示依赖 host 现有接口；若旧 orb 服务被移除后某字段缺失，先在真机上定位再补。
