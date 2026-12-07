import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createContext, runInContext } from 'node:vm'
import test from 'node:test'
import assert from 'node:assert/strict'

/**
 * personal-core 设置半 selfcheck（node:vm 沙箱，仿 plugin-mroute/selfcheck/client.test.mjs）。
 *
 * 覆盖：①注册 settings.section 的 id/order/label；②describe 的 {ok,value} 信封解包 → 表单回填；
 * ③保存 ops 形状（6 条 set + revision）；④缺 remote.settings 时 apply 静默返回；
 * ⑤SETTINGS_CONFLICT 重拉镜像、不抛未处理拒绝；⑥范围校验拦截脏值；⑦命名空间缺席/describe 错误的降级。
 * 不覆盖（如实声明）：真实浏览器挂载、真机热更与持久化——需 lead reload 后目视。
 */

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')
const clientPath = join(root, 'client.js')

const fixtureValue = {
  assistant_workspace: 'D:\\DSH助理',
  identity_scope: 'assistant',
  memory_boot_chars: 2000,
  max_recall: 8,
  auto_create_assistant_workspace: true,
  ui_always_on_top: true,
  // 不属于本面板、但必须原样保留的键（保存只 set 6 条 path）。
  ui_enabled: true,
  ui_width: 420,
  ui_height: 720,
}

const fixtureView = { ns: 'personal-core', revision: 7, value: fixtureValue }

/**
 * 极简 React 假件：按「组件实例（函数名 + label/channel.id 身份）+ hook 序号」分配 state 槽位。
 * 本面板只有 PersonalCoreSection 一个带 hook 的组件，槽位序号 = hook 调用顺序，重渲染稳定。
 */
function loadClient({ withRemote = true, withSettings = true, namespaces = [fixtureView], describeResponse } = {}) {
  const stateSlots = new Map()
  const effects = new Map()
  const ran = new Set()
  const frames = []
  const rootFrame = { key: 'root', index: 0 }
  const currentFrame = () => frames[frames.length - 1] ?? rootFrame
  const takeSlot = (initial) => {
    const frame = currentFrame()
    const key = `${frame.key}#${frame.index++}`
    if (!stateSlots.has(key)) stateSlots.set(key, { current: initial })
    return stateSlots.get(key)
  }
  const React = {
    createElement(type, props, ...children) {
      const flat = children.flat(Infinity).filter((child) => child != null && child !== false && child !== true)
      if (typeof type !== 'function') return { type, props: props ?? {}, children: flat }
      const identity = props?.label || props?.field || props?.id || ''
      frames.push({ key: `${type.name || 'anon'}/${identity}`, index: 0 })
      try {
        return type(props ?? {})
      } finally {
        frames.pop()
      }
    },
    useState(initial) {
      const slot = takeSlot(initial)
      return [slot.current, (next) => { slot.current = typeof next === 'function' ? next(slot.current) : next }]
    },
    useEffect(effect) {
      const frame = currentFrame()
      const key = `${frame.key}#${frame.index++}`
      effects.set(key, effect)
    },
  }

  let registered
  let plugin
  const styleNodes = []
  const sandbox = {
    document: {
      documentElement: { lang: 'zh-CN' },
      getElementById: (id) => styleNodes.find((node) => node.id === id) ?? null,
      head: { append(node) { styleNodes.push(node) } },
      createElement: () => ({ id: '', textContent: '' }),
    },
    navigator: { language: 'zh-CN' },
    console,
  }
  sandbox.window = {
    __ModuleLoader__: {
      load(spec) {
        plugin = spec.factory((id) => {
          if (id === 'react') return React
          throw new Error(`unexpected module: ${id}`)
        })
        return plugin
      },
    },
  }
  runInContext(readFileSync(clientPath, 'utf8'), createContext(sandbox))

  const describeCalls = { count: 0 }
  const mutateCalls = []
  let mutateError = null
  let describeOverride = describeResponse
  const updatedHandlers = []
  const settings = {
    async describe() {
      describeCalls.count += 1
      if (describeOverride !== undefined) return describeOverride
      // 桌面端实测形状：远端方法解析出 {ok, value} 信封（数据在 value.namespaces）。
      return { ok: true, value: { writable: true, hasDocument: true, namespaces } }
    },
    async mutate(ns, ops, revision) {
      mutateCalls.push({ ns, ops, revision })
      if (mutateError) {
        const detail = typeof mutateError === 'string' ? { message: mutateError } : mutateError
        return { ok: false, error: { code: detail.code, name: detail.name, message: detail.message ?? String(detail.code ?? 'failed') } }
      }
      // 真机语义：响应带回「合并后的权威文档」，只改本次 set 的键，其余键原样保留。
      const next = { ...fixtureValue }
      for (const op of ops ?? []) {
        if (op?.op !== 'set' || !Array.isArray(op.path) || op.path.length !== 1) continue
        next[op.path[0]] = op.value
      }
      return { ok: true, value: { ns, revision: revision + 1, value: next } }
    },
  }
  const remote = {
    settings,
    $on(event, handler) {
      updatedHandlers.push({ event, handler })
      return () => {}
    },
  }
  const ctx = {
    remote: withRemote ? (withSettings ? remote : { $on: remote.$on }) : undefined,
    slots: {
      inject(_name, register) { register() },
      register(spec, Component) { registered = { spec, Component } },
      entries() { return [] },
    },
    effect(run) { return run() },
  }
  plugin.apply(ctx)

  function render() {
    rootFrame.index = 0
    return registered ? registered.Component(registered.spec.inject()) : null
  }
  async function flush() {
    for (let pass = 0; pass < 3; pass += 1) {
      let pending = false
      for (const [key, effect] of effects) {
        if (ran.has(key)) continue
        ran.add(key)
        pending = true
        await effect()
      }
      if (!pending) break
    }
    await settle()
  }
  async function settle() {
    for (let index = 0; index < 16; index += 1) await new Promise((resolve) => setTimeout(resolve, 0))
  }
  return {
    plugin,
    registered,
    settings,
    mutateCalls,
    describeCalls,
    styleNodes,
    render,
    flush,
    settle,
    updatedHandlers,
    setMutateError(next) { mutateError = next },
    setDescribeResponse(next) { describeOverride = next },
    setLang(next) { sandbox.document.documentElement.lang = next },
  }
}

