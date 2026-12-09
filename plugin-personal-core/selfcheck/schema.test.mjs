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
