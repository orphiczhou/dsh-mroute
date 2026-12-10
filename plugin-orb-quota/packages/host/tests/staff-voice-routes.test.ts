import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { after, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { ProfileStore } from '../src/preferences.ts'
import { registerOrbRoutes, tokensMatch, type OrbControl, type VoiceRouteControl } from '../src/routes.ts'
import { TccMonitor } from '../src/tcc.ts'

// The staff snapshot reads the personal-core register under DSH_HOME; point it
// at a temp home so the test cannot see the real profile.
const home = mkdtempSync(join(tmpdir(), 'orb-staff-'))
process.env.DSH_HOME = home
after(() => { rmSync(home, { recursive: true, force: true }) })

const root = mkdtempSync(join(tmpdir(), 'orb-staff-profile-'))
after(() => { rmSync(root, { recursive: true, force: true }) })

function request(method: string, url: string, body?: string, headers: Record<string, string> = {}): IncomingMessage {
  const payload = body === undefined ? Buffer.alloc(0) : Buffer.from(body)
  const stream = Readable.from(payload.length === 0 ? [] : [payload])
  return Object.assign(stream, { method, url, headers }) as IncomingMessage
}

function response(): ServerResponse & { status: number; body: Buffer } {
  const res = {
    status: 0,
    body: Buffer.alloc(0),
    writableEnded: false,
    destroyed: false,
    writeHead(status: number) { this.status = status },
    end(chunk?: Buffer | string) {
      if (chunk) this.body = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      this.writableEnded = true
    },
    on() { return this },
    off() { return this },
  }
  return res as ServerResponse & { status: number; body: Buffer }
}

function makeHandler(voice?: VoiceRouteControl) {
  let handler: ((req: IncomingMessage, res: ServerResponse) => Promise<void>) | undefined
  const control: OrbControl = {
    helperAuthorized: (token) => tokensMatch(token, 'helper-secret'),
    takeJump: () => null,
    confirmJump() {},
    takeSettingsOpen: () => null,
    confirmSettingsOpen() {},
    async publishChrome() {},
    async setOverlayModel() {},
    async setBackgroundModel() {},
    async setSelectionEnabled() {},
    async setMillifractionEnabled() {},
    async setObservationFrameEnabled() {},
    async setBallEnabled() {},
    updateState: () => { throw new Error('unused') },
    async checkUpdate() {},
    installUpdate() {},
    setAutoCheck() {},
  }
  registerOrbRoutes({
    ctx: {
      webServer: {
        register(route) {
          handler = route.handler
          return () => { handler = undefined }
        },
      },
      connection: {
        admit(req) {
          return req.headers['x-dsh-user'] === 'ok' ? { peer: { id: 'local' } } : { rejection: 401 }
        },
      },
      sessionController: {
        modelCatalog: () => ({ groups: [] }),
        list: async () => [
          { sessionId: 'session-parent', running: false, agentAvailable: true, cwd: 'D:\\work', projections: { values: { title: '父会话' } } },
          { sessionId: 'session-child', agentAvailable: true, parentSessionId: 'session-parent', origin: 'subagent' },
          { sessionId: 'session-loner', running: true },
        ],
      },
      get(name: string) {
        if (name !== 'workspaceRegistry') return undefined
        return { list: () => [{ id: 'ws-1', name: '工作区一', sessionIds: ['session-parent', 'session-child'] }] }
      },
    },
    store: new ProfileStore(join(root, 'profile')),
    tcc: new TccMonitor(),
    control,
    ...(voice !== undefined ? { voice } : {}),
  })
  assert.ok(handler)
  return (req: IncomingMessage, res: ServerResponse) => handler!(req, res)
}

describe('staff snapshot route', () => {
  it('serves the grouped snapshot to the helper via header or query token', async () => {
    const handle = makeHandler()
    const fromHeader = response()
    await handle(request('GET', '/.dsh-orb/staff/state', undefined, { 'x-dsh-orb-helper': 'helper-secret' }), fromHeader)
    assert.equal(fromHeader.status, 200)
    const body = JSON.parse(fromHeader.body.toString('utf8')) as {
      groups: { workspaceId: string | null; name: string; sessions: { sessionId: string; children: unknown[]; status: string }[] }[]
      projects: unknown[]
      projectsError: string
      generatedAt: number
    }
    assert.equal(body.groups.length, 2)
    const [grouped, ungrouped] = body.groups
    assert.equal(grouped.workspaceId, 'ws-1')
    assert.equal(grouped.name, '工作区一')
    assert.equal(grouped.sessions.length, 1, 'the child nests under its parent')
    const parent = grouped.sessions[0]
    assert.equal(parent.sessionId, 'session-parent')
    assert.equal(parent.status, 'idle')
    assert.deepEqual((parent.children as { sessionId: string }[]).map((child) => child.sessionId), ['session-child'])
    assert.equal(ungrouped.workspaceId, null)
    assert.deepEqual(ungrouped.sessions.map((item) => item.sessionId), ['session-loner'])
    assert.equal(ungrouped.sessions[0].status, 'running')
    assert.equal(Array.isArray(body.projects), true)
    assert.equal(body.projectsError, '')
    assert.equal(body.generatedAt > 0, true)

    const fromQuery = response()
    await handle(request('GET', '/.dsh-orb/staff/state?token=helper-secret'), fromQuery)
    assert.equal(fromQuery.status, 200)

    const rejected = response()
    await handle(request('GET', '/.dsh-orb/staff/state?token=wrong'), rejected)
    assert.equal(rejected.status, 401)

    const cookie = response()
    await handle(request('GET', '/.dsh-orb/staff/state', undefined, { 'x-dsh-user': 'ok' }), cookie)
    assert.equal(cookie.status, 200)
  })
})

describe('voice push-to-talk routes', () => {
  it('answers 501 without a control and proxies start/stop otherwise', async () => {
    const bare = makeHandler()
    const unavailable = response()
    await bare(request('POST', '/.dsh-orb/voice/start', '{}', { 'x-dsh-orb-helper': 'helper-secret' }), unavailable)
    assert.equal(unavailable.status, 501)
    assert.equal(JSON.parse(unavailable.body.toString('utf8')).ok, false)

    const calls: string[] = []
    const handle = makeHandler({
      start: async () => { calls.push('start'); return { held: true, changed: true } },
      stop: async () => { calls.push('stop'); return { held: false, changed: false } },
    })
    const started = response()
    await handle(request('POST', '/.dsh-orb/voice/start', '{}', { 'x-dsh-orb-helper': 'helper-secret' }), started)
    assert.equal(started.status, 200)
    assert.deepEqual(JSON.parse(started.body.toString('utf8')), { ok: true, action: 'start', held: true, changed: true })

    const stopped = response()
    await handle(request('POST', '/.dsh-orb/voice/stop', '{}', { 'x-dsh-orb-helper': 'helper-secret' }), stopped)
    assert.equal(stopped.status, 200)
    assert.deepEqual(JSON.parse(stopped.body.toString('utf8')), { ok: true, action: 'stop', held: false, changed: false })
    assert.deepEqual(calls, ['start', 'stop'])
  })

  it('maps injector failures to 409 with the Chinese message, and keeps the token gate', async () => {
    const handle = makeHandler({
      start: async () => { throw new Error('微信未运行') },
      stop: async () => { throw new Error('微信未运行') },
    })
    const failed = response()
    await handle(request('POST', '/.dsh-orb/voice/start', '{}', { 'x-dsh-orb-helper': 'helper-secret' }), failed)
    assert.equal(failed.status, 409)
    const failure = JSON.parse(failed.body.toString('utf8')) as { ok: boolean; error: string }
    assert.equal(failure.ok, false)
    assert.equal(failure.error, '微信未运行')

    const denied = response()
    await handle(request('POST', '/.dsh-orb/voice/start', '{}'), denied)
    assert.equal(denied.status, 401)
  })
})
