/**
 * personal-core Config schema（P0 + P4-B dispatch）。
 *
 * 设置页可见字段标 .volatile()：
 *   - settings.describe() 只收录「至少有一个 volatile 字段」的插件（volatileForm 判定）；
 *   - settings.mutate() 只允许写 volatile path（否则 "Config field ... is not volatile"）。
 * 其余 ui_enabled / ui_width / ui_height 不是设置页字段，保持普通字段。
 * 代码读取统一走 lib/config-value.js 的 readConfigValue（.get() 双面兼容）。
 *
 * 纪律：dispatch 整个对象 volatile，数组字段（allowed_models / allow_cwd_roots）
 * 的**元素内不加 volatile**（数组元素内 volatile 会在 parse/调用期抛
 * "volatile fields require a fixed object path without an enclosing volatile field"）。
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
  /**
   * 设置页「工具开关」：列出的工具对参谋长会话隐藏（缺省空数组 = 全部开启）。
   * 覆盖全部已注册工具（不只 assistant_*）——host 侧在 agent/created 时用
   * tools.restrict({deny}) 对 chief 会话生效；未知/不可限制的名字会被忽略。
   * 存「关闭项」而非「开启项」，新工具加入后默认可用，不会被旧配置静默关掉。
   * 数组字段整体 volatile 合法；元素内不要加 volatile（见文件头纪律）。
   */
  disabled_tools: z.array(z.string()).default([]).volatile(),
  /**
   * 设置页工具清单（host 扫描 ctx.tools.view().knownNames 写回；只读展示用）。
   * 不落 descriptions：清单只用于渲染开关与分组，避免 Config 体积膨胀。
   */
  tools_catalog: z.array(z.string()).default([]).volatile(),
  /** 工具清单扫描时间（ISO；面板显示「扫描于 …」）。 */
  tools_catalog_at: z.string().default('').volatile(),
  /** fs 写类工具路径 guard：只允许指挥官工作区与 personal-core 记忆目录（P2.4）。 */
  fs_guard_writes: z.boolean().default(true).volatile(),
  /**
   * P6.10 参谋长执行权（默认关闭，用户显式开启）。
   * false 时：chief 会话的 pwsh/terminal_* 等执行类工具被 restrict 隐藏 + guard 执行级阻断；
   * true 时：不追加这类限制（权限仍受会话沙箱/审批策略约束）。
   */
  allow_exec: z.boolean().default(false).volatile(),
  /**
   * P4-B 子会话派发配置（设置页可编辑）。
   * 对象整体 volatile；数组字段不要逐元素加 volatile。
   */
  dispatch: z.object({
    /** assistant_dispatch 总开关（assistant_run 不受影响）。 */
    enabled: z.boolean().default(true),
    /** 派发默认模型 provider/model；两者都非空才生效，否则继承父会话。 */
    default_provider: z.string().default(''),
    default_model: z.string().default(''),
    /** 指定模型路由时的默认思考等级。 */
    default_reasoning_effort: z.union(['off', 'low', 'high', 'max']).default('high'),
    /** 模型白名单，形如 provider/model；空数组=不限。 */
    allowed_models: z.array(z.string()).default([]),
    /** 子会话深度默认值/上限（1..3）。 */
    max_depth: z.number().step(1).min(1).max(3).default(2),
    /** 派发超时秒数（到点尽力 dispose 子会话）。 */
    timeout_sec: z.number().step(1).min(60).max(3600).default(900),
    /** cwd 白名单根目录；空数组=参谋长工作区 + 全部项目目录。 */
    allow_cwd_roots: z.array(z.string()).default([]),
    /** 是否强制 assistant_dispatch 必须给 description。 */
    require_description: z.boolean().default(false),
  }).default({
    enabled: true,
    default_provider: '',
    default_model: '',
    default_reasoning_effort: 'high',
    allowed_models: [],
    max_depth: 2,
    timeout_sec: 900,
    allow_cwd_roots: [],
    require_description: false,
  }).volatile(),
  /** P4-D 专属技能体系开关（技能目录 ~/.dsh/personal-core/skills）。 */
  skills_enabled: z.boolean().default(true).volatile(),
  /** P7-G1 跨会话投递总开关（设置页「跨会话」）。关闭后 assistant_session_send 直接拒绝。 */
  session_send_enabled: z.boolean().default(true).volatile(),
  /** P7-G1 是否要求二次确认（true = 真投递必须带 confirmed_by_user；false = 允许模型直接投递，仍建议先 dry-run）。 */
  session_send_confirm: z.boolean().default(true).volatile(),
  /**
   * @deprecated P7.1 白名单已取消（2026-12-10 用户裁决：桥接全局可见）。
   * 字段保留只为兼容已有配置文件的解析；当前代码不读取、不限制。
   */
  session_send_allow_workspaces: z.array(z.string()).default([]).volatile(),
  /**
   * @deprecated P7.1 双向桥白名单已取消（2026-12-10 用户裁决：任意第一层会话可用）。
   * 字段保留只为兼容已有配置文件的解析；当前代码不读取、不限制。
   */
  session_bridge_peers: z.array(z.string()).default([]).volatile(),
  /**
   * P4-C 局域网 DSH 调度（设置页「局域网调度」）。
   * 只读走 A 的 3091 状态面板；写口走 A 的 3093（需 A 侧部署 http-write-api）。
   * token 只从配置读取、只进 x-lan-token 头，绝不回显/落日志。
   */
  lan: z.object({
    enabled: z.boolean().default(true),
    /** 写口总开关（默认只读）。 */
    allow_write: z.boolean().default(false),
    /**
     * @deprecated 明文 token（兼容旧配置）。新配置请用 `token_ref` 指向
     * `ctx.credentials` 里的凭据名；明文仅在 token_ref 取不到时回落，
     * 且 assistant_lan 返回会带 `token_source: "plaintext"` 警告。
     */
    token: z.string().default(''),
    /** 凭据引用名（如 `LAN_SCHED_TOKEN`），经 ctx.credentials 解析，不落 Config 明文。 */
    token_ref: z.string().default(''),
    base_url: z.string().default('http://192.168.3.23:3091'),
    /** 写口基址；空=按 base_url 主机名 + 3093 推导。 */
    write_base_url: z.string().default(''),
    timeout_ms: z.number().step(1).min(500).max(60000).default(5000),
    write_timeout_ms: z.number().step(1).min(1000).max(120000).default(15000),
    /** 节点表；空=内置 a/b/c/d 四节点。 */
    nodes: z.array(z.object({
      id: z.string(),
      label: z.string(),
      base_url: z.string(),
      coordinator: z.boolean(),
    })).default([]),
  }).default({
    enabled: true,
    allow_write: false,
    token: '',
    token_ref: '',
    base_url: 'http://192.168.3.23:3091',
    write_base_url: '',
    timeout_ms: 5000,
    write_timeout_ms: 15000,
    nodes: [],
  }).volatile(),
  /**
   * P4-E 主动值守（设置页「值守」）。D2=专用值守会话 + 60s 心跳。
   * **默认关闭（opt-in）**：只有显式 enabled=true 才挂工具与起心跳，避免插件
   * 一加载就自动巡检（审计 M-1）。
   * 自动动作仅限只读巡检/汇总/提醒；写操作与对外发送必须人工。
   */
  watch: z.object({
    enabled: z.boolean().default(false),
    interval_sec: z.number().step(1).min(60).max(3600).default(60),
    daily_budget: z.number().step(1).min(1).max(200).default(20),
    /** 静默时段 "23:00-08:00"；空=无。 */
    quiet_hours: z.string().default(''),
    /** 专用值守会话 id（空=按 title 查找或新建 chief 子会话）。 */
    session_id: z.string().default(''),
    /** 值守会话的父 chief 会话 id（空=不新建，投递到自身会话）。 */
    parent_session_id: z.string().default(''),
    /** 新建值守会话的 agentPreset（缺省 chief；空字符串=不指定 preset）。 */
    target_preset: z.string().default('chief'),
    title: z.string().default('值守'),
    cwd: z.string().default(''),
    name: z.string().default('watch'),
    max_events_bytes: z.number().step(1024).min(65536).max(67108864).default(2097152),
  }).default({
    enabled: false,
    interval_sec: 60,
    daily_budget: 20,
    quiet_hours: '',
    session_id: '',
    parent_session_id: '',
    target_preset: 'chief',
    title: '值守',
    cwd: '',
    name: 'watch',
    max_events_bytes: 2097152,
  }).volatile(),
  /** 启动参谋长独立浮窗（复用 orb 缓存的 Electron；找不到时只 warn）。 */
  ui_enabled: z.boolean().default(true),
  /** 浮窗置顶。 */
  ui_always_on_top: z.boolean().default(true).volatile(),
  /** 浮窗初始尺寸（像素）。 */
  ui_width: z.number().default(420),
  ui_height: z.number().default(720),
})