function find(node, predicate, found = []) {
  if (!node || typeof node !== 'object') return found
  if (predicate(node)) found.push(node)
  for (const child of node.children ?? []) find(child, predicate, found)
  return found
}

function text(node) {
  if (typeof node === 'string') return node
  if (!node || typeof node !== 'object') return ''
  return (node.children ?? []).map(text).join('')
}

function call(page) {
  return JSON.parse(JSON.stringify(page.mutateCalls[0]))
}

// vm 里造出来的数组/对象属于另一个 realm，deepStrictEqual 会因原型不同而失败。
function plain(value) {
  return JSON.parse(JSON.stringify(value))
}

function saveButton(view) {
  const button = find(view, (node) => node.type === 'button' && node.props?.['data-pc-action'] === 'save')[0]
  assert.ok(button, '保存按钮存在')
  return button
}

function field(view, key) {
  const node = find(view, (item) => item.props?.['data-pc-field'] === key)[0]
  assert.ok(node, `字段 ${key} 存在`)
  return node
}

function captureUnhandled() {
  const seen = []
  const listener = (reason) => seen.push(reason)
  process.on('unhandledRejection', listener)
  return {
    seen,
    stop() { process.off('unhandledRejection', listener) },
  }
}

test('registers the 参谋长 section at settings.section with id/order/label', () => {
  const page = loadClient()
  assert.ok(page.registered, '已注册 slot')
  assert.equal(page.registered.spec.name, 'settings.section')
  assert.equal(page.registered.spec.id, 'personal-core')
  assert.equal(page.registered.spec.order, 19)
  assert.equal(page.registered.spec.label(), '参谋长')
  assert.deepEqual(Object.keys(page.plugin.__pc).includes('buildSaveOps'), true)
  assert.equal(page.plugin.__pc.NS, 'personal-core')
  // 浏览器半的 Cordis 服务面（与 mroute 同口径）
  assert.deepEqual(plain(page.plugin.inject), ['slots', 'remote', 'remote.settings'])
})

