import test from 'node:test'
import assert from 'node:assert/strict'
import {
  isChiefPresetAgent,
  isAssistantRegion,
  isRootAgent,
} from '../lib/assistant-scope.js'
import { buildSendText } from '../lib/tools/dialog.js'

const ASSISTANT = 'D:\\DSH助理'

function agentWith({ cwd, preset, parentSession } = {}) {
  const header = { cwd }
  if (preset !== undefined) header.agentPreset = preset
  if (parentSession !== undefined) header.parentSession = parentSession
  return { session: { header } }
}

const config = {
  assistant_workspace: ASSISTANT,
}

test('isChiefPresetAgent 只认 chief preset', () => {
  assert.equal(isChiefPresetAgent(agentWith({ preset: 'chief' })), true)
  assert.equal(isChiefPresetAgent(agentWith({ preset: 'default' })), false)
  assert.equal(isChiefPresetAgent(undefined), false)
})

test('isAssistantRegion: 只认参谋长工作目录（preset 不再跨区放大）', () => {
  assert.equal(
    isAssistantRegion(agentWith({ preset: 'chief', cwd: 'C:\\other' }), config),
    false,
    '2026-12-10 用户裁决：其它工作区的 chief 会话不得被套上参谋长限制',
  )
  assert.equal(isAssistantRegion(agentWith({ preset: 'chief', cwd: ASSISTANT }), config), true)
  assert.equal(isAssistantRegion(agentWith({ cwd: ASSISTANT }), config), true)
  assert.equal(isAssistantRegion(agentWith({ cwd: 'D:\\Codes\\DSH小插件' }), config), false)
  assert.equal(isAssistantRegion(agentWith({ cwd: 'd:\\dsh助理' }), config), true)
  assert.equal(isAssistantRegion(agentWith({ preset: 'chief' }), config), false, 'cwd 缺失按非参谋长区域处理')
  assert.equal(isAssistantRegion(agentWith({}), config), false)
})

test('isRootAgent: 第一层会话（无 parentSession）才算 root', () => {
  assert.equal(isRootAgent(agentWith({ cwd: 'D:\\Codes\\DSH小插件' })), true)
  assert.equal(
    isRootAgent(agentWith({ cwd: 'D:\\Codes\\DSH小插件', parentSession: 'session-parent' })),
    false,
    '子会话不是 root',
  )
  assert.equal(isRootAgent(agentWith({ cwd: 'D:\\other' })), true, 'root 判定不限工作区')
  assert.equal(isRootAgent(agentWith({})), true, '无 cwd 也可以是 root')
  assert.equal(isRootAgent(undefined), false)
})

test('buildSendText 按角色写标记行（指挥官来源不冒充参谋长）', () => {
  assert.equal(
    buildSendText('S-1', 'hi'),
    '【来自参谋长会话 S-1，代用户转达，非用户本人输入】\nhi',
  )
  assert.equal(
    buildSendText('S-2', 'hi', '指挥官会话'),
    '【来自指挥官会话 S-2，代用户转达，非用户本人输入】\nhi',
  )
})
