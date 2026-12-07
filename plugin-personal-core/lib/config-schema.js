/**
 * personal-core Config schema（P0）。
 *
 * 纪律：不用 z.union / .volatile() / 数组元素嵌套 volatile（mroute Day-1 结论）；
 * 数值范围在代码侧 clamp（lib/format.js clamp），schema 只声明类型与缺省。
 * identity_scope 的值域（'assistant' | 'all'）由代码校验（schema 宽 string，避免 union）。
 */
import z from '@deepseek-ai/schemastery'

export const Config = z.object({
  /** 参谋长专用工作区（绝对路径）；该目录下的会话注入参谋长身份。 */
  assistant_workspace: z.string().default('D:\\DSH助理'),
  /** 加载时自动创建参谋长工作区（目录 + DSH 工作区注册）。 */
  auto_create_assistant_workspace: z.boolean().default(true),
  /** 身份注入范围：'assistant'（仅参谋长工作区，缺省）| 'all'（所有 Agent 会话）。 */
  identity_scope: z.string().default('assistant'),
  /** 记忆 boot 段字符上限（会话首次 assembly 截断）。 */
  memory_boot_chars: z.number().default(2000),
  /** assistant_recall 缺省返回条数上限。 */
  max_recall: z.number().default(8),
  /** 启动参谋长独立浮窗（复用 orb 缓存的 Electron；找不到时只 warn）。 */
  ui_enabled: z.boolean().default(true),
  /** 浮窗置顶。 */
  ui_always_on_top: z.boolean().default(true),
  /** 浮窗初始尺寸（像素）。 */
  ui_width: z.number().default(420),
  ui_height: z.number().default(720),
})