test('unwraps the {ok,value} describe envelope and backfills the six fields', async () => {
  const page = loadClient()
  page.render()
  await page.flush()
  const view = page.render()

  assert.equal(page.describeCalls.count, 1)
  assert.equal(field(view, 'assistant_workspace').props.value, 'D:\\DSH助理')
  assert.equal(field(view, 'identity_scope').props.value, 'assistant')
  assert.equal(field(view, 'memory_boot_chars').props.value, '2000')
  assert.equal(field(view, 'max_recall').props.value, '8')
  assert.equal(field(view, 'auto_create_assistant_workspace').props['aria-checked'], 'true')
  assert.equal(field(view, 'ui_always_on_top').props['aria-checked'], 'true')
  // 版面标题与说明可见
  assert.ok(find(view, (node) => node.type === 'h2' && text(node) === '参谋长').length === 1)
  assert.ok(text(view).includes('新会话或浮窗重载后生效'))
})

test('saves exactly six set ops with the describe revision', async () => {
  const page = loadClient()
  page.render()
  await page.flush()
  let view = page.render()

  field(view, 'assistant_workspace').props.onChange({ target: { value: 'D:\\DSH助理2' } })
  view = page.render()
  field(view, 'identity_scope').props.onChange({ target: { value: 'all' } })
  view = page.render()
  field(view, 'memory_boot_chars').props.onChange({ target: { value: '3000' } })
  view = page.render()
  field(view, 'auto_create_assistant_workspace').props.onClick()
  view = page.render()

  saveButton(view).props.onClick()
  await page.settle()

  assert.equal(page.mutateCalls.length, 1)
  const saved = call(page)
  assert.equal(saved.ns, 'personal-core')
  assert.equal(saved.revision, 7)
  assert.deepEqual(saved.ops.map((op) => op.op), ['set', 'set', 'set', 'set', 'set', 'set'])
  assert.deepEqual(saved.ops.map((op) => op.path.join('.')), [
    'assistant_workspace',
    'identity_scope',
    'memory_boot_chars',
    'max_recall',
    'auto_create_assistant_workspace',
    'ui_always_on_top',
  ])
  const byPath = Object.fromEntries(saved.ops.map((op) => [op.path.join('.'), op.value]))
  assert.equal(byPath.assistant_workspace, 'D:\\DSH助理2')
  assert.equal(byPath.identity_scope, 'all')
  assert.equal(byPath.memory_boot_chars, 3000)
  assert.equal(byPath.max_recall, 8, '未编辑字段按读回值保存')
  assert.equal(byPath.auto_create_assistant_workspace, false, '开关翻转')
  assert.equal(byPath.ui_always_on_top, true)

  view = page.render()
  assert.ok(find(view, (node) => node.props?.className === 'pc-saved').length === 1, '保存成功提示')
  assert.equal(field(view, 'memory_boot_chars').props.value, '3000', '用响应镜像回填')
})

test('applies silently when remote.settings is absent', () => {
  const noRemote = loadClient({ withRemote: false })
  assert.equal(noRemote.registered, undefined)
  const noSettings = loadClient({ withSettings: false })
  assert.equal(noSettings.registered, undefined)
  // 不抛错、不写样式节点即视为降级成功
  assert.equal(noRemote.styleNodes.length, 0)
  assert.equal(noSettings.styleNodes.length, 0)
})

