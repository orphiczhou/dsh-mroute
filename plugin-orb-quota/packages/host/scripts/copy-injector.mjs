/**
 * Copy the PowerShell push-to-talk injector next to the built host entry.
 *
 * `resolveInjectorScript()` prefers `./injector.ps1` beside `lib/index.js`, so
 * the packed tarball is self-contained; the personal-core checkout is only a
 * development fallback.
 */

import { copyFileSync, existsSync, mkdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const source = fileURLToPath(new URL('../assets/injector.ps1', import.meta.url))
const targetDir = fileURLToPath(new URL('../lib/', import.meta.url))
const target = fileURLToPath(new URL('../lib/injector.ps1', import.meta.url))

if (!existsSync(source)) {
  console.error(`copy-injector: missing ${source}`)
  process.exit(1)
}
mkdirSync(targetDir, { recursive: true })
copyFileSync(source, target)
console.log(`copy-injector: ${target}`)
