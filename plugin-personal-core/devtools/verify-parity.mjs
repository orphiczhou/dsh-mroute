import fs from 'node:fs'
import crypto from 'node:crypto'
import path from 'node:path'
const walk = (d, b = d, o = []) => {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name)
    if (e.isDirectory()) walk(p, b, o)
    else o.push(path.relative(b, p).replace(/\\/g, '/'))
  }
  return o
}
const sha = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex')
const A = walk('dist').sort()
const B = walk('bundle-v2/dist').sort()
const sa = new Set(A)
const sb = new Set(B)
const onlyA = A.filter((x) => !sb.has(x))
const onlyB = B.filter((x) => !sa.has(x))
const diff = []
for (const f of A) {
  if (sb.has(f) && sha('dist/' + f) !== sha('bundle-v2/dist/' + f)) diff.push(f)
}
console.log(JSON.stringify({ filesA: A.length, filesB: B.length, onlyA, onlyB, diff }, null, 1))
const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8'))
const pkgb = JSON.parse(fs.readFileSync('bundle-v2/package.json', 'utf8'))
console.log('pkg versions', pkg.version, pkgb.version, 'dsh equal', JSON.stringify(pkg.dsh) === JSON.stringify(pkgb.dsh))
const hooks = []
const scan = (d) => {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name)
    if (e.isDirectory()) scan(p)
    else if (/\.(js|cjs|mjs|json|html|css|yml)$/.test(e.name)) {
      const s = fs.readFileSync(p, 'utf8')
      for (const k of ['remote-debugging-port', '9223', 'P3-QA-TEMP']) {
        if (s.includes(k)) hooks.push(p + ' :: ' + k)
      }
    }
  }
}
scan('dist')
console.log('hooks', hooks)
const baks = walk('dist').filter((f) => /bak|\.orig$/.test(f))
console.log('baks', baks)
