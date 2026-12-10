/**
 * personal-core 浏览器半：DSH 原生设置页「参谋长」分区（P1.1 A 设置半）。
 *
 * 挂载：settings.section slot（仿 plugin-mroute/client.js；dsh-orb order:25 运行实证）。
 * 数据链路：remote.settings.describe() 读镜像（桌面端返回 {ok,value} 信封，数据在 value.namespaces）
 *   → 找 ns='personal-core' → 草稿编辑 → remote.settings.mutate('personal-core', ops, revision)
 *   → SETTINGS_CONFLICT 冲突重拉镜像，不覆盖他人修改。
 *
 * 只编辑 personal-core 的设置子集（工作区/身份/记忆/置顶/工具开关/局域网；
 * ui_enabled / ui_width / ui_height 由浮窗半持有，本面板不读不写）。
 *
 * 红线：
 * - 不展示、不写任何密钥；不 import 宿主内部模块；React 仅 require('react')。
 * - 样式只用 --dsw-alias-* / --dsw-static-* 主题变量；类名 pc- 前缀；控件自写。
 * - 降级：ctx.remote.settings 缺失时 apply 直接返回，不注册不报错（幂等激活）。
 *
 * exports.__pc 为纯函数 + 常量的只读测试面（非插件契约），供 selfcheck/settings.test.mjs 直测。
 */
