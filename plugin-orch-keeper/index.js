/**
 * Host entry: config + the three keeper tools + the tool-layer guard.
 *
 * Uses the plain function-plugin form (like the flow engine) so the bundle has
 * no runtime dependency on any @deepseek-ai package beyond what the host
 * provides through `ctx`.
 *
 * @module @local/dsh-orch-keeper
 */
import { parseConfig } from './lib/config.js'
import { createTools } from './lib/tools.js'
import { installGuard } from './lib/guard.js'

export const name = 'orch-keeper'
export const inject = ['tools']

export function apply(ctx, config) {
  const service = {
    config: parseConfig(config),
    guardState: { hits: [], logErrors: 0, installed: false, installedAt: null },
  }
  for (const tool of createTools(service)) {
    ctx.tools.register(tool)
  }
  installGuard(ctx, service)
  ctx.logger?.info?.(
    `[orch-keeper] storageDir=${service.config.storageDir} `
    + `guard=${service.config.guard.enabled ? service.config.guard.mode : 'off'} `
    + `installed=${service.guardState.installed} maxNodes=${service.config.maxNodes}`,
  )
  return service
}
