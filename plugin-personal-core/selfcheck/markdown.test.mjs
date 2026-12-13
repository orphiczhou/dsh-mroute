import test from 'node:test'
import assert from 'node:assert/strict'

import { renderMarkdown } from '../dist/helper/assets/markdown.js'

test('裸 Windows 附件路径渲染成可点击本地链接', () => {
  const html = renderMarkdown('附件：D:\\Codes\\DSH小插件\\plugin-personal-core\\docs\\27-g1-dialog.md', {})
  assert.match(html, /class="md-local-attachment"/)
  assert.match(html, /data-local-path="D:\\Codes\\DSH小插件\\plugin-personal-core\\docs\\27-g1-dialog\.md"/)
})

test('markdown 本地链接与 http 链接各走各的', () => {
  const html = renderMarkdown('[报告](D:/Codes/a.md) 与 https://example.com/x', {})
  assert.match(html, /data-local-path="D:\/Codes\/a.md"/)
  assert.match(html, /href="https:\/\/example\.com\/x"/)
})

test('含 .. 的穿越路径不生成本地链接', () => {
  const html = renderMarkdown('D:\\Codes\\..\\..\\Windows\\win.ini', {})
  assert.doesNotMatch(html, /md-local-attachment/)
})
