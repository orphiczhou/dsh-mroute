/**
 * personal-core Config schema（P0）。
 *
 * 六个可在 DSH 设置页编辑的字段标 .volatile()：
 *   - settings.describe() 只收录「至少有一个 volatile 字段」的插件（volatileForm 判定）；
 *   - settings.mutate() 只允许写 volatile path（否则 "Config field ... is not volatile"）。
 * 其余 ui_enabled / ui_width / ui_height 不是设置页字段，保持普通字段。
 * 代码读取统一走 lib/config-value.js 的 readConfigValue（.get() 双面兼容）。
 *
 * 纪律：不用 z.union / 数组元素嵌套 volatile；identity_scope 值域由代码校验。
 */
import z from '@deepseek-ai/schemastery'

export const Config = z.object({
  /** 参谋长专用工作区（绝对路径）；该目录下的会话注入参谋长身份。 */
  assistant_workspace: z.string().default('D:\\DSH助理').volatile(),
  /** 加载时自动创建参谋长工作区（目录 + DSH 工作区注册）。 */
  auto_create_assistant_workspace: z.boolean().default(true).volatile(),
  /** 身份注入范围：'assistant'（仅参谋长工作区，缺省）| 'all'（所有 Agent 会话）。 */
  identity_scope: z.string().default('assistant').volatile(),
  /** 记忆 boot 段字符上限（会话首次 assembly 截断）。 */
  memory_boot_chars: z.number().default(2000).volatile(),
  /** assistant_recall 缺省返回条数上限。 */
  max_recall: z.number().default(8).volatile(),
  /** fs 写类工具路径 guard：只允许指挥官工作区与 personal-core 记忆目录（P2.4）。 */
  fs_guard_writes: z.boolean().default(true).volatile(),
  /** 启动参谋长独立浮窗（复用 orb 缓存的 Electron；找不到时只 warn）。 */
  ui_enabled: z.boolean().default(true),
  /** 浮窗置顶。 */
  ui_always_on_top: z.boolean().default(true).volatile(),
  /** 浮窗初始尺寸（像素）。 */
  ui_width: z.number().default(420),
  ui_height: z.number().default(720),
})
