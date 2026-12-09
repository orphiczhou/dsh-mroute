#!/usr/bin/env node
/**
 * Prepare the desktop profile for the absorbed personal-core bundle.
 *
 * Run only while DSH is fully stopped. It does NOT start/stop DSH and does not
 * touch the running session; it edits profile package.json + patch and prints
 * the pnpm command to install the staged tarball.
 *
 * Usage:
 *   node devtools/prepare-absorption.mjs --profile C:/Users/.../profiles/desktop \
 *     --tgz D:/Codes/.../tmp/local-dsh-personal-core-0.5.0-p2.2.tgz [--dry-run]
 */
import fs from 'node:fs'
import path from 'node:path'

const args = process.argv.slice(2)
const get = (name) => {
  const i = args.indexOf(`--${name}`)
  return i >= 0 ? args[i + 1] : undefined
}
const profile = get('profile')
const tgz = get('tgz')
const dryRun = args.includes('--dry-run')

if (!profile || !tgz) {
  console.error('usage: node prepare-absorption.mjs --profile <desktop profile> --tgz <bundle tgz> [--dry-run]')
  process.exit(2)
}
if (!fs.existsSync(path.join(profile, 'package.json'))) {
  console.error(`profile not found: ${profile}`)
  process.exit(2)
}
if (!fs.existsSync(tgz)) {
  console.error(`tgz not found: ${tgz}`)
  process.exit(2)
}

const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)
const pkgPath = path.join(profile, 'package.json')
const patchPath = path.join(profile, 'cordis.patch.yml')
const lockPath = path.join(profile, 'pnpm-lock.yaml')

if (!dryRun) {
  for (const file of [pkgPath, patchPath, lockPath]) {
    if (!fs.existsSync(file)) continue
    const backup = `${file}.bak-absorption-${stamp}`
    fs.copyFileSync(file, backup)
    console.log(`backup ${backup}`)
  }
}

const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'))
const bundles = pkg?.dsh?.profile?.bundles
if (!Array.isArray(bundles)) {
  console.error('package.json has no dsh.profile.bundles')
  process.exit(2)
}
const fileSpec = `file:${tgz.replace(/\\/g, '/')}`

const before = {
  orbBundle: bundles.includes('dsh-orb-quota'),
  orbDep: Boolean(pkg.dependencies?.['dsh-orb-quota']),
  pcDep: pkg.dependencies?.['@local/dsh-personal-core'],
}

pkg.dsh.profile.bundles = bundles.filter((b) => b !== 'dsh-orb-quota')
if (!pkg.dsh.profile.bundles.includes('@local/dsh-personal-core')) {
  pkg.dsh.profile.bundles.push('@local/dsh-personal-core')
}
pkg.dependencies ??= {}
delete pkg.dependencies['dsh-orb-quota']
pkg.dependencies['@local/dsh-personal-core'] = fileSpec

let patch = fs.readFileSync(patchPath, 'utf8')
const patchBefore = patch
// The old global row disabled the link plugin. The bundle patch now owns the
// `personal-core` insert; leaving this block would disable it again.
patch = patch.replace(/^- id: personal-core\n  disabled: (?:true|false)\n\n?/m, '')
if (patch === patchBefore) {
  console.warn('warning: no `- id: personal-core\\n  disabled: ...` block found; check profile patch manually')
}

console.log(JSON.stringify({
  dryRun,
  profile,
  tgz: fileSpec,
  before,
  after: {
    bundles: pkg.dsh.profile.bundles.length,
    hasOrbBundle: pkg.dsh.profile.bundles.includes('dsh-orb-quota'),
    hasPcBundle: pkg.dsh.profile.bundles.includes('@local/dsh-personal-core'),
    patchRemoved: patch !== patchBefore,
  },
}, null, 2))

if (!dryRun) {
  fs.writeFileSync(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`, 'utf8')
  fs.writeFileSync(patchPath, patch, 'utf8')
  console.log('\nprofile updated. Now fully stop DSH, then run:')
  console.log(`  pnpm.cmd install --dir "${profile}"`)
  console.log('then start DSH and verify: ball, chief chat, settings, voice, fs guard.')
}
