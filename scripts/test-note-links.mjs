/* Exercise the built app with Electron mouse/keyboard input and its real preload/IPC. */
import { app, shell } from 'electron'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
const __dirname = path.dirname(fileURLToPath(import.meta.url))

const testDir = path.resolve(__dirname, '../.tmp-note-links-test')
fs.mkdirSync(testDir, { recursive: true })
app.setPath('userData', path.join(testDir, 'user-data'))
const fixturePath = path.join(testDir, 'existing-note.previewv')
const webUrl = 'https://example.com/?previewv=note-links&encoded=%2f%252F'
const cerebroUrl = 'cerebro:/путь?tid=123&pid=456'
const noteText = `Ссылки\n${webUrl}\n${cerebroUrl}`
fs.writeFileSync(fixturePath, JSON.stringify({
  version: 1,
  viewport: { x: 0, y: 0, scale: 1 },
  meta: { createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' },
  items: [{ type: 'note', id: 'link-note', x: 150, y: 120, width: 900, height: 350, fontSize: 20, text: noteText }],
}))
process.argv.push(fixturePath)

const openedUrls = []
const nativeOpen = shell.openExternal.bind(shell)
let forwardToSystem = false
shell.openExternal = async (url) => {
  openedUrls.push(url)
  if (forwardToSystem) await nativeOpen(url)
}

let testWindow
app.on('browser-window-created', (_event, win) => {
  testWindow = win
  // Keep the smoke test from taking focus from the user's working project.
  win.hide()
  win.show = () => {}
  win.focus = () => {}
  win.webContents.setBackgroundThrottling(false)
  win.webContents.debugger.attach('1.3')
  win.webContents.on('console-message', (_event, level, message) => {
    if (level >= 3) console.error('Renderer:', message)
  })
})
const repo = path.resolve(__dirname, '..')
const packaged = process.argv.includes('--packaged')
if (packaged) Object.defineProperty(process, 'resourcesPath', { value: path.join(repo, 'release/win-unpacked/resources') })
await import(pathToFileURL(path.join(repo, packaged ? 'release/win-unpacked/resources/app.asar/out/main/index.js' : 'out/main/index.js')).href)

const pause = (ms = 50) => new Promise((resolve) => setTimeout(resolve, ms))
const evaluate = (code) => testWindow.webContents.executeJavaScript(code, true)
async function until(check, label) {
  const deadline = Date.now() + 12000
  while (Date.now() < deadline) {
    if (await check()) return
    await pause()
  }
  throw new Error(`Timed out: ${label}`)
}
async function point(selector) {
  return evaluate(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) throw new Error('Missing element: ' + ${JSON.stringify(selector)});
    const r = el.getClientRects()[0];
    return { x: Math.round(r.x + Math.min(r.width / 2, 100)), y: Math.round(r.y + r.height / 2) };
  })()`)
}
async function click(selector) {
  const p = await point(selector)
  await until(() => evaluate(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    const hit = document.elementFromPoint(${p.x}, ${p.y});
    return el === hit || el.contains(hit);
  })()`), `click target available: ${selector}`)
  await mouse('mousePressed', p)
  await mouse('mouseReleased', p)
  await pause()
}
async function mouse(type, p) {
  await testWindow.webContents.debugger.sendCommand('Input.dispatchMouseEvent', {
    type, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: type === 'mouseMoved' ? 0 : 1, ...p,
  })
}
async function geometry() {
  return evaluate(`(() => {
    const el = document.querySelector('[data-item-id="link-note"]');
    const r = el.getBoundingClientRect();
    return { x: r.x, y: r.y, width: r.width, height: r.height };
  })()`)
}
const timeout = setTimeout(() => { console.error('Note links smoke test timed out'); app.exit(1) }, 45000)

