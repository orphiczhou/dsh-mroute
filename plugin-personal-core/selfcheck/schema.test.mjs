/**
 * Settings namespace regression: dsh-settings.describe() 只收录含 volatile 字段的
 * Config（volatileForm 判定）；没有 volatile 字段的插件在设置页显示「没有暴露命名空间」。
 * 这里锁定六个可编辑字段的 volatile 标记与访问器读取。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { Config } from '../lib/config-schema.js'
import { readConfigValue } from '../lib/config-value.js'

const EDITABLE = [
  'assistant_workspace',
  'auto_create_assistant_workspace',
  'identity_scope',
  'memory_boot_chars',
  'max_recall',
  'ui_always_on_top',
  'disabled_tools',
  'tools_catalog',
  'tools_catalog_at',
  'allow_exec',
]

test('settings: editable fields are volatile (namespace visible)', () => {
  for (const key of EDITABLE) {
    assert.equal(Config.dict[key]?.meta?.volatile, true, `${key} must be volatile`)
  }
  for (const key of ['ui_enabled', 'ui_width', 'ui_height']) {
    assert.notEqual(Config.dict[key]?.meta?.volatile, true, `${key} stays non-volatile`)
  }
})

test('config-value: volatile accessors are unwrapped', () => {
  const config = Config({})
  assert.equal(readConfigValue(config.assistant_workspace), 'D:\\DSH助理')
  assert.equal(readConfigValue(config.identity_scope), 'assistant')
  assert.equal(readConfigValue(config.ui_always_on_top), true)
  assert.equal(readConfigValue('plain'), 'plain')
})

test('settings: 工具开关 disabled_tools 默认空数组（全开）且可写', () => {
  const config = Config({})
  assert.deepEqual(readConfigValue(config.disabled_tools), [])
  const withDisabled = Config({ disabled_tools: ['assistant_lan'] })
  assert.deepEqual(readConfigValue(withDisabled.disabled_tools), ['assistant_lan'])
})

test('P6.6 工具面：tools_catalog 默认空、写回可读；disabled_tools 接受任意工具名', () => {
  const config = Config({})
  assert.deepEqual(readConfigValue(config.tools_catalog), [])
  assert.equal(readConfigValue(config.tools_catalog_at), '')
  const filled = Config({
    tools_catalog: ['read', 'assistant_brief', 'ma_run_start'],
    tools_catalog_at: '2026-12-10T02:00:00.000Z',
    disabled_tools: ['ma_run_start', 'tree_plan'],
  })
  assert.deepEqual(readConfigValue(filled.tools_catalog), ['read', 'assistant_brief', 'ma_run_start'])
  assert.equal(readConfigValue(filled.tools_catalog_at), '2026-12-10T02:00:00.000Z')
  assert.deepEqual(readConfigValue(filled.disabled_tools), ['ma_run_start', 'tree_plan'])
})

test('P6.10 执行权：allow_exec 默认 false（用户显式开启才放行）且可写', () => {
  const config = Config({})
  assert.equal(readConfigValue(config.allow_exec), false)
  const enabled = Config({ allow_exec: true })
  assert.equal(readConfigValue(enabled.allow_exec), true)
  assert.equal(Config.dict.allow_exec?.meta?.volatile, true)
})

test('P4 审计：watch 默认 opt-in（enabled=false）、target_preset 缺省 chief', () => {
  const config = Config({})
  const watch = readConfigValue(config.watch)
  assert.equal(watch.enabled, false, 'watch.enabled 默认必须为 false（审计 M-1）')
  assert.equal(watch.target_preset, 'chief')
  assert.equal(watch.parent_session_id, '')
  assert.equal(Config.dict.watch?.meta?.volatile, true)
})

test('P4 审计：lan 分组含 token_ref（凭据引用），明文 token 保留为 deprecated 回落', () => {
  const config = Config({})
  const lan = readConfigValue(config.lan)
  assert.equal(lan.token_ref, '')
  assert.equal(lan.token, '')
  assert.equal(lan.allow_write, false)
  assert.equal(Config.dict.lan?.meta?.volatile, true)
})