test('on SETTINGS_CONFLICT re-reads the mirror, warns, and leaks no unhandled rejection', async () => {
  const page = loadClient()
  page.render()
  await page.flush()
  let view = page.render()
  const unhandled = captureUnhandled()
  try {
    page.setMutateError({ code: 'settings/conflict', message: 'settings changed elsewhere' })
    field(view, 'max_recall').props.onChange({ target: { value: '12' } })
    view = page.render()
    saveButton(view).props.onClick()
    await page.settle()
    await page.settle()

    assert.equal(page.describeCalls.count, 2, '冲突后重拉镜像')
    view = page.render()
    assert.ok(text(view).includes('设置已在别处修改'), '冲突提示可见')
    assert.equal(field(view, 'max_recall').props.value, '8', '草稿被权威镜像覆盖，不静默压掉他人修改')
    // 不抛未处理拒绝（更严格地说：本测试期间不得出现未处理拒绝）。
    await new Promise((resolve) => setTimeout(resolve, 10))
    assert.deepEqual(unhandled.seen.map(String), [])
  } finally {
    unhandled.stop()
  }
})

test('blocks out-of-range numbers and empty workspace before mutate', async () => {
  const page = loadClient()
  page.render()
  await page.flush()
  let view = page.render()

  field(view, 'memory_boot_chars').props.onChange({ target: { value: '100' } })
  view = page.render()
  saveButton(view).props.onClick()
  await page.settle()
  assert.equal(page.mutateCalls.length, 0, '脏值不触达 host')
  view = page.render()
  assert.ok(text(view).includes('200–20000'), '范围错误可见')

  // 空串不能落成 0：数字框清空同样拦截。
  field(view, 'memory_boot_chars').props.onChange({ target: { value: '' } })
  view = page.render()
  saveButton(view).props.onClick()
  await page.settle()
  assert.equal(page.mutateCalls.length, 0)

  field(view, 'memory_boot_chars').props.onChange({ target: { value: '2000' } })
  view = page.render()
  field(view, 'assistant_workspace').props.onChange({ target: { value: '   ' } })
  view = page.render()
  saveButton(view).props.onClick()
  await page.settle()
  assert.equal(page.mutateCalls.length, 0)
  view = page.render()
  assert.ok(text(view).includes('不能为空'))
})

test('reports a missing namespace and describe errors instead of crashing', async () => {
  const empty = loadClient({ namespaces: [] })
  empty.render()
  await empty.flush()
  assert.ok(text(empty.render()).includes('没有暴露 personal-core 配置命名空间'))

  const broken = loadClient({ describeResponse: { ok: false, error: { code: 'settings/denied', name: 'RemoteError', message: 'denied by host' } } })
  broken.render()
  await broken.flush()
  const view = broken.render()
  assert.ok(text(view).includes('denied by host'))
  assert.ok(find(view, (node) => node.type === 'button' && node.children?.includes('重试')).length === 1)
})

test('reloads on settings/document-updated for its own namespace only', async () => {
  const page = loadClient()
  page.render()
  await page.flush()
  const handler = page.updatedHandlers.find((item) => item.event === 'settings/document-updated')?.handler
  assert.equal(typeof handler, 'function')
  handler('mroute')
  await page.settle()
  assert.equal(page.describeCalls.count, 1, '别的 ns 广播不重拉')
  handler('personal-core')
  await page.settle()
  assert.equal(page.describeCalls.count, 2)
})

test('state colors outrank the blanket paragraph rule (orb-quota regression)', () => {
  const source = readFileSync(clientPath, 'utf8')
  // `.pc-set p` 是 (0,1,1)，状态类必须写成 p.pc-error / p.pc-saved 才压得住；
  // orb-quota 曾因裸类被 `.dsh-orb-set p` 覆盖，错误色一次都没生效（docs/04-addenda.md §296）。
  assert.ok(source.includes('.pc-set p.pc-error {'), '错误色选择器抬升')
  assert.ok(source.includes('.pc-set p.pc-saved {'), '成功色选择器抬升')
  assert.ok(!/^\s*\.pc-error\s*\{/m.test(source), '不再保留会被压过的裸类规则')
  assert.ok(!source.includes('@deepseek-ai/dsh-client-ui'), '不依赖宿主 client UI 包')
  assert.ok(!source.includes("fetch('/plugins/"), 'client↔host 只走 ctx.remote.*（dsh-app://app 下相对 fetch 打不到宿主）')
})
