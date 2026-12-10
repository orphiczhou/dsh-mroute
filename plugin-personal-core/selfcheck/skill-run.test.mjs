/**
 * P4 审计修复自检：assistant_skill_run 执行门。
 *
 * 覆盖：confirmed + confirm:true 跑通并落审计行、缺 confirm 拒绝、pending 拒绝、
 * ../ 路径穿越拒绝、超时 kill 并标注、confirmed 内容变更回落 pending、skills_enabled=false 拒绝。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { SkillStore } from '../lib/skills/store.js'
import { createSkillRunTool } from '../lib/skills/run.js'
import { personalCoreDir } from '../lib/paths.js'

const homes = []
function tempHome() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'pc-skill-run-'))
  homes.push(home)
  return home
}

test.after(() => {
  for (const home of homes) {
    try {
      fs.rmSync(home, { recursive: true, force: true })
    } catch {
      /* 尽力清理 */
    }
  }
})

function confirmedSkill(store, name, content) {
  store.create({ name, description: `${name} 测试`, scripts: [{ filename: 'main.js', content }] })
  store.confirm(name)
}

function toolFor(home, config = {}) {
  return createSkillRunTool({
    ctx: { logger: { warn() {}, debug() {}, error() {} } },
    config,
    homeDir: home,
  })
}

test('assistant_skill_run：confirmed + confirm:true 运行成功并写 runs.jsonl 审计行', async () => {
  const home = tempHome()
  const store = new SkillStore({ homeDir: home })
  confirmedSkill(store, 'echo-skill', 'console.log("hello-skill")')

  const result = JSON.parse(await toolFor(home).execute({
    op: 'run',
    id: 'echo-skill',
    script: 'scripts/main.js',
    confirm: true,
  }))

  assert.equal(result.ok, true)
  assert.equal(result.exitCode, 0)
  assert.equal(result.timed_out, false)
  assert.match(result.stdout, /hello-skill/)

  const lines = fs.readFileSync(path.join(personalCoreDir(home), 'skills', 'runs.jsonl'), 'utf8').trim().split('\n')
  const audit = JSON.parse(lines.at(-1))
  assert.equal(audit.id, 'echo-skill')
  assert.equal(audit.script, 'scripts/main.js')
  assert.equal(audit.ok, true)
  assert.equal(audit.exitCode, 0)
  assert.ok(audit.time, '审计行带时间')
})

test('assistant_skill_run：缺 confirm:true 拒绝且不执行', async () => {
  const home = tempHome()
  const store = new SkillStore({ homeDir: home })
  confirmedSkill(store, 'echo-skill', 'console.log("should-not-run")')
  await assert.rejects(
    () => toolFor(home).execute({ op: 'run', id: 'echo-skill', script: 'scripts/main.js' }),
    /confirm:true/,
  )
})

test('assistant_skill_run：pending 技能拒绝执行', async () => {
  const home = tempHome()
  const store = new SkillStore({ homeDir: home })
  store.create({ name: 'pending-skill', description: '未确认', scripts: [{ filename: 'main.js', content: 'console.log(1)' }] })
  await assert.rejects(
    () => toolFor(home).execute({ op: 'run', id: 'pending-skill', script: 'scripts/main.js', confirm: true }),
    /confirmed/,
  )
})

test('assistant_skill_run：../ 路径穿越拒绝', async () => {
  const home = tempHome()
  const store = new SkillStore({ homeDir: home })
  confirmedSkill(store, 'echo-skill', 'console.log(1)')
  await assert.rejects(
    () => toolFor(home).execute({ op: 'run', id: 'echo-skill', script: '../escape.js', confirm: true }),
    /技能目录内/,
  )
})

test('assistant_skill_run：超时 kill 并在结果里标注 timed_out', async () => {
  const home = tempHome()
  const store = new SkillStore({ homeDir: home })
  confirmedSkill(store, 'slow-skill', 'setTimeout(() => {}, 60000)')

  const started = Date.now()
  const result = JSON.parse(await toolFor(home).execute({
    op: 'run',
    id: 'slow-skill',
    script: 'scripts/main.js',
    confirm: true,
    timeout_ms: 5000,
  }))
  const elapsed = Date.now() - started

  assert.equal(result.timed_out, true)
  assert.equal(result.ok, false)
  assert.ok(elapsed >= 4500, `超时至少等待 5s，实际 ${elapsed}ms`)
  assert.ok(elapsed < 20000, `超时应被 kill，实际 ${elapsed}ms`)
})

test('skills: confirmed 技能改描述后回落 pending 并记录 reverted_from', () => {
  const home = tempHome()
  const store = new SkillStore({ homeDir: home })
  store.create({ name: 'gate-skill', description: '初始描述', content: '# v1' })
  store.confirm('gate-skill')

  const record = store.update({ name: 'gate-skill', description: '新描述' })
  assert.equal(record.status, 'pending')
  assert.equal(record.trust_reset, true)

  const state = JSON.parse(fs.readFileSync(path.join(record.dir, 'STATE.json'), 'utf8'))
  assert.equal(state.reverted_from, 'confirmed')
  assert.ok(state.reverted_at)
})

test('assistant_skill_run：skills_enabled=false 拒绝', async () => {
  const home = tempHome()
  const store = new SkillStore({ homeDir: home })
  confirmedSkill(store, 'echo-skill', 'console.log(1)')
  await assert.rejects(
    () => toolFor(home, { skills_enabled: false }).execute({
      op: 'run',
      id: 'echo-skill',
      script: 'scripts/main.js',
      confirm: true,
    }),
    /skills_enabled/,
  )
})
