import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createProjectTool } from '../lib/tools/project.js'
import { createGoalTool } from '../lib/tools/goal.js'
import { createRunTool, createContinueTool } from '../lib/tools/run.js'
import { createRememberTool, createRecallTool } from '../lib/tools/memory.js'
import { createBriefTool } from '../lib/tools/brief.js'
import { createUiTool } from '../lib/tools/ui.js'

/**
 * 背景：智谱 coding 端点（glm-5.4 / glm-5.3-flash）对 tools schema 严格校验，
 * 属性对象内出现布尔型 `required: true`（OpenAPI 写法）→ 整个请求 400 / code 1210。
 * 标准写法 = 属性对象内不写 required，改为 parameters 顶层 `required: [...]` 数组。
 * 本文件防回归：遍历本插件注册的全部工具 schema，断言任何属性对象内不含布尔型 required。
 */

/** 与 index.js 的 toolFactories 同名单（8 个 assistant_* 工具）；只读 schema，不执行 execute。 */
function buildAllTools() {
  const deps = { ctx: {}, config: {}, projects: null, memory: null, homeDir: null, ui: null }
  return [
    createProjectTool(deps),
    createGoalTool(deps),
    createRunTool(deps),
    createContinueTool(deps),
    createRememberTool(deps),
    createRecallTool(deps),
    createBriefTool(deps),
    createUiTool(deps),
  ]
}

/**
 * walker：递归走一遍 JSON schema，收集所有「属性对象内布尔型 required」违规。
 * 对每个带 properties 的 object 节点，检查各属性值 `typeof v.required === 'boolean'`；
 * 递归 properties 各值、items（含数组形态）、additionalProperties（对象形态）、anyOf/oneOf/allOf。
 */
function findBooleanRequired(schema) {
  const violations = []
  const visit = (node, where) => {
    if (!node || typeof node !== 'object' || Array.isArray(node)) return
    if (node.properties && typeof node.properties === 'object' && !Array.isArray(node.properties)) {
      for (const [key, prop] of Object.entries(node.properties)) {
        if (prop && typeof prop === 'object' && !Array.isArray(prop) && typeof prop.required === 'boolean') {
          violations.push(`${where}.properties.${key}（required: ${prop.required}）`)
        }
        visit(prop, `${where}.properties.${key}`)
      }
    }
    if (node.items) {
      if (Array.isArray(node.items)) {
        node.items.forEach((it, i) => visit(it, `${where}.items[${i}]`))
      } else {
        visit(node.items, `${where}.items`)
      }
    }
    if (node.additionalProperties && typeof node.additionalProperties === 'object' && !Array.isArray(node.additionalProperties)) {
      visit(node.additionalProperties, `${where}.additionalProperties`)
    }
    for (const combinator of ['anyOf', 'oneOf', 'allOf']) {
      if (Array.isArray(node[combinator])) {
        node[combinator].forEach((sub, i) => visit(sub, `${where}.${combinator}[${i}]`))
      }
    }
  }
  visit(schema, 'parameters')
  return violations
}

test('tool-schema: 全部 8 个工具的属性对象内无布尔型 required（智谱端点 400 防回归）', () => {
  const tools = buildAllTools()
  assert.equal(tools.length, 8, '与 index.js toolFactories 注册的 8 个工具一一对应')
  for (const tool of tools) {
    assert.ok(tool.name, '工具缺 name')
    assert.ok(tool.parameters, `${tool.name} 缺 parameters`)
    const violations = findBooleanRequired(tool.parameters)
    assert.deepEqual(
      violations, [],
      `${tool.name} 属性对象内出现布尔 required（OpenAPI 写法，智谱端点 400/code 1210）：${violations.join('; ')}`,
    )
  }
})

test('tool-schema: 6 个带必填参数的工具顶层 required 数组齐全且值正确', () => {
  const tools = new Map(buildAllTools().map((tool) => [tool.name, tool]))
  const expect = {
    assistant_goal: ['action'],
    assistant_project: ['action'],
    assistant_remember: ['text'],
    assistant_recall: ['query'],
    assistant_run: ['task'],
    assistant_continue: ['message'],
  }
  for (const [name, requiredKeys] of Object.entries(expect)) {
    const tool = tools.get(name)
    assert.ok(tool, `工具 ${name} 未构造出来`)
    assert.deepEqual(
      tool.parameters.required, requiredKeys,
      `${name} 顶层 required 应为 ${JSON.stringify(requiredKeys)}（必填语义由数组承担）`,
    )
  }
})
