import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * Source-level guards for the P2.3 staff drawer and the P2.3a voice badge, in
 * the shell-render style: the ball page is browser-only, so live code (comments
 * stripped) and the shipped HTML/CSS are what get pinned.
 */
const here = fileURLToPath(new URL('.', import.meta.url))

function source(relative: string): string {
  return readFileSync(join(here, relative), 'utf8').replaceAll('\r\n', '\n')
}

const shell = source('../assets/shell.js')
const code = shell.replaceAll(/\/\*[\s\S]*?\*\//g, '').replaceAll(/^\s*\/\/.*$/gm, '')
const html = source('../assets/floating.html')
const css = source('../assets/floating.css')
const preload = source('../preload.cjs')
const main = source('../src/main.ts')

describe('staff drawer UI guards', () => {
  it('mounts the staff button, drawer, and voice badge in the panel markup', () => {
    assert.match(html, /<button id="staff" type="button" aria-pressed="false">/)
    assert.match(html, /<div id="staff-drawer" role="dialog"/)
    assert.match(html, /id="staff-drawer-body"/)
    assert.match(html, /<button id="voice-button" type="button" aria-pressed="false">/)
  })

  it('exposes the drawer and voice IPC surface in the preload bridge', () => {
    assert.match(preload, /requestStaff\(\)/)
    assert.match(preload, /ipcRenderer\.invoke\('orb:staff-state'\)/)
    assert.match(preload, /voiceStart\(\)/)
    assert.match(preload, /voiceStop\(\)/)
    assert.match(preload, /readClipboard\(\)/)
  })

  it('renders groups, nested children, and the project book from the snapshot', () => {
    assert.match(code, /function renderStaff\(\)/)
    assert.match(code, /state\.groups/)
    assert.match(code, /appendStaffNode\(list, node\)/)
    assert.match(code, /node\.children/)
    assert.match(code, /messages\.staffProjects/)
    // No title is fabricated: a missing title falls back to the untitled label.
    assert.match(code, /messages\.untitled/)
  })

  it('opens sessions through the existing socket path and closes the drawer first', () => {
    assert.match(code, /setStaffOpen\(false\)\s*if \(node\.sessionId !== sessionId\) api\.openSession\(node\.sessionId\)/)
  })

  it('fails in the UI language, not with raw protocol errors', () => {
    assert.match(code, /messages\.staffLoadFailed\.replace\('\{reason\}'/)
    assert.match(code, /messages\.staffOpenFailed\.replace\('\{reason\}'/)
  })

  it('never fabricates a workspace name or a session title', () => {
    assert.match(code, /messages\.untitledWorkspace/)
    assert.equal(code.includes("'（无标题'"), false)
  })

  it('styles the drawer and badge from the existing floating.css vocabulary', () => {
    assert.match(css, /#staff \{/)
    assert.match(css, /#staff-drawer \{/)
    assert.match(css, /#voice-button \{/)
    assert.match(css, /-webkit-app-region: no-drag/)
    // The drawer is a flex sibling of the transcript, never an overlay on the composer.
    assert.match(css, /#staff-drawer \{\s*flex: 1/)
    assert.match(css, /#staff-drawer\[hidden\] \{\s*display: none/)
  })
})

describe('voice badge UI guards', () => {
  it('keeps one start/stop cycle at a time', () => {
    assert.match(code, /if \(voiceBusy \|\| voiceActive\) return/)
    assert.match(code, /voiceBusy = true/)
  })

  it('stops on click, Space (outside editors), and Escape', () => {
    assert.match(code, /toggleVoice\(\)/)
    assert.match(code, /event\.code !== 'Space'/)
    assert.match(code, /target\.isContentEditable \|\| target\.tagName === 'TEXTAREA'/)
    assert.match(code, /event\.key === 'Escape'/)
  })

  it('holds right Ctrl/Alt as push-to-talk and cancels on a second key', () => {
    assert.match(code, /event\.code === 'ControlRight' \|\| event\.code === 'AltRight'/)
    assert.match(code, /120\)/)
    assert.match(code, /pttHold\.cancelled = true/)
    // The push keys themselves never reach the composer while held.
    assert.match(code, /if \(isPushToTalkKey\(event\)\) \{[\s\S]*?event\.preventDefault\(\)/)
  })

  it('focuses the composer before start and recovers from the clipboard after stop', () => {
    assert.match(code, /voicePromptBefore = prompt\.textContent/)
    assert.match(code, /recoverFromClipboard\(\)/)
    assert.match(code, /messages\.clipboardRecovered/)
    assert.match(code, /messages\.clipboardEmpty/)
    assert.match(code, /insertPlainText\(prompt, text\)/)
  })

  it('routes voice through the host HTTP face, not the socket, in the main process', () => {
    assert.match(main, /'orb:voice-http-start'/)
    assert.match(main, /'orb:voice-http-stop'/)
    assert.match(main, /\/\.dsh-orb\/voice\//)
    assert.match(main, /'orb:staff-state'/)
    assert.match(main, /\/\.dsh-orb\/staff\/state/)
    // A 26px circular badge is pinned in CSS, not inline.
    assert.match(css, /width: 26px/)
    assert.match(css, /border-radius: 999px/)
  })
})
