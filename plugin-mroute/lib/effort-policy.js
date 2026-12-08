/**
 * lib/effort-policy.js（M4.12 / 任务书 docs/briefs/m4.12-effort-hint.md）——派发预检 effort 建议纯函数。
 * 零 IO：不读配置、不发请求、不碰 ranking；策略值由调用方（tool-dispatch-plan.js）经
 * readConfigValue 读入后交给 normalizeEffortPolicy 归一。
 *
 * 机制依据（AGENTS §1 派遣纪律，2026-12-08 裁决定档 high）：
 * DSH 宿主 `@deepseek-ai/dsh-tool-subagent/lib/index.js:449`——
 * `inheritParentReasoningEffort = providerRouteDefaults === void 0 && !hasDelegationModelRequest(request)`：
 * 派遣参数一旦带 provider/model（模型路由请求），父会话 effort **不再继承**，改由该模型的
 * defaultEffort 决定（dsh-llm/lib/index.js:2298-2311 `requested ?? reasoning.defaultEffort`）；
 * 模型无 defaultEffort（如 zai-coding-cn 的 GLM 系）则干脆不发该参数。对策 = 派遣时一律
 * 显式给 effort；本模块把该建议机读化：mroute_dispatch_plan 每行带 effort=high|max（off 关闭）。
 *
 * 红线（任务书 §4）：advisory-only——只产出建议文本/字段，不参与排序（lib/ranking.js 零接触）、
 * 不阻断派遣、不写 channels[]/model_ratings/tier/priority。effort 最终是否采纳由会话决定
 * （填 subagent 顶层 reasoning_effort / tree_dispatch 的 assignee.effort）；被宿主
 * UNSUPPORTED_REASONING_EFFORT 拒绝时以 list_subagent_models {provider,model} 查询为准。
 */

/** 策略闭集（三值；client.js EFFORT_POLICIES 为其 UI 镜像，host 侧为权威）。 */
export const EFFORT_POLICIES = ['uniform_high', 'by_tier', 'off']

/** by_tier 档位映射：overseas_sota→max（疑难推理档），domestic_sota/bulk→high；未知 tier 兜底 high。 */
export const EFFORT_BY_TIER = { overseas_sota: 'max', domestic_sota: 'high', bulk: 'high' }

/**
 * 归一：缺省/闭集外值一律按 uniform_high。读侧宽容不抛——patch 是用户手改的 YAML，
 * 坏值不炸工具（调用方可选地对原始值发 advisory note，见 tool-dispatch-plan.js）。
 * @param {unknown} value 配置原值（readConfigValue 读出的任意值）
 * @returns {'uniform_high'|'by_tier'|'off'}
 */
export function normalizeEffortPolicy(value) {
  return EFFORT_POLICIES.includes(value) ? value : 'uniform_high'
}

/**
 * 单行 effort 建议：off→null（结构化不发该键、文本行尾不带 effort=）；uniform_high→'high'；
 * by_tier→查 EFFORT_BY_TIER，未知/缺省 tier 兜底 'high'（一般派遣档，AGENTS §1 口径）。
 * @param {{policy?: unknown, tier?: unknown}} input
 * @returns {'high'|'max'|null}
 */
export function effortForRoute({ policy, tier } = {}) {
  const normalized = normalizeEffortPolicy(policy)
  if (normalized === 'off') return null
  if (normalized === 'uniform_high') return 'high'
  return Object.prototype.hasOwnProperty.call(EFFORT_BY_TIER, tier) ? EFFORT_BY_TIER[tier] : 'high'
}
