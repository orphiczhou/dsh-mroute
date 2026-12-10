/**
 * assistant_skill_run：运行**已确认**技能目录内的脚本。
 *
 * 执行门（全部 fail-closed）：
 *  1. skills_enabled 未关闭；
 *  2. 技能存在且状态为 confirmed；
 *  3. confirm:true；
 *  4. script 解析（词法 + realpath）后必须位于技能目录内；
 *  5. 只运行 node，不碰 shell；超时 5–120s，kill 并在结果里标注；
 *  6. stdout/stderr 各截 8000 字符；
 *  7. 每次执行往 $DSH_HOME/personal-core/skills/runs.jsonl 追加一行审计记录
 *     （失败不影响执行结果）。
 */
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { dshHome, personalCoreDir } from '../paths.js'
import { readConfigValue } from '../config-value.js'
import { errorMessage } from '../format.js'
import { SkillStore } from './store.js'

const MAX_OUTPUT = 8000
const DEFAULT_TIMEOUT_MS = 60000
const MIN_TIMEOUT_MS = 5000
const MAX_TIMEOUT_MS = 120000

function clampTimeout(value) {
  const n = Number(value)
  if (!Number.isFinite(n)) return DEFAULT_TIMEOUT_MS
  return Math.min(MAX_TIMEOUT_MS, Math.max(MIN_TIMEOUT_MS, Math.trunc(n)))
}

function isInside(root, target) {
  const rel = path.relative(root, target)
  if (rel === '' || rel === '.') return false
  if (rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) return false
  return !(process.platform === 'win32' && rel.toLowerCase().startsWith('..' + path.sep))
}

function normalizeArgs(value) {
  if (value === undefined) return []
  if (!Array.isArray(value)) throw new Error('args 必须是字符串数组')
  return value.map((item) => {
    if (typeof item === 'string' || typeof item === 'number' || typeof item === 'boolean') return String(item)
    throw new Error('args 必须是字符串数组')
  })
}

function appendAuditLine(homeDir, record) {
  try {
    const file = path.join(personalCoreDir(homeDir), 'skills', 'runs.jsonl')
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.appendFileSync(file, JSON.stringify(record) + '\n', 'utf8')
  } catch {
    /* 审计写失败不影响执行结果 */
  }
}

