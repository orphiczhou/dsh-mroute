/**
 * personal-core 浏览器半：DSH 原生设置页「参谋长」分区（P1.1 A 设置半）。
 *
 * 挂载：settings.section slot（仿 plugin-mroute/client.js；dsh-orb order:25 运行实证）。
 * 数据链路：remote.settings.describe() 读镜像（桌面端返回 {ok,value} 信封，数据在 value.namespaces）
 *   → 找 ns='personal-core' → 草稿编辑 → remote.settings.mutate('personal-core', ops, revision)
 *   → SETTINGS_CONFLICT 冲突重拉镜像，不覆盖他人修改。
 *
 * 只编辑 6 个 Config 字段（assistant_workspace / identity_scope / memory_boot_chars / max_recall /
 * auto_create_assistant_workspace / ui_always_on_top）；ui_enabled / ui_width / ui_height 由浮窗半
 * 持有，本面板不读不写（mutate 只 set 这 6 条 path，其余键原样保留）。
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
    })

    /** 身份注入范围闭集（schema 宽 string，值域由 lib/assistant-scope.js 解释）。 */
    const IDENTITY_SCOPES = ['assistant', 'all']
    const LIMITS = Object.freeze({
      memory_boot_chars: { min: 200, max: 20000 },
      max_recall: { min: 1, max: 20 },
    })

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
      }
    }

    /** 保存 ops：6 条 set；不触碰 ui_enabled / ui_width / ui_height 等其它键。 */
    function buildSaveOps(form) {
      return [
        { op: 'set', path: ['assistant_workspace'], value: String(form.assistant_workspace).trim() },
        { op: 'set', path: ['identity_scope'], value: form.identity_scope },
        { op: 'set', path: ['memory_boot_chars'], value: Math.trunc(form.memory_boot_chars) },
        { op: 'set', path: ['max_recall'], value: Math.trunc(form.max_recall) },
        { op: 'set', path: ['auto_create_assistant_workspace'], value: form.auto_create_assistant_workspace === true },
        { op: 'set', path: ['ui_always_on_top'], value: form.ui_always_on_top === true },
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
      return h('div', { className: 'pc-set' },
        h('header', { className: 'pc-hero' },
          h('h2', { className: 'pc-title' }, LABEL),
          h('p', { className: 'pc-intro' }, '参谋长（personal core）的身份注入、记忆与工作区。保存后写入 personal-core 配置，不需要重启 DSH；新会话或浮窗重载后生效。')),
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
          })),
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
    }
    return module.exports
  },
})