app.whenReady().then(async () => {
  await until(() => testWindow && evaluate('!!document.querySelector("[data-note-text-view]")'), 'existing note loaded')
  assert.equal(await evaluate('document.querySelector("[data-note-text-view]").textContent'), noteText)
  assert.equal(await evaluate('document.querySelectorAll("[data-note-text-view] a").length'), 2)
  assert.equal(await evaluate('getComputedStyle(document.querySelector("[data-note-text-view] a")).cursor'), 'pointer')
  assert.match(await evaluate('getComputedStyle(document.querySelector("[data-note-text-view] a")).textDecorationLine'), /underline/)
  const textMetrics = selector => evaluate(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)})
    const font = parseFloat(getComputedStyle(el).fontSize)
    const fits = el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight
    return { font, fits, height: el.clientHeight, width: el.clientWidth, scrollHeight: el.scrollHeight, scrollWidth: el.scrollWidth, bodyHeight: el.parentElement.clientHeight }
  })()`)
  const legacy = await textMetrics('[data-item-id=link-note] [data-note-text-view]')
  assert.ok(legacy.fits && legacy.font > 20, JSON.stringify(legacy))
  const beforeClick = await geometry()
  await evaluate('window.__noteDragStarts = 0; window.addEventListener("canvas-history-action", () => { window.__noteDragStarts++ })')
  await click('[data-note-text-view] a:nth-of-type(1)')
  await until(() => openedUrls.length === 1, 'web link reaches shell')
  assert.equal(openedUrls[0], webUrl)
  await click('[data-note-text-view] a:nth-of-type(2)')
  await until(() => openedUrls.length === 2, 'Cerebro link reaches shell')
  assert.equal(openedUrls[1], cerebroUrl)
  assert.deepEqual(await geometry(), beforeClick)
  assert.equal(await evaluate('window.__noteDragStarts'), 0)
  assert.equal(await evaluate('!!document.querySelector("[data-item-id=link-note] textarea")'), false)
  console.log('PASS: web/Cerebro links preserve exact URLs, open through preload/IPC/shell, underline/pointer, no tile movement')

  // A normal text click enters the same plain textarea used for editing.
  await evaluate(`(() => {
    const view = document.querySelector('[data-note-text-view]');
    const range = document.createRange(); range.selectNodeContents(view.firstChild);
    const r = range.getBoundingClientRect();
    window.__noteTextClickPoint = { x: Math.round(r.x + 15), y: Math.round(r.y + r.height / 2) };
  })()`)
  const textPoint = await evaluate('window.__noteTextClickPoint')
  await mouse('mousePressed', textPoint)
  await mouse('mouseReleased', textPoint)
  await until(() => evaluate('document.activeElement?.tagName === "TEXTAREA"'), 'plain-text editor focused')
  assert.equal(await evaluate('document.activeElement.value'), noteText)
  await evaluate('document.activeElement.setSelectionRange(0, 6)')
  assert.deepEqual(await evaluate('[document.activeElement.selectionStart, document.activeElement.selectionEnd]'), [0, 6])
  testWindow.webContents.insertText('Правка')
  await pause()
  const editedText = noteText.replace('Ссылки', 'Правка')
  assert.equal(await evaluate('document.activeElement.value'), editedText)
  assert.deepEqual(await geometry(), beforeClick)
  assert.equal(openedUrls.length, 2)
  await testWindow.webContents.debugger.sendCommand('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
  await testWindow.webContents.debugger.sendCommand('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
  await until(() => evaluate('!!document.querySelector("[data-note-text-view]")'), 'links restored after editing')
  assert.equal(await evaluate('document.querySelector("[data-note-text-view]").textContent'), editedText)
  await click('button[aria-label="Редактировать заметку"]')
  await until(() => evaluate('document.activeElement?.tagName === "TEXTAREA"'), 'edit button focused textarea')
  await evaluate('document.activeElement.blur()')
  await pause()
  console.log('PASS: text click and edit button, text selection/replacement, Escape/blur restore clickable links')

  const beforeDrag = await geometry()
  // Dispatch the drag in one renderer turn so real desktop mouse moves cannot affect it.
  await evaluate(`(() => {
    const header = document.querySelector('[data-item-id="link-note"] .cursor-grab')
    const r = header.getBoundingClientRect()
    const point = { bubbles: true, cancelable: true, button: 0, clientX: r.x + 90, clientY: r.y + 12 }
    header.dispatchEvent(new MouseEvent('mousedown', { ...point, buttons: 1 }))
    const end = { ...point, clientX: point.clientX + 60, clientY: point.clientY + 40 }
    document.dispatchEvent(new MouseEvent('mousemove', { ...end, buttons: 1 }))
    setTimeout(() => document.dispatchEvent(new MouseEvent('mouseup', { ...end, buttons: 0 })), 0)
  })()`)
  await pause()
  const afterDrag = await geometry()
  assert.equal(Math.round(afterDrag.x - beforeDrag.x), 60)
  assert.equal(Math.round(afterDrag.y - beforeDrag.y), 40)
  assert.equal(openedUrls.length, 2)
  console.log('PASS: header drag moves note, preserves text and does not open links')

  // Selecting text on the URL in edit mode must not trigger the system handler.
  await click('button[aria-label="Редактировать заметку"]')
  const editorPoint = await point('[data-item-id="link-note"] textarea')
  await mouse('mousePressed', editorPoint)
  await mouse('mouseMoved', { x: editorPoint.x + 60, y: editorPoint.y })
  await mouse('mouseReleased', { x: editorPoint.x + 60, y: editorPoint.y })
  await pause()
  assert.equal(openedUrls.length, 2)
  assert.equal(await evaluate('document.activeElement.selectionStart !== document.activeElement.selectionEnd'), true)
  assert.deepEqual(await geometry(), afterDrag)
  await evaluate('document.activeElement.blur()')
  await pause()
  const invalidResult = await evaluate('window.electronAPI.windowAPI.openExternalLink("file:///C:/test.exe")')
  assert.equal(invalidResult, false)
  assert.equal(openedUrls.length, 2)
  console.log('PASS: editing mouse selection cannot drag note/open URL; unsupported protocol rejected')
  fs.writeFileSync(path.join(testDir, 'note-links.png'), (await testWindow.webContents.capturePage()).toPNG())
  // Create a real note with N and exercise content and geometry changes without saving the fixture.
  await evaluate(`(() => {
    const canvas = document.getElementById('previewv-canvas-root')
    canvas.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 550, clientY: 315 }))
    canvas.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, code: 'KeyN', key: 'т' }))
  })()`)
  const newNote = '[data-item-id^="note-"]'
  const editor = newNote + ' textarea'
  const viewer = newNote + ' [data-note-text-view]'
  await until(() => evaluate(`document.activeElement?.matches(${JSON.stringify(editor)})`), 'new note editor focused')
  const replaceText = async text => {
    await evaluate('document.activeElement.select()')
    await testWindow.webContents.insertText(text)
    await until(() => evaluate(`document.activeElement.value === ${JSON.stringify(text)}`), 'new text committed')
  }
  const short = 'Готово'
  await replaceText(short)
  const shortMetrics = await textMetrics(editor)
  assert.ok(shortMetrics.fits && shortMetrics.font > 25, JSON.stringify(shortMetrics))
  const lines = 'Длинная строка с переносами, текстом и пробелами.'
  const url = 'https://example.test/' + 'very-long-segment'.repeat(40)
  const long = Array.from({ length: 60 }, () => lines).join('\n') + '\n\n' + url
  await replaceText(long)
  const longMetrics = await textMetrics(editor)
  assert.ok(longMetrics.fits && longMetrics.font < shortMetrics.font && longMetrics.font > 0, JSON.stringify(longMetrics))
  assert.equal(await evaluate('document.activeElement.selectionStart === document.activeElement.value.length'), true)
  await evaluate('document.activeElement.blur()')
  await until(() => evaluate(`document.querySelector(${JSON.stringify(viewer)})?.textContent === ${JSON.stringify(long)}`), 'all text preserved in view')
  assert.equal((await textMetrics(viewer)).fits, true)
  assert.equal(await evaluate(`document.querySelector(${JSON.stringify(viewer + ' a')})?.getAttribute('href')`), url)

  await evaluate(`document.querySelector(${JSON.stringify(newNote + ' button[aria-label="Редактировать заметку"]')}).click()`)
  await until(() => evaluate(`document.activeElement?.matches(${JSON.stringify(editor)})`), 'reopened editor')
  await replaceText(short)
  assert.equal((await textMetrics(editor)).font, shortMetrics.font, 'font grows again after removing text')
  await evaluate('document.activeElement.blur()')
  await until(() => evaluate(`!!document.querySelector(${JSON.stringify(viewer)})`), 'short note visible')
  const originalSize = await textMetrics(viewer)
  const biggerText = async () => evaluate(`(() => {
    const node = document.querySelector(${JSON.stringify(viewer)})
    const before = node.style.fontSize
    node.style.fontSize = parseFloat(before) + 0.25 + 'px'
    const overflow = node.scrollWidth > node.clientWidth || node.scrollHeight > node.parentElement.clientHeight
    node.style.fontSize = before
    return overflow
  })()`)
  assert.ok(await biggerText(), 'fitted size is within a quarter pixel of the largest usable font')

  async function resize(dx, dy) {
    await evaluate(`(() => {
      const tile = document.querySelector(${JSON.stringify(newNote)})
      const handle = tile.parentElement.querySelector('[style*="se-resize"]')
      const r = handle.getBoundingClientRect()
      const start = { bubbles: true, cancelable: true, button: 0, clientX: r.x + r.width / 2, clientY: r.y + r.height / 2 }
      handle.dispatchEvent(new MouseEvent('mousedown', { ...start, buttons: 1 }))
      const end = { ...start, clientX: start.clientX + ${dx}, clientY: start.clientY + ${dy} }
      setTimeout(() => {
        window.dispatchEvent(new MouseEvent('mousemove', { ...end, buttons: 1 }))
        setTimeout(() => window.dispatchEvent(new MouseEvent('mouseup', end)), 0)
      }, 0)
    })()`)
  }
  await resize(200, 130)
  await until(async () => (await textMetrics(viewer)).font > originalSize.font * 1.3, 'text grows with frame')
  assert.equal((await textMetrics(viewer)).fits, true)
  await resize(-280, -210)
  await until(async () => (await textMetrics(viewer)).font < originalSize.font, 'text shrinks with frame')
  assert.equal((await textMetrics(viewer)).fits, true)
  assert.ok(await biggerText())
  const originalProject = JSON.parse(fs.readFileSync(fixturePath, 'utf8'))
  assert.equal(originalProject.items[0].fontSize, 20)
  assert.equal(originalProject.items[0].text, noteText)
  console.log('PASS: N note fills the frame at the largest fitting size, wraps long text and URLs in edit and view, and adapts to real tile resizing')

  if (process.argv.includes('--open-links')) {
    forwardToSystem = true
    for (const url of [webUrl, cerebroUrl]) {
      const opened = await evaluate(`window.electronAPI.windowAPI.openExternalLink(${JSON.stringify(url)})`)
      assert.equal(opened, true, `System handler failed: ${url}`)
      assert.equal(openedUrls.at(-1), url)
      console.log(`PASS: real Windows system handler accepted ${url}`)
    }
  }
  clearTimeout(timeout)
  app.exit(0)
}).catch((error) => {
  console.error(error)
  clearTimeout(timeout)
  app.exit(1)
})