export function createSkillRunTool({ ctx, config, homeDir: explicitHome } = {}) {
  const logger = ctx?.logger
  const homeDir = explicitHome ?? dshHome()
  let store

  const getStore = () => {
    store ??= new SkillStore({ homeDir, logger })
    return store
  }

  const definition = {
    name: 'assistant_skill_run',
    description:
      '运行一个已确认（confirmed）技能目录内的脚本。执行门：confirm:true、技能 confirmed、脚本经 realpath 校验后必须位于技能目录内、' +
      '只运行 node、超时 5–120s（默认 60s，超时 kill 并标注）、stdout/stderr 各截 8000 字符，并向 ' +
      '$DSH_HOME/personal-core/skills/runs.jsonl 追加审计行。技能未确认时先 assistant_skill op=confirm。',
    parameters: {
      type: 'object',
      properties: {
        op: { type: 'string', enum: ['run'], description: '固定 run' },
        id: { type: 'string', description: '技能名（SKILL.md 的 name）' },
        script: { type: 'string', description: '相对技能目录的脚本路径；缺省取清单 entry，否则 main.js' },
        args: { type: 'array', items: { type: 'string' }, description: '传给脚本的参数' },
        confirm: { type: 'boolean', description: '必须显式 true；运行技能脚本属于执行动作' },
        timeout_ms: { type: 'number', description: '超时毫秒，clamp 到 5000–120000，默认 60000' },
      },
      required: ['op', 'id', 'confirm'],
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => value,
    },
    async execute(args) {
      if (args?.op !== 'run') throw new Error(`op 非法：${String(args?.op)}（只支持 run）`)
      if (readConfigValue(config?.skills_enabled) === false) {
        throw new Error('技能未启用（skills_enabled=false），无法运行技能脚本')
      }
      if (args?.confirm !== true) throw new Error('运行技能脚本需要确认：请带 confirm:true')

      const name = String(args?.id ?? '')
      let record
      try {
        record = getStore().get(name)
      } catch (error) {
        throw new Error(`技能不存在或不可读：${name}（${errorMessage(error)}）`)
      }
      if (record.status !== 'confirmed') {
        throw new Error(`技能 ${name} 当前为 ${record.status}，只有 confirmed 技能可运行；先 assistant_skill op=confirm`)
      }
      if (!record.executable) {
        throw new Error(`技能 ${name} 内容已变更或未绑定确认 hash，不可执行；先 assistant_skill op=read 核对并重新 confirm`)
      }

      const scriptArg = args?.script === undefined || args?.script === '' ? (record.meta?.entry || 'main.js') : String(args.script)
      if (typeof scriptArg !== 'string' || scriptArg === '') throw new Error('script 不能为空')

      const skillRoot = path.resolve(record.dir)
      const resolved = path.resolve(skillRoot, scriptArg)
      if (!isInside(skillRoot, resolved)) {
        throw new Error(`脚本必须位于技能目录内：${scriptArg}`)
      }

      let realRoot
      let realScript
      try {
        realRoot = fs.realpathSync(skillRoot)
        realScript = fs.realpathSync(resolved)
      } catch (error) {
        throw new Error(`脚本不存在或不可读：${scriptArg}（${errorMessage(error)}）`)
      }
      if (!isInside(realRoot, realScript)) {
        throw new Error(`脚本必须位于技能目录内：${scriptArg}`)
      }
      if (!fs.statSync(realScript).isFile()) throw new Error(`脚本不是文件：${scriptArg}`)

      const argv = normalizeArgs(args?.args)
      const timeoutMs = clampTimeout(args?.timeout_ms)
      const started = Date.now()

      const result = await new Promise((resolve, reject) => {
        let child
        try {
          child = spawn(process.execPath, [realScript, ...argv], {
            cwd: record.dir,
            windowsHide: true,
            shell: false,
          })
        } catch (error) {
          reject(new Error(`技能脚本启动失败：${errorMessage(error)}`))
          return
        }

        let stdout = ''
        let stderr = ''
        let timedOut = false
        let settled = false
        const timer = setTimeout(() => {
          timedOut = true
          try {
            child.kill()
          } catch {
            /* 已退出 */
          }
        }, timeoutMs)

        const finish = (exitCode) => {
          if (settled) return
          settled = true
          clearTimeout(timer)
          resolve({
            ok: exitCode === 0 && !timedOut,
            exitCode: exitCode ?? null,
            timed_out: timedOut,
            stdout,
            stderr,
            duration_ms: Date.now() - started,
          })
        }

        child.stdout?.setEncoding('utf8')
        child.stderr?.setEncoding('utf8')
        child.stdout?.on('data', (chunk) => {
          stdout = (stdout + chunk).slice(0, MAX_OUTPUT)
        })
        child.stderr?.on('data', (chunk) => {
          stderr = (stderr + chunk).slice(0, MAX_OUTPUT)
        })
        child.on('error', (error) => {
          if (settled) return
          settled = true
          clearTimeout(timer)
          reject(new Error(`技能脚本启动失败：${errorMessage(error)}`))
        })
        child.on('close', (code) => finish(code))
      })

      appendAuditLine(homeDir, {
        time: new Date().toISOString(),
        id: name,
        script: scriptArg,
        args: argv,
        exitCode: result.exitCode,
        ok: result.ok,
        duration_ms: result.duration_ms,
        timed_out: result.timed_out,
      })

      return JSON.stringify(result, null, 2)
    },
  }

  return definition
}
