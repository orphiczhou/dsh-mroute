// P3 temp CDP helper (dev-only): evaluate an expression on a target page.
// Usage: node devtools/cdp-eval.mjs <urlSubstring> "<expression>" [awaitPromise:true]
const urlPart = process.argv[2]
const expression = process.argv[3]
const awaitPromise = process.argv[4] === 'awaitPromise:true'
if (!urlPart || expression === undefined) {
  console.error('usage: node cdp-eval.mjs <urlSubstring> "<expr>" [awaitPromise:true]')
  process.exit(1)
}

const targets = await (await fetch('http://127.0.0.1:9223/json')).json()
const target = targets.find((t) => t.url.includes(urlPart) && t.webSocketDebuggerUrl)
if (!target) {
  console.error(`no target matching "${urlPart}" in:\n${targets.map((t) => `${t.id} ${t.url}`).join('\n')}`)
  process.exit(1)
}

const ws = new WebSocket(target.webSocketDebuggerUrl)
let nextId = 1
const pending = new Map()

function send(method, params = {}) {
  const id = nextId++
  ws.send(JSON.stringify({ id, method, params }))
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject })
    setTimeout(() => {
      if (pending.has(id)) {
        pending.delete(id)
        reject(new Error(`timeout waiting for ${method}`))
      }
    }, 60000)
  })
}

ws.onmessage = (event) => {
  const message = JSON.parse(String(event.data))
  if (message.id !== undefined && pending.has(message.id)) {
    const { resolve, reject } = pending.get(message.id)
    pending.delete(message.id)
    if (message.error) reject(new Error(`${message.error.message} ${message.error.data ?? ''}`))
    else resolve(message.result)
  }
}

ws.onerror = () => {}

await new Promise((resolve, reject) => {
  ws.onopen = resolve
  ws.onerror = reject
})

try {
  const result = await send('Runtime.evaluate', {
    expression,
    returnByValue: true,
    awaitPromise,
  })
  console.log(JSON.stringify(result, null, 2))
} catch (error) {
  console.error(String(error))
  process.exitCode = 1
} finally {
  ws.close()
}