window.__ModuleLoader__.load({
  id: '@local/dsh-personal-core',
  factory: (require) => {
    const module = { exports: {} }
    const exports = module.exports
    Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' })
    const React = require('react')
    const h = React.createElement

    // ── 常量（镜像 lib/config-schema.js；host 为权威，此处只用于缺省值/下拉与范围校验）──
    const NS = 'personal-core'
    const SECTION_ID = 'personal-core'
    const ORDER = 19
    const LABEL = '参谋长'

    const DEFAULTS = Object.freeze({
      assistant_workspace: 'D:\\DSH助理',
      identity_scope: 'assistant',
      memory_boot_chars: 2000,
      max_recall: 8,
      auto_create_assistant_workspace: true,
      ui_always_on_top: true,
      disabled_tools: [],
      tools_catalog: [],
      tools_catalog_at: '',
      session_send_enabled: true,
      session_send_confirm: true,
      lan_enabled: true,
      lan_allow_write: false,
      lan_token_ref: '',
      lan_base_url: 'http://192.168.3.23:3091',
      lan_write_base_url: '',
      lan_timeout_ms: 5000,
      lan_write_timeout_ms: 15000,
      allow_exec: false,
    })

    /** 身份注入范围闭集（schema 宽 string，值域由 lib/assistant-scope.js 解释）。 */
    const IDENTITY_SCOPES = ['assistant', 'all']
    const LIMITS = Object.freeze({
      memory_boot_chars: { min: 200, max: 20000 },
      max_recall: { min: 1, max: 20 },
    })

    /** 工具开关目录：与 index.js 的注册表同名；勾选=可见/可用，取消=不注册。 */
    const TOOL_CATALOG = Object.freeze([
      { id: 'assistant_project', label: '项目册', hint: '登记项目路径与说明' },
      { id: 'assistant_goal', label: '目标', hint: '给项目立目标' },
      { id: 'assistant_dispatch', label: '派发子会话', hint: '派一次性子会话（派发）' },
      { id: 'assistant_run', label: '启动项目', hint: '在项目里跑持续会话' },
      { id: 'assistant_continue', label: '续接会话', hint: '继续既有子会话' },
      { id: 'assistant_remember', label: '写入记忆', hint: '把结论写进长期记忆' },
      { id: 'assistant_recall', label: '回忆', hint: '检索长期记忆' },
      { id: 'assistant_brief', label: '会话简报', hint: '生成/读取会话简报' },
      { id: 'assistant_skill', label: '技能清单', hint: '列出/读取专属技能' },
      { id: 'assistant_skill_index', label: '技能索引', hint: '重建技能索引' },
      { id: 'assistant_skill_run', label: '技能执行', hint: '执行已确认技能的脚本' },
      { id: 'assistant_watch', label: '值守', hint: '值守开关打开时才存在' },
      { id: 'assistant_lan', label: '局域网调度', hint: 'LAN 节点状态/写口' },
    ])

    /** assistant_* 中文标签（目录只给名字，标签按此表补；其它工具显示原名）。 */
    const SESSION_TOOL_LABELS = Object.freeze({
      read: '读取文件',
      write: '写入文件',
      edit: '编辑文件',
      glob: '文件匹配',
      grep: '内容搜索',
      pwsh: '命令行',
      working_directory: '工作目录',
      todo_write: '待办清单',
      ask_user_question: '询问用户',
      web_search: '联网搜索',
      web_fetch: '抓取网页',
      load_workspace_dependencies: '依赖路径',
    })
    const TOOL_LABELS = Object.freeze({
      ...Object.fromEntries(TOOL_CATALOG.map((tool) => [tool.id, tool.label])),
      ...SESSION_TOOL_LABELS,
    })

    /**
     * 工具分组规则（顺序即展示顺序）：越靠前越先匹配，`match` 对工具名生效。
     * host 扫描出的真实工具面（185+）按前缀归入十类；未知前缀落「其他」。
     */
    const TOOL_GROUPS = Object.freeze([
      { title: '参谋长专属', match: /^assistant_/ },
      { title: '元方法论', match: /^ma_/ },
      { title: '树式调度', match: /^tree_/ },
      { title: '流程与固化', match: /^(flow_|keeper_)/ },
      { title: '模型路由与额度', match: /^(model_route_|model_eval_|quota_)/ },
      { title: '会话与协作', match: /^(session_|subagent|send_message|list_agents|wait_agent|team_)/ },
      { title: '桌面与终端', match: /^(windows_|terminal_|user_terminal_|job_)/ },
      {
        title: '文件与基础',
        match: /^(read|write|edit|glob|grep|pwsh|working_directory|todo_write|ask_user_question|web_search|web_fetch|load_workspace_dependencies|skill)$/,
        note: '会话内置工具：开关=执行级阻断（不改变工具面）；其余大类=从工具面隐藏',
      },
      {
        title: '技能与外部',
        match: /^(create_skill|feishu_send|ralph|self_spec|present|plugin_|cordis_|schedule_|office|mcp__|skill)/,
      },
      { title: 'RSI 自改进', match: /^rsi_/ },
      { title: '上下文管理', match: /^(compress|decompress|search_context|acp_)/ },
    ])

    /** 工具名 → 中文标签（没登记的返回原名）。 */
    function labelForTool(id) {
      return TOOL_LABELS[id] || id
    }

    /**
     * 真实工具清单 → 分组（保持输入顺序；空组不返回）。
     * 纯函数，selfcheck 直测：分组必须是全集的划分，未知前缀落「其他」。
     */
    function groupTools(names) {
      const buckets = TOOL_GROUPS.map((group) => ({ title: group.title, tools: [] }))
      const other = { title: '其他', tools: [] }
      for (const raw of Array.isArray(names) ? names : []) {
        if (typeof raw !== 'string' || raw.trim() === '') continue
        const name = raw.trim()
        const index = TOOL_GROUPS.findIndex((group) => group.match.test(name))
        if (index >= 0) buckets[index].tools.push(name)
        else other.tools.push(name)
      }
      const groups = buckets.filter((group) => group.tools.length > 0)
      if (other.tools.length > 0) groups.push(other)
      return groups
    }

    // ── 纯函数（selfcheck 直测；见 exports.__pc）──

    function messageOf(error) {
      return error instanceof Error ? error.message : String(error)
    }

    function toNumber(value, fallback) {
      const n = Number(value)
      return Number.isFinite(n) ? n : fallback
    }

    /** 数字输入框空串不能落成 0（Number('') === 0），统一回 NaN 让校验拦下。 */
    function parseNumber(raw) {
      if (typeof raw !== 'string' || raw.trim() === '') return Number.NaN
      const n = Number(raw)
      return Number.isFinite(n) ? n : Number.NaN
    }

    /**
     * 远端调用信封解包（桌面端实测：`dsh-app://app` 下 settings.describe() 解析出 `{ok, value}`）。
     * ok === false → 抛带 code/name 的 Error（保留 conflict 分类）；非信封形态原样返回（向前兼容）。
     */
    function unwrapResult(response) {
      if (response && typeof response === 'object' && 'ok' in response) {
        if (response.ok === false) {
          const detail = response.error && typeof response.error === 'object' ? response.error : {}
          const error = new Error(typeof detail.message === 'string' ? detail.message : String(response.error))
          if (typeof detail.code === 'string') error.code = detail.code
          if (typeof detail.name === 'string') error.name = detail.name
          throw error
        }
        return response.value
      }
      return response
    }

    /** SETTINGS_CONFLICT / RemoteError("settings/conflict") 分类（与 plugin-mroute 同口径）。 */
    function isConflictError(error) {
      if (error && error.code === 'settings/conflict') return true
      if (error && error.name === 'SettingsConflictError') return true
      return false
    }

    /** describe 镜像的单个 namespace view → 可编辑 form（缺字段回落 schema 缺省）。 */
    function formFromView(view) {
      const value = view && typeof view.value === 'object' && view.value !== null ? view.value : {}
      return {
        assistant_workspace: typeof value.assistant_workspace === 'string' && value.assistant_workspace.trim() !== ''
          ? value.assistant_workspace
          : DEFAULTS.assistant_workspace,
        identity_scope: IDENTITY_SCOPES.includes(value.identity_scope) ? value.identity_scope : DEFAULTS.identity_scope,
        memory_boot_chars: toNumber(value.memory_boot_chars, DEFAULTS.memory_boot_chars),
        max_recall: toNumber(value.max_recall, DEFAULTS.max_recall),
        auto_create_assistant_workspace: value.auto_create_assistant_workspace !== false,
        ui_always_on_top: value.ui_always_on_top !== false,
        disabled_tools: Array.isArray(value.disabled_tools)
          ? value.disabled_tools.filter((name) => typeof name === 'string' && name.trim() !== '')
          : [],
        tools_catalog: Array.isArray(value.tools_catalog)
          ? value.tools_catalog.filter((name) => typeof name === 'string' && name.trim() !== '')
          : [],
        tools_catalog_at: typeof value.tools_catalog_at === 'string' ? value.tools_catalog_at : '',
        // P7-G1 跨会话：总开关/二次确认（2026-12-10 起不再有工作区白名单，桥接全局可见）。
        session_send_enabled: value.session_send_enabled !== false,
        session_send_confirm: value.session_send_confirm !== false,
        // LAN 分组：保留原始 lan 对象（含 token/nodes 等本页不编辑的键），保存时整体合并回去。
        lan_raw: value.lan && typeof value.lan === 'object' && !Array.isArray(value.lan) ? value.lan : {},
        lan_enabled: !value.lan || value.lan.enabled !== false,
        lan_allow_write: Boolean(value.lan && value.lan.allow_write === true),
        lan_token_ref: typeof value.lan?.token_ref === 'string' ? value.lan.token_ref : '',
        lan_base_url: typeof value.lan?.base_url === 'string' && value.lan.base_url.trim() !== ''
          ? value.lan.base_url
          : DEFAULTS.lan_base_url,
        lan_write_base_url: typeof value.lan?.write_base_url === 'string' ? value.lan.write_base_url : '',
        lan_timeout_ms: toNumber(value.lan?.timeout_ms, DEFAULTS.lan_timeout_ms),
        lan_write_timeout_ms: toNumber(value.lan?.write_timeout_ms, DEFAULTS.lan_write_timeout_ms),
        allow_exec: value.allow_exec === true,
      }
    }

    /** 保存 ops：8 条 set（LAN 整对象合并，保留 token/nodes 等未编辑键）；不触碰 ui_* 等其它键。 */
    function buildSaveOps(form) {
      const lanRaw = form.lan_raw && typeof form.lan_raw === 'object' && !Array.isArray(form.lan_raw) ? form.lan_raw : {}
      return [
        { op: 'set', path: ['assistant_workspace'], value: String(form.assistant_workspace).trim() },
        { op: 'set', path: ['identity_scope'], value: form.identity_scope },
        { op: 'set', path: ['memory_boot_chars'], value: Math.trunc(form.memory_boot_chars) },
        { op: 'set', path: ['max_recall'], value: Math.trunc(form.max_recall) },
        { op: 'set', path: ['auto_create_assistant_workspace'], value: form.auto_create_assistant_workspace === true },
        { op: 'set', path: ['ui_always_on_top'], value: form.ui_always_on_top === true },
        { op: 'set', path: ['disabled_tools'], value: Array.isArray(form.disabled_tools) ? [...form.disabled_tools] : [] },
        { op: 'set', path: ['allow_exec'], value: form.allow_exec === true },
        {
          op: 'set',
          path: ['session_send_enabled'],
          value: form.session_send_enabled === true,
        },
        {
          op: 'set',
          path: ['session_send_confirm'],
          value: form.session_send_confirm === true,
        },
        {
          op: 'set',
          path: ['lan'],
          value: {
            ...lanRaw,
            enabled: form.lan_enabled === true,
            allow_write: form.lan_allow_write === true,
            token_ref: String(form.lan_token_ref ?? '').trim(),
            base_url: String(form.lan_base_url ?? '').trim(),
            write_base_url: String(form.lan_write_base_url ?? '').trim(),
            timeout_ms: Math.trunc(form.lan_timeout_ms),
            write_timeout_ms: Math.trunc(form.lan_write_timeout_ms),
          },
        },
      ]
    }

    /** 客户端校验（只拦明显脏值；host schema 仍是最终守门）。返回中文错误串数组，空数组=可保存。 */
    function validateForm(form) {
      const errors = []
      const workspace = typeof form.assistant_workspace === 'string' ? form.assistant_workspace.trim() : ''
      if (workspace === '') errors.push('「参谋长工作区」不能为空（需要绝对路径）')
      if (!IDENTITY_SCOPES.includes(form.identity_scope)) {
        errors.push(`「身份注入范围」只能是 ${IDENTITY_SCOPES.join(' / ')}`)
      }
      const boot = form.memory_boot_chars
      const bootLimits = LIMITS.memory_boot_chars
      if (!Number.isInteger(boot) || boot < bootLimits.min || boot > bootLimits.max) {
        errors.push(`「记忆注入上限」需为 ${bootLimits.min}–${bootLimits.max} 的整数`)
      }
      const recall = form.max_recall
      const recallLimits = LIMITS.max_recall
      if (!Number.isInteger(recall) || recall < recallLimits.min || recall > recallLimits.max) {
        errors.push(`「回忆条数上限」需为 ${recallLimits.min}–${recallLimits.max} 的整数`)
      }
      const isHttpUrl = (text) => /^https?:\/\/\S+$/i.test(String(text ?? '').trim())
      if (!isHttpUrl(form.lan_base_url)) errors.push('「局域网面板地址」需为 http(s):// 开头的 URL')
      const writeUrl = String(form.lan_write_base_url ?? '').trim()
      if (writeUrl !== '' && !isHttpUrl(writeUrl)) errors.push('「写口地址」留空或填 http(s):// 开头的 URL')
      const lanTimeout = form.lan_timeout_ms
      if (!Number.isInteger(lanTimeout) || lanTimeout < 500 || lanTimeout > 60000) {
        errors.push('「面板超时」需为 500–60000 的整数（毫秒）')
      }
      const lanWriteTimeout = form.lan_write_timeout_ms
      if (!Number.isInteger(lanWriteTimeout) || lanWriteTimeout < 1000 || lanWriteTimeout > 120000) {
        errors.push('「写口超时」需为 1000–120000 的整数（毫秒）')
      }
      // 2026-12-10 起桥接全局可见，不再校验工作区白名单。
      return errors
    }

    // ── 渲染小件（无 hook 的纯渲染函数；只有 PersonalCoreSection 持有 hook 链）──

    function fieldLabel(zh, key) {
      return `${zh} · ${key}`
    }

    function hintOf(text) {
      return text ? h('span', { className: 'pc-hint' }, text) : null
    }

    function textField(props) {
      return h('label', { className: props.wide ? 'pc-field pc-field-wide' : 'pc-field' },
        h('span', { className: 'pc-field-label' }, props.label),
        h('input', {
          type: 'text',
          className: 'pc-input',
          value: typeof props.value === 'string' ? props.value : '',
          'aria-label': props.label,
          'data-pc-field': props.field,
          disabled: props.disabled === true,
          spellCheck: false,
          autoComplete: 'off',
          onChange: (event) => props.onChange(event?.target?.value ?? ''),
        }),
        hintOf(props.hint))
    }

    function selectField(props) {
      return h('label', { className: 'pc-field' },
        h('span', { className: 'pc-field-label' }, props.label),
        h('span', { className: 'pc-select-wrap' },
          h('select', {
            className: 'pc-input',
            value: props.value,
            'aria-label': props.label,
            'data-pc-field': props.field,
            disabled: props.disabled === true,
            onChange: (event) => props.onChange(event?.target?.value ?? ''),
          }, props.options.map((option) => h('option', { key: option.value, value: option.value }, option.label)))),
        hintOf(props.hint))
    }

    function numberField(props) {
      return h('label', { className: 'pc-field' },
        h('span', { className: 'pc-field-label' }, props.label),
        h('input', {
          type: 'number',
          className: 'pc-input',
          value: Number.isFinite(props.value) ? String(props.value) : '',
          min: props.min,
          max: props.max,
          step: 1,
          'aria-label': props.label,
          'data-pc-field': props.field,
          disabled: props.disabled === true,
          inputMode: 'numeric',
          onChange: (event) => props.onChange(parseNumber(event?.target?.value)),
        }),
        hintOf(props.hint))
    }

    function toggleField(props) {
      const checked = props.checked === true
      return h('div', { className: 'pc-toggle-row' },
        h('div', { className: 'pc-toggle-text' },
          h('span', { className: 'pc-field-label' }, props.label),
          hintOf(props.hint)),
        h('button', {
          type: 'button',
          className: checked ? 'pc-switch is-on' : 'pc-switch',
          role: 'switch',
          'aria-checked': checked ? 'true' : 'false',
          'aria-label': props.label,
          'data-pc-field': props.field,
          disabled: props.disabled === true,
          onClick: () => props.onChange(!checked),
        }))
    }

    // ── 设置分区 ────────────────────────────────────────────────────────────────

    function PersonalCoreSection(props) {
      const settings = props.settings
      const remote = props.remote

      const [phase, setPhase] = React.useState('loading')
      const [revision, setRevision] = React.useState(0)
      const [form, setForm] = React.useState(null)
      const [busy, setBusy] = React.useState(false)
      const [notice, setNotice] = React.useState('')
      const [error, setError] = React.useState('')
      const [saveErrors, setSaveErrors] = React.useState([])
      const [diag, setDiag] = React.useState('')
      const [toolQuery, setToolQuery] = React.useState('')
      const [expandedGroups, setExpandedGroups] = React.useState([])

      async function load() {
        try {
          const result = unwrapResult(await settings.describe())
          const namespaces = result && Array.isArray(result.namespaces) ? result.namespaces : []
          const nsView = namespaces.find((item) => item && item.ns === NS)
          if (!nsView) {
            // 只列 ns id（不含任何配置值/密钥），便于判断是未启用还是未暴露配置。
            setDiag(`namespaces: ${namespaces.map((item) => (item && item.ns !== undefined ? item.ns : '?')).join(', ') || '(none)'}`)
            setPhase('unavailable')
            return
          }
          setForm(formFromView(nsView))
          setRevision(typeof nsView.revision === 'number' ? nsView.revision : 0)
          setPhase('ready')
          setError('')
          setSaveErrors([])
        } catch (err) {
          setPhase('error')
          setError(messageOf(err))
        }
      }

      React.useEffect(() => {
        let cancelled = false
        void (async () => { if (!cancelled) await load() })()
        return () => { cancelled = true }
      }, [])

      // 其它入口（原生配置文件、别的窗口）改写本 ns → settings/document-updated 广播 → 重拉镜像。
      React.useEffect(() => {
        if (!remote || typeof remote.$on !== 'function') return undefined
        const off = remote.$on('settings/document-updated', (ns) => {
          if (ns !== NS || busy) return
          void load()
        })
        return typeof off === 'function' ? off : undefined
      }, [busy])

      function patch(key, value) {
        setForm((prev) => (prev ? { ...prev, [key]: value } : prev))
        setNotice('')
      }

      function onSave() {
        if (busy || !form) return
        const errors = validateForm(form)
        if (errors.length > 0) {
          setSaveErrors(errors)
          setNotice('')
          return
        }
        if (typeof settings.mutate !== 'function') {
          setError('当前 DSH 构建缺少 settings.mutate，无法保存（只能读取）。')
          return
        }
        setSaveErrors([])
        setBusy(true)
        setNotice('')
        setError('')
        const ops = buildSaveOps(form)
        let pending
        try {
          pending = settings.mutate(NS, ops, revision)
        } catch (err) {
          setBusy(false)
          setError(`保存失败：${messageOf(err)}`)
          return
        }
        // 先解包信封再分派：unwrapResult 抛错必须进错误分支（放在成功回调里会变成未处理拒绝）。
        Promise.resolve(pending).then((raw) => unwrapResult(raw)).then(
          (response) => {
            setBusy(false)
            if (response && typeof response === 'object' && response.value && typeof response.value === 'object') {
              setForm(formFromView(response))
              setRevision(typeof response.revision === 'number' ? response.revision : revision + 1)
            } else {
              // 返回值不含镜像时不臆造 revision，直接重读权威值。
              void load()
            }
            setNotice('已保存。新会话或浮窗重载后生效。')
          },
          (err) => {
            setBusy(false)
            if (isConflictError(err)) {
              // 冲突：重拉镜像覆盖本地草稿，不静默覆盖他人修改。
              void load().then(() => setNotice('设置已在别处修改，已重新加载，请确认后再保存。'))
              return
            }
            setError(`保存失败：${messageOf(err)}`)
          },
        )
      }

      if (phase === 'loading') {
        return h('div', { className: 'pc-set' }, h('p', { className: 'pc-muted' }, '正在读取 personal-core 配置…'))
      }
      if (phase === 'unavailable') {
        return h('div', { className: 'pc-set' },
          h('p', { className: 'pc-banner', role: 'status' }, '宿主没有暴露 personal-core 配置命名空间：插件可能未启用，或当前 DSH 构建不支持在设置页编辑。'),
          diag ? h('p', { className: 'pc-muted pc-diag' }, diag) : null)
      }
      if (phase === 'error') {
        return h('div', { className: 'pc-set' },
          h('p', { className: 'pc-error', role: 'alert' }, `读取设置失败：${error}`),
          h('button', { type: 'button', className: 'pc-button', onClick: () => { void load() } }, '重试'))
      }
      if (!form) {
        return h('div', { className: 'pc-set' }, h('p', { className: 'pc-muted' }, '暂无配置。'))
      }

      const disabled = busy
      // 真实工具面来自 host 扫描（tools_catalog）；尚未扫描时回落到内置 13 项，
      // 面板不因宿主缺席而空白。分组/搜索只影响展示，保存的仍是 disabled_tools。
      const catalog = form.tools_catalog.length > 0
        ? form.tools_catalog
        : TOOL_CATALOG.map((tool) => tool.id)
      const query = toolQuery.trim().toLowerCase()
      const filteredTools = query === ''
        ? catalog
        : catalog.filter((name) => name.toLowerCase().includes(query))
      const toolGroups = groupTools(filteredTools)
      const scannedAt = form.tools_catalog_at !== ''
        ? `扫描于 ${form.tools_catalog_at.replace('T', ' ').slice(0, 16)}`
        : '尚未扫描（重载插件后自动填充）'
      return h('div', { className: 'pc-set' },
        h('header', { className: 'pc-hero' },
          h('h2', { className: 'pc-title' }, LABEL),
          h('p', { className: 'pc-intro' }, '参谋长（personal core）的身份注入、记忆、工作区与工具开关。保存后写入 personal-core 配置，不需要重启 DSH；新会话或浮窗重载后生效。')),
        h('div', { className: 'pc-grid' },
          textField({
            field: 'assistant_workspace',
            label: fieldLabel('参谋长工作区', 'assistant_workspace'),
            value: form.assistant_workspace,
            hint: '该目录下的会话会被注入参谋长身份（身份注入范围为「仅参谋长工作区」时）。',
            wide: true,
            disabled,
            onChange: (value) => patch('assistant_workspace', value),
          }),
          selectField({
            field: 'identity_scope',
            label: fieldLabel('身份注入范围', 'identity_scope'),
            value: form.identity_scope,
            options: [
              { value: 'assistant', label: '仅参谋长工作区 · assistant' },
              { value: 'all', label: '所有 Agent 会话 · all' },
            ],
            hint: '「所有会话」会对每个 Agent 会话注入参谋长身份，慎用。',
            disabled,
            onChange: (value) => patch('identity_scope', value),
          }),
          numberField({
            field: 'memory_boot_chars',
            label: fieldLabel('记忆注入上限（字符）', 'memory_boot_chars'),
            value: form.memory_boot_chars,
            min: LIMITS.memory_boot_chars.min,
            max: LIMITS.memory_boot_chars.max,
            hint: '会话首次 assembly 时记忆段落最多截取的字符数（200–20000）。',
            disabled,
            onChange: (value) => patch('memory_boot_chars', value),
          }),
          numberField({
            field: 'max_recall',
            label: fieldLabel('回忆条数上限', 'max_recall'),
            value: form.max_recall,
            min: LIMITS.max_recall.min,
            max: LIMITS.max_recall.max,
            hint: 'assistant_recall 缺省返回条数（1–20）。',
            disabled,
            onChange: (value) => patch('max_recall', value),
          })),
        h('div', { className: 'pc-toggles' },
          toggleField({
            field: 'auto_create_assistant_workspace',
            label: fieldLabel('自动创建参谋长工作区', 'auto_create_assistant_workspace'),
            checked: form.auto_create_assistant_workspace,
            hint: '插件加载时自动创建目录并注册 DSH 工作区。',
            disabled,
            onChange: (value) => patch('auto_create_assistant_workspace', value),
          }),
          toggleField({
            field: 'ui_always_on_top',
            label: fieldLabel('浮窗置顶', 'ui_always_on_top'),
            checked: form.ui_always_on_top,
            hint: '参谋长独立浮窗启动时保持置顶（浮窗半消费该项）。',
            disabled,
            onChange: (value) => patch('ui_always_on_top', value),
          }),
          toggleField({
            field: 'allow_exec',
            label: fieldLabel('允许参谋长执行命令', 'allow_exec'),
            checked: form.allow_exec,
            hint: '默认关闭：参谋长会话的 pwsh/终端类工具被隐藏并在执行层阻断。开启后仅「不追加该类限制」，仍受会话沙箱与审批策略约束。',
            disabled,
            onChange: (value) => patch('allow_exec', value),
          })),
        h('section', { className: 'pc-lan', 'aria-label': '局域网调度' },
          h('div', { className: 'pc-tools-head' },
            h('span', { className: 'pc-field-label' }, fieldLabel('局域网调度', 'lan')),
            h('span', { className: 'pc-hint' },
              '只读走协调者的 3091 状态面板；写口走 3093（需协调者部署 http-write-api 并配置 token）。token 不在本页回显：填宿主凭据名，由 ctx.credentials 解析；留空=不启用写口。')),
          h('div', { className: 'pc-toggles' },
            toggleField({
              field: 'lan_enabled',
              label: fieldLabel('启用局域网工具', 'lan.enabled'),
              checked: form.lan_enabled,
              hint: '关闭后 assistant_lan 不再注册（本页设置保留）。',
              disabled,
              onChange: (value) => patch('lan_enabled', value),
            }),
            toggleField({
              field: 'lan_allow_write',
              label: fieldLabel('允许提交任务（写口）', 'lan.allow_write'),
              checked: form.lan_allow_write,
              hint: '开启后参谋长可向协调者提交/撤销任务；需 token_ref 有值。默认只读。',
              disabled,
              onChange: (value) => patch('lan_allow_write', value),
            })),
          h('div', { className: 'pc-grid' },
            textField({
              field: 'lan_token_ref',
              label: fieldLabel('写口 token 凭据名', 'lan.token_ref'),
              value: form.lan_token_ref,
              hint: '例：LAN_SCHED_TOKEN；值为凭据内容，不写进配置文件。',
              wide: true,
              disabled,
              onChange: (value) => patch('lan_token_ref', value),
            }),
            textField({
              field: 'lan_base_url',
              label: fieldLabel('协调者面板地址', 'lan.base_url'),
              value: form.lan_base_url,
              hint: '例：http://192.168.3.23:3091（只读状态）。',
              wide: true,
              disabled,
              onChange: (value) => patch('lan_base_url', value),
            }),
            textField({
              field: 'lan_write_base_url',
              label: fieldLabel('写口地址（可空）', 'lan.write_base_url'),
              value: form.lan_write_base_url,
              hint: '空=按面板主机名推导 :3093。',
              wide: true,
              disabled,
              onChange: (value) => patch('lan_write_base_url', value),
            }),
            numberField({
              field: 'lan_timeout_ms',
              label: fieldLabel('面板超时（毫秒）', 'lan.timeout_ms'),
              value: form.lan_timeout_ms,
              min: 500,
              max: 60000,
              hint: '只读状态请求超时。',
              disabled,
              onChange: (value) => patch('lan_timeout_ms', value),
            }),
            numberField({
              field: 'lan_write_timeout_ms',
              label: fieldLabel('写口超时（毫秒）', 'lan.write_timeout_ms'),
              value: form.lan_write_timeout_ms,
              min: 1000,
              max: 120000,
              hint: '提交/查询任务请求超时。',
              disabled,
              onChange: (value) => patch('lan_write_timeout_ms', value),
            }))),
        h('section', { className: 'pc-lan', 'aria-label': '跨会话' },
          h('div', { className: 'pc-tools-head' },
            h('span', { className: 'pc-field-label' }, fieldLabel('跨会话', 'session_send')),
            h('span', { className: 'pc-hint' },
              '参谋长 / 任意第一层会话可以读取任意会话最近几轮、并经用户确认后代传一条文本（assistant_session_read / assistant_session_send）。目标全局可见，不限制工作区；真投递会加「来自参谋长会话…非用户本人输入」标记、写审计并限流（同一目标 60 秒最多 3 条）。')),
          h('div', { className: 'pc-toggles' },
            toggleField({
              field: 'session_send_enabled',
              label: fieldLabel('允许跨会话投递', 'session_send_enabled'),
              checked: form.session_send_enabled,
              hint: '关闭后 assistant_session_send 直接拒绝（只读的 assistant_session_read 不受影响）。',
              disabled,
              onChange: (value) => patch('session_send_enabled', value),
            }),
            toggleField({
              field: 'session_send_confirm',
              label: fieldLabel('投递需要用户确认', 'session_send_confirm'),
              checked: form.session_send_confirm,
              hint: '开启（推荐）：真投递必须带 confirmed_by_user=true。关闭后模型可直接投递，仍建议先 dry-run。',
              disabled,
              onChange: (value) => patch('session_send_confirm', value),
            }))),
        h('section', { className: 'pc-tools', 'aria-label': '工具开关' },
          h('div', { className: 'pc-tools-head' },
            h('span', { className: 'pc-field-label' }, fieldLabel('工具开关', 'disabled_tools')),
            h('span', { className: 'pc-hint' },
              `共 ${catalog.length} 个工具 · 已关闭 ${form.disabled_tools.length} 个 · ${scannedAt}。按大类开关：每个大类对应一个插件注册的一组工具（分组只是展示归类，不是 DSH 官方分类）；点击右侧按钮整组开关，点「明细」可单独勾选。保存后对参谋长会话生效（已打开会话从下一个 turn 起可见）。`)),
          h('input', {
            type: 'search',
            className: 'pc-input pc-tools-search',
            placeholder: '搜索工具名…',
            value: toolQuery,
            disabled,
            'aria-label': '搜索工具',
            'data-pc-field': 'tool-search',
            spellCheck: false,
            onChange: (event) => setToolQuery(event?.target?.value ?? ''),
          }),
          toolGroups.length === 0
            ? h('p', { className: 'pc-muted' }, '没有匹配的工具名。')
            : h('div', { className: 'pc-tools-scroll' },
              toolGroups.map((group) => {
                const ids = group.tools
                const offCount = ids.filter((id) => form.disabled_tools.includes(id)).length
                const allOff = offCount === ids.length
                const state = allOff ? 'off' : offCount > 0 ? 'partial' : 'on'
                const open = toolQuery.trim() !== '' || expandedGroups.includes(group.title)
                return h('div', { key: group.title, className: `pc-tool-group is-${state}` },
                  h('div', { className: 'pc-tool-group-head' },
                    h('span', { className: 'pc-tool-group-title' }, group.title),
                    h('span', { className: 'pc-tool-group-count' }, `${ids.length} 个工具`),
                    h('span', { className: 'pc-tool-group-state' }, allOff ? '关' : offCount > 0 ? `关 ${offCount}` : '开'),
                    group.note ? h('span', { className: 'pc-tool-group-note' }, group.note) : null,
                    h('button', {
                      type: 'button',
                      className: `pc-group-switch is-${state}`,
                      disabled,
                      'data-pc-group': group.title,
                      title: allOff ? '开启该大类的全部工具' : '关闭该大类的全部工具',
                      onClick: () => patch('disabled_tools', allOff
                        ? form.disabled_tools.filter((name) => !ids.includes(name))
                        : Array.from(new Set([...form.disabled_tools, ...ids]))),
                    }, allOff ? '全部开启' : '全部关闭'),
                    h('button', {
                      type: 'button',
                      className: 'pc-link-button',
                      disabled,
                      'data-pc-group-toggle': group.title,
                      onClick: () => setExpandedGroups((prev) => (prev.includes(group.title)
                        ? prev.filter((title) => title !== group.title)
                        : [...prev, group.title])),
                    }, open ? '收起明细' : '明细')),
                  open
                    ? h('div', { className: 'pc-tool-grid' },
                      ids.map((id) => {
                        const enabled = !form.disabled_tools.includes(id)
                        const label = labelForTool(id)
                        return h('label', {
                          key: id,
                          className: enabled ? 'pc-tool-row is-on' : 'pc-tool-row',
                          title: id,
                        },
                          h('input', {
                            type: 'checkbox',
                            className: 'pc-tool-check',
                            checked: enabled,
                            disabled,
                            'data-pc-tool': id,
                            onChange: (event) => {
                              const next = event?.target?.checked === true
                              patch('disabled_tools', next
                                ? form.disabled_tools.filter((name) => name !== id)
                                : [...form.disabled_tools, id])
                            },
                          }),
                          h('span', { className: 'pc-tool-name' }, label),
                          label !== id ? h('code', { className: 'pc-tool-id' }, id) : null)
                      }))
                    : null)
              }))),
        saveErrors.length > 0
          ? h('div', { className: 'pc-error-block', role: 'alert' },
            saveErrors.map((message) => h('p', { key: message, className: 'pc-error' }, message)))
          : null,
        error ? h('p', { className: 'pc-error', role: 'alert' }, error) : null,
        notice ? h('p', { className: 'pc-saved', role: 'status' }, notice) : null,
        h('div', { className: 'pc-actions' },
          h('button', {
            type: 'button',
            className: 'pc-button pc-primary',
            'data-pc-action': 'save',
            disabled,
            onClick: onSave,
          }, busy ? '保存中…' : '保存')))
    }

    const style = `
/* personal-core settings section — theme tokens only, pc- prefixed classes */
.pc-set { display: flex; flex-direction: column; gap: 14px; width: 100%; max-width: 720px; min-width: 0; box-sizing: border-box; color: inherit; }
.pc-set p { margin: 0; color: color-mix(in srgb, currentColor 68%, transparent); font-size: 13px; line-height: 1.5; }
.pc-set h2 { margin: 0; }
.pc-hero { display: flex; flex-direction: column; gap: 4px; padding: 2px 0 4px; }
.pc-title { margin: 0; font-size: 22px; font-weight: 650; letter-spacing: -0.02em; line-height: 1.25; }
.pc-intro { margin: 0; font-size: 13px; line-height: 1.5; color: color-mix(in srgb, currentColor 62%, transparent); }
.pc-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)); gap: 12px 16px; align-items: start; min-width: 0; }
.pc-field { display: flex; flex-direction: column; gap: 6px; min-width: 0; font-size: 12px; }
.pc-field-wide { grid-column: 1 / -1; }
.pc-field-label { font-size: 12.5px; font-weight: 500; line-height: 1.4; color: color-mix(in srgb, currentColor 84%, transparent); overflow-wrap: anywhere; }
.pc-input {
  box-sizing: border-box; width: 100%; min-width: 0;
  border: 1px solid color-mix(in srgb, currentColor 16%, transparent); border-radius: 9px;
  background: color-mix(in srgb, currentColor 2.5%, transparent); color: inherit;
  font: inherit; font-size: 12.5px; line-height: 1.45; padding: 7px 10px;
  transition: border-color 120ms ease, box-shadow 120ms ease;
}
.pc-input:focus { outline: none; border-color: var(--dsw-alias-button-info-fill, #2f6fed); box-shadow: 0 0 0 3px color-mix(in srgb, var(--dsw-alias-button-info-fill, #2f6fed) 15%, transparent); }
.pc-textarea { resize: vertical; min-height: 68px; font-family: inherit; }
.pc-textarea:disabled { opacity: 0.6; }
.pc-select-wrap { position: relative; display: block; min-width: 0; }
.pc-select-wrap::after {
  content: ''; position: absolute; right: 13px; top: 50%; width: 6px; height: 6px;
  border-right: 1.5px solid currentColor; border-bottom: 1.5px solid currentColor;
  transform: translateY(-70%) rotate(45deg); opacity: 0.5; pointer-events: none;
}
.pc-select-wrap select.pc-input { appearance: none; -webkit-appearance: none; padding-right: 30px; cursor: pointer; background-color: var(--dsw-alias-bg-overlay, rgba(127, 127, 127, 0.08)); }
.pc-select-wrap option { background-color: var(--dsw-alias-bg-overlay, #ffffff); color: var(--dsw-alias-label-primary, #1f2329); }
.pc-hint { font-size: 11px; line-height: 1.5; color: color-mix(in srgb, currentColor 56%, transparent); }
.pc-toggles { display: flex; flex-direction: column; gap: 12px; border: 1px solid color-mix(in srgb, currentColor 9%, transparent); border-radius: 14px; padding: 14px 16px; }
.pc-lan { display: flex; flex-direction: column; gap: 12px; border: 1px solid color-mix(in srgb, currentColor 9%, transparent); border-radius: 14px; padding: 14px 16px; min-width: 0; }
.pc-lan .pc-toggles { border: 0; border-radius: 0; padding: 0; }
.pc-toggle-row { display: flex; align-items: flex-start; justify-content: space-between; gap: 14px; min-width: 0; }
.pc-toggle-text { display: flex; flex-direction: column; gap: 3px; min-width: 0; }
.pc-switch {
  width: 40px; height: 24px; border-radius: 999px; border: 0; padding: 0; flex: none; margin-top: 2px;
  background: color-mix(in srgb, currentColor 18%, transparent); position: relative;
  cursor: pointer; transition: background 160ms ease;
}
.pc-switch:hover:not(:disabled) { background: color-mix(in srgb, currentColor 26%, transparent); }
.pc-switch::after {
  content: ''; position: absolute; top: 3px; left: 3px; width: 18px; height: 18px;
  border-radius: 50%; background: var(--dsw-static-neutral-bluish-00, #fff);
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.2); transition: transform 140ms ease;
}
.pc-switch.is-on { background: var(--dsw-alias-button-info-fill, #2f6fed); }
.pc-switch.is-on::after { transform: translateX(16px); }
.pc-switch:focus-visible { outline: 2px solid var(--dsw-alias-button-info-fill, #2f6fed); outline-offset: 2px; }
.pc-switch:disabled { opacity: 0.55; cursor: default; }
.pc-tools { display: flex; flex-direction: column; gap: 10px; border: 1px solid color-mix(in srgb, currentColor 9%, transparent); border-radius: 14px; padding: 14px 16px; }
.pc-tools-head { display: flex; flex-direction: column; gap: 3px; min-width: 0; }
.pc-tools-search { flex: none; }
.pc-tools-scroll { display: flex; flex-direction: column; gap: 12px; max-height: 420px; overflow: auto; padding-right: 4px; }
.pc-tool-group { display: flex; flex-direction: column; gap: 8px; padding: 10px 12px; border: 1px solid color-mix(in srgb, currentColor 9%, transparent); border-radius: 11px; background: color-mix(in srgb, currentColor 1.5%, transparent); }
.pc-tool-group.is-off { opacity: 0.8; }
.pc-tool-group-head { display: flex; align-items: center; gap: 10px; min-width: 0; }
.pc-tool-group-title { font-size: 13px; font-weight: 600; letter-spacing: 0.01em; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.pc-tool-group-count { margin-right: auto; font-size: 11.5px; color: color-mix(in srgb, currentColor 55%, transparent); white-space: nowrap; }
.pc-tool-group-note { flex-basis: 100%; font-size: 11px; color: color-mix(in srgb, currentColor 50%, transparent); }
.pc-tool-group-state { font-size: 11px; padding: 1px 7px; border-radius: 999px; background: color-mix(in srgb, currentColor 7%, transparent); color: color-mix(in srgb, currentColor 66%, transparent); white-space: nowrap; }
.pc-tool-group.is-off .pc-tool-group-state { background: color-mix(in srgb, var(--dsw-alias-state-error-primary, #d92d20) 12%, transparent); color: var(--dsw-alias-state-error-primary, #d92d20); }
.pc-group-switch { border: 1px solid color-mix(in srgb, currentColor 18%, transparent); background: none; color: inherit; border-radius: 7px; padding: 4px 10px; font: inherit; font-size: 11.5px; line-height: 1.2; cursor: pointer; white-space: nowrap; }
.pc-group-switch:hover:not(:disabled) { background: color-mix(in srgb, currentColor 6%, transparent); }
.pc-group-switch.is-off { border-color: color-mix(in srgb, var(--dsw-alias-state-error-primary, #d92d20) 35%, transparent); color: var(--dsw-alias-state-error-primary, #d92d20); }
.pc-link-button { border: none; background: none; color: color-mix(in srgb, currentColor 62%, transparent); font: inherit; font-size: 11.5px; cursor: pointer; padding: 2px 4px; text-decoration: underline; text-underline-offset: 2px; white-space: nowrap; }
.pc-link-button:hover:not(:disabled) { color: inherit; }
.pc-group-switch:disabled, .pc-link-button:disabled { opacity: 0.55; cursor: default; }
.pc-tool-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(190px, 1fr)); gap: 8px 14px; max-height: 240px; overflow: auto; padding: 2px; }
.pc-tool-row {
  display: flex; align-items: center; gap: 8px; min-width: 0;
  padding: 7px 10px; border-radius: 9px; cursor: pointer;
  border: 1px solid color-mix(in srgb, currentColor 8%, transparent);
  background: color-mix(in srgb, currentColor 2%, transparent);
  font-size: 12.5px; line-height: 1.3;
}
.pc-tool-row:hover { border-color: color-mix(in srgb, currentColor 18%, transparent); }
.pc-tool-row:not(.is-on) { opacity: 0.62; }
.pc-tool-check { margin: 0; accent-color: var(--dsw-alias-button-info-fill, #2f6fed); flex: none; }
.pc-tool-name { font-weight: 500; white-space: nowrap; }
.pc-tool-id { margin-left: auto; font-size: 10.5px; opacity: 0.55; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pc-banner { display: flex; align-items: flex-start; gap: 8px; padding: 10px 12px; border: 1px solid color-mix(in srgb, currentColor 10%, transparent); border-radius: 10px; background: color-mix(in srgb, currentColor 2.5%, transparent); font-size: 12.5px; }
.pc-muted { color: color-mix(in srgb, currentColor 58%, transparent); font-size: 12px; }
.pc-diag { word-break: break-all; }
/* 状态色必须压过上面的 .pc-set p（0,1,1）：orb-quota 曾因 .dsh-orb-set p 覆盖错误色而从未变红，这里显式抬到 (0,2,1)。 */
.pc-set p.pc-error { color: var(--dsw-alias-state-error-primary, #d92d20); }
.pc-error-block { display: flex; flex-direction: column; gap: 4px; padding: 10px 12px; border: 1px solid color-mix(in srgb, var(--dsw-alias-state-error-primary, #d92d20) 40%, transparent); border-radius: 10px; background: color-mix(in srgb, var(--dsw-alias-state-error-primary, #d92d20) 8%, transparent); }
.pc-set p.pc-saved { color: var(--dsw-alias-state-success-primary, #12b76a); }
.pc-set p.pc-muted { color: color-mix(in srgb, currentColor 58%, transparent); }
.pc-actions { display: flex; justify-content: flex-end; gap: 8px; }
.pc-button {
  display: inline-flex; align-items: center; justify-content: center; gap: 6px;
  border: 1px solid color-mix(in srgb, currentColor 18%, transparent);
  background: color-mix(in srgb, currentColor 2%, transparent); color: inherit;
  border-radius: 8px; padding: 7px 12px; font: inherit; font-size: 12.5px; font-weight: 500;
  line-height: 1.2; white-space: nowrap; cursor: pointer;
  transition: background 120ms ease, border-color 120ms ease;
}
.pc-button:hover:not(:disabled) { background: color-mix(in srgb, currentColor 6%, transparent); border-color: color-mix(in srgb, currentColor 26%, transparent); }
.pc-button:focus-visible { outline: 2px solid var(--dsw-alias-button-info-fill, #2f6fed); outline-offset: 2px; }
.pc-button:disabled { opacity: 0.5; cursor: default; }
.pc-primary { background: var(--dsw-alias-button-info-fill, #2f6fed); border-color: transparent; color: var(--dsw-alias-label-primary-inverted, #fff); }
.pc-primary:hover:not(:disabled) { background: var(--dsw-alias-button-info-fill, #2f6fed); filter: brightness(1.06); }
@media (max-width: 620px) {
  .pc-grid { grid-template-columns: 1fr; }
  .pc-toggle-row { flex-direction: column; }
}
`

    // ── 注册 ────────────────────────────────────────────────────────────────────

    function apply(ctx) {
      // 降级容错（任务书 §要交付）：settings 服务缺席（旧 build / headless）→ 不注册不报错。
      const remote = ctx && ctx.remote
      if (!remote || !remote.settings || typeof remote.settings.describe !== 'function') return
      // 热重载时重写 <style> 节点，而非「存在即跳过」（避免旧规则残留）。
      let styleNode = document.getElementById('dsh-personal-core-settings-style')
      if (!styleNode) {
        styleNode = document.createElement('style')
        styleNode.id = 'dsh-personal-core-settings-style'
        document.head.append(styleNode)
      }
      styleNode.textContent = style
      ctx.slots.inject('settings.section', () => ctx.slots.register({
        name: 'settings.section',
        id: SECTION_ID,
        order: ORDER,
        label: () => LABEL,
        inject: () => ({ settings: remote.settings, remote }),
      }, PersonalCoreSection))
    }

    exports.apply = apply
    exports.inject = ['slots', 'remote', 'remote.settings']
    exports.__pc = {
      NS, SECTION_ID, ORDER, LABEL,
      DEFAULTS, IDENTITY_SCOPES, LIMITS,
      parseNumber, unwrapResult, isConflictError,
      formFromView, buildSaveOps, validateForm,
      TOOL_GROUPS, labelForTool, groupTools,
    }
    return module.exports
  },
})
