/**
 * selfcheck/effort-policy.test.mjs — M4.12 交付：lib/effort-policy.js 纯函数单元测试。
 * 覆盖任务书 m4.12-effort-hint.md §3：
 *  ① normalizeEffortPolicy：闭集三值透传 / 缺省与闭集外一律回退 uniform_high（读侧宽容不抛）；
 *  ② effortForRoute：off → null（结构化不发键）/ uniform_high → 'high' / by_tier → 档位查表
 *     （overseas_sota→max，domestic_sota/bulk→high）+ hasOwnProperty 防原型链 + 未知档兜底 'high'；
 *  ③ 红线：纯函数零 IO——任意 policy × tier 组合（含 null/undefined/对象注入）不抛不返回闭集外值。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { EFFORT_POLICIES, EFFORT_BY_TIER, normalizeEffortPolicy, effortForRoute } from '../lib/effort-policy.js'

test('§1 EFFORT_POLICIES 闭集与档位表形状', () => {
  assert.deepEqual(EFFORT_POLICIES, ['uniform_high', 'by_tier', 'off'])
  assert.deepEqual(EFFORT_BY_TIER, { overseas_sota: 'max', domestic_sota: 'high', bulk: 'high' })
  assert.equal(EFFORT_POLICIES.length, 3)
})

test('§2 normalizeEffortPolicy：闭集三值透传', () => {
  assert.equal(normalizeEffortPolicy('uniform_high'), 'uniform_high')
  assert.equal(normalizeEffortPolicy('by_tier'), 'by_tier')
  assert.equal(normalizeEffortPolicy('off'), 'off')
})

test('§3 normalizeEffortPolicy：缺省/闭集外/非字符串一律回退 uniform_high（宽容不抛）', () => {
  assert.equal(normalizeEffortPolicy(undefined), 'uniform_high', '缺省')
  assert.equal(normalizeEffortPolicy(null), 'uniform_high', 'null')
  assert.equal(normalizeEffortPolicy(''), 'uniform_high', '空串')
  assert.equal(normalizeEffortPolicy('always'), 'uniform_high', '闭集外字符串')
  assert.equal(normalizeEffortPolicy('HIGH'), 'uniform_high', '大小写敏感（闭集外）')
  assert.equal(normalizeEffortPolicy(42), 'uniform_high', '数字')
  assert.equal(normalizeEffortPolicy({ tier: 'overseas_sota' }), 'uniform_high', '对象')
  assert.equal(normalizeEffortPolicy(['off']), 'uniform_high', '数组')
})

test('§4 effortForRoute：off → null（结构化不发 effort 键）', () => {
  for (const tier of ['overseas_sota', 'domestic_sota', 'bulk', undefined, null, 'unknown-tier']) {
    assert.equal(effortForRoute({ policy: 'off', tier }), null, `off 下 tier=${String(tier)} 一律 null`)
  }
})

test('§5 effortForRoute：uniform_high → 恒 high（不看档位）', () => {
  for (const tier of ['overseas_sota', 'domestic_sota', 'bulk', undefined, 'whatever']) {
    assert.equal(effortForRoute({ policy: 'uniform_high', tier }), 'high')
  }
})

test('§6 effortForRoute：by_tier 档位查表（overseas_sota→max，其余→high）', () => {
  assert.equal(effortForRoute({ policy: 'by_tier', tier: 'overseas_sota' }), 'max')
  assert.equal(effortForRoute({ policy: 'by_tier', tier: 'domestic_sota' }), 'high')
  assert.equal(effortForRoute({ policy: 'by_tier', tier: 'bulk' }), 'high')
  assert.equal(effortForRoute({ policy: 'by_tier', tier: 'unknown-tier' }), 'high', '未知档兜底 high（保守缺省）')
  assert.equal(effortForRoute({ policy: 'by_tier', tier: undefined }), 'high', 'tier 缺省兜底 high')
  assert.equal(effortForRoute({ policy: 'by_tier', tier: null }), 'high', 'tier null 兜底 high')
})

test('§7 红线：纯函数零 IO——任意组合不抛、输出闭集 {null,high,max}', () => {
  const tiers = ['overseas_sota', 'domestic_sota', 'bulk', '', 'constructor', 'toString', '__proto__', 'hasOwnProperty', 0, 1, null, undefined, {}, []]
  for (const policy of [...EFFORT_POLICIES, 'bogus', undefined, null, 7]) {
    for (const tier of tiers) {
      const value = effortForRoute({ policy, tier })
      assert.ok(value === null || value === 'high' || value === 'max', `越界输出 policy=${String(policy)} tier=${String(tier)} → ${String(value)}`)
      // 原型链键（toString/__proto__ 等）不得命中 max：max 只属于 overseas_sota
      if (tier !== 'overseas_sota') assert.notEqual(value, 'max', `非 overseas_sota 档不得给 max（tier=${String(tier)}）`)
    }
  }
  // hasOwnProperty 语义：继承键不命中（'toString' in EFFORT_BY_TIER 为 true 但不属于自有键）
  assert.equal(Object.hasOwn(EFFORT_BY_TIER, 'toString'), false)
})

test('§8 normalizeEffortPolicy 幂等（二次归一不变）', () => {
  for (const raw of ['off', 'by_tier', 'uniform_high', 'bogus', undefined]) {
    const once = normalizeEffortPolicy(raw)
    assert.equal(normalizeEffortPolicy(once), once)
  }
})
