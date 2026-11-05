import { app, ipcMain, dialog, shell } from 'electron'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { execFileSync } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const dir = path.join(repo, '.tmp-prm-briefs-test'); fs.mkdirSync(dir, { recursive: true })
const require = createRequire(import.meta.url)
const { scanPrmDirectory } = require(path.join(repo, '.tmp-tests/electron/main/prmScanner.js'))
const { importPrmBriefs } = require(path.join(repo, '.tmp-tests/electron/main/cerebroPrmBriefs.js'))
const ffmpeg = require('ffmpeg-static')
execFileSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=24', '-frames:v', '24', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-an', path.join(dir, 'source.mov')], { windowsHide: true, timeout: 15000 })
const root = path.join(dir, 'prm'); fs.mkdirSync(root, { recursive: true })
for (const name of ['TEST_0010_prm.mov', 'TEST_0010_prm_v002.mov', 'TEST_0010_prm_PROMO.mov', 'TEST_0020_prm.mov', 'TEST_9990_prm.mov']) fs.copyFileSync(path.join(dir, 'source.mov'), path.join(root, name))
execFileSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'color=green:size=160x90', '-frames:v', '1', '-threads', '1', path.join(root, 'TEST_0010_prm.png')], { windowsHide: true, timeout: 15000 })
const projectPath = path.join(dir, 'briefs.previewv')
const original = { version: 2, items: [], viewport: { x: 0, y: 0, scale: 1 }, meta: { createdAt: '2026-10-14T10:00:00Z', updatedAt: '2026-10-14T10:00:00Z' } }
fs.writeFileSync(projectPath, JSON.stringify(original)); process.argv.push(projectPath)
app.setPath('userData', path.join(dir, 'profile-' + Date.now()))
let queryCount = 0, imports = 0, saveCount = 0, offline = false, failIpc = false
const requests = []
const query = async sql => {
  queryCount++
  if (offline) throw Error('offline')
  if (sql.includes('getTaskID_byURL')) return [[10]]
  if (sql.includes('taskQuery_11')) return [ [0, 1, 10, 0, 'TEST_0010', '', ...Array(18).fill(null), 456], [0, 2, 10, 0, 'TEST_0020', '', ...Array(18).fill(null), 456] ]
  if (sql.includes('getTaskDefinitionId')) return [[1, 101], [2, 102]]
  return [[0, 101, 1, 0, 0, 0, 0, '<p>Убрать тестовый маркер.</p><p>Сохранить тени.</p>' + '<p>Дополнительная строка тестового ТЗ для проверки прокрутки.</p>'.repeat(30)], [0, 102, 2, 0, 0, 0, 0, '<p>&nbsp;</p>']]
}
const handlers = {
  'studio:get-import-layout': async () => ({ scenes: ['TEST'], episodes: [] }),
  'prm:get-years': async () => ['2026'], 'prm:get-projects': async () => ['Test'], 'prm:get-scenes': async () => ['TEST'],
  'scan-prm': async (_event, payload) => scanPrmDirectory(root, payload.lastVersionOnly),
  'prm:import-briefs': async (_event, payload) => {
    imports++; requests.push(payload)
    if (failIpc) throw Error('Simulated IPC failure')
    return importPrmBriefs(payload, async () => query)
  },
}
const register = ipcMain.handle.bind(ipcMain)
ipcMain.handle = (channel, handler) => register(channel, handlers[channel] || (channel === 'save-project' ? async (...args) => { const result = await handler(...args); saveCount++; return result } : handler))
const prompts = []
dialog.showMessageBox = async (_win, options) => {
  if (options.message === 'Save changes to the project?') return { response: 1, checkboxChecked: false }
  prompts.push(options)
  throw Error('Unexpected dialog: ' + options.message)
}
const opened = []; shell.openExternal = async url => { opened.push(url) }
let win
app.on('browser-window-created', (_event, created) => {
  win = created; win.hide(); win.show = () => {}; win.focus = () => {}; win.setSize(1200, 850)
  win.webContents.setBackgroundThrottling(false)
  win.webContents.once('did-finish-load', () => { void win.webContents.executeJavaScript('window.alert = text => { window.__testAlerts = [...(window.__testAlerts || []), text] }; true') })
})
const packaged = process.argv.includes('--packaged')
if (packaged) Object.defineProperty(process, 'resourcesPath', { value: path.join(repo, 'release/win-unpacked/resources') })
await import(pathToFileURL(path.join(repo, packaged ? 'release/win-unpacked/resources/app.asar/out/main/index.js' : 'out/main/index.js')).href)
const delay = ms => new Promise(resolve => setTimeout(resolve, ms))
const evaluate = code => win.webContents.executeJavaScript(code, true).catch(error => { console.error('Failed renderer check:', code); throw error })
async function until(check, label) { const deadline = Date.now() + 15000; while (Date.now() < deadline) { if (await check()) return; await delay(40) } throw Error('Timed out: ' + label) }
async function openPrm({ start = true, allVersions = false } = {}) {
  await evaluate(`document.getElementById('previewv-canvas-root').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 100, clientY: 450 }))`)
  await until(() => evaluate(`!![...document.querySelectorAll('button')].find(b => b.textContent.replace(/\\s/g, '') === 'ImportPRM')`), 'PRM menu')
  await evaluate(`[...document.querySelectorAll('button')].find(b => b.textContent.replace(/\\s/g, '') === 'ImportPRM').click()`)
  await until(() => evaluate(`!!document.querySelector('[role=dialog] input[type=checkbox]')`), 'PRM modal')
  await until(() => evaluate(`![...document.querySelectorAll('[role=dialog] button')].find(b => b.textContent.trim() === 'Импортировать').disabled`), 'import enabled')
  assert.match(await evaluate(`document.querySelector('[data-prm-auto-briefs]').textContent`), /автоматически/)
  assert.equal(await evaluate(`document.querySelector('[role=dialog] input[type=checkbox]').checked`), true)
  if (allVersions) await evaluate(`document.querySelector('[role=dialog] input[type=checkbox]').click()`)
  if (start) await evaluate(`[...document.querySelectorAll('[role=dialog] button')].find(b => b.textContent.trim() === 'Импортировать').click()`)
}
async function save() {
  const before = saveCount
  await evaluate(`window.dispatchEvent(new CustomEvent('project-menu-action', { detail: { action: 'save' } }))`)
  await until(async () => saveCount > before, 'project saved')
  return JSON.parse(fs.readFileSync(projectPath, 'utf8'))
}
async function hover(id, shift) {
  await evaluate(`(() => { const tile = document.querySelector('[data-item-id="${id}"]'); const r = tile.getBoundingClientRect(); tile.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: r.x + 30, clientY: r.y + 30, shiftKey: ${shift}, buttons: 0 })); return true })()`)
}
const visible = () => evaluate(`!!document.querySelector('[data-prm-brief-popup]')`)
async function release() { await evaluate(`window.dispatchEvent(new KeyboardEvent('keyup', { key: 'Shift', bubbles: true, shiftKey: false }))`); await until(async () => !await visible(), 'popup hidden') }
const timeout = setTimeout(() => { console.error('PRM brief check timed out'); app.exit(1) }, 70000)
app.whenReady().then(async () => {
  try {
    await until(() => win && evaluate(`!!document.getElementById('previewv-canvas-root')`), 'canvas')
    await delay(250)
    await openPrm({ start: false })
    await evaluate(`[...document.querySelectorAll('[role=dialog] button')].find(b => b.textContent.trim() === 'Отмена').click()`)
    let saved = await save(); assert.equal(saved.items.length, 0)
    assert.equal(imports, 0); assert.equal(queryCount, 0)
    await openPrm(); await until(() => evaluate(`!document.querySelector('[aria-modal=true]')`), 'automatic latest brief import completed')
    saved = await save(); assert.equal(saved.items.length, 5); assert.equal(imports, 1); assert.equal(queryCount, 4)
    const imported = saved.items
    assert.ok(imported.every(i => i.cerebroBrief)); assert.ok(imported.some(i => i.type === 'image' && i.cerebroBrief.status === 'ready'))
    assert.ok(imported.some(i => i.cerebroBrief.status === 'empty')); assert.ok(imported.some(i => i.cerebroBrief.status === 'not-found'))
    await openPrm({ allVersions: true }); await until(() => evaluate(`!document.querySelector('[aria-modal=true]')`), 'automatic all versions brief import completed')
    saved = await save(); assert.equal(saved.items.length, 11); assert.equal(imports, 2); assert.equal(queryCount, 8)
    assert.equal(prompts.length, 0); assert.deepEqual(requests.map(r => r.fileNames.length), [5, 6])
    const allVersions = saved.items.slice(5)
    assert.ok(allVersions.every(i => i.cerebroBrief))
    const sameShot = allVersions.filter(i => i.cerebroBrief.shot === 'TEST_0010')
    assert.ok(sameShot.length >= 3)
    assert.ok(sameShot.every(i => JSON.stringify(i.cerebroBrief) === JSON.stringify(sameShot[0].cerebroBrief)))
    console.log('PASS: latest/all PRM versions and images fetch briefs automatically with no confirmation; ready/empty/missing states and shared definitions preserved; cancelling before import makes zero calls')
    // Arrange only the test copy, then reopen it offline through the real project-open flow.
    offline = true
    saved.items = imported.map((item, i) => ({ ...item, x: 30 + (i % 4) * 240, y: 130 + Math.floor(i / 4) * 240, width: 210, height: 195, aspectApplied: true }))
    fs.writeFileSync(projectPath, JSON.stringify(saved))
    await evaluate(`window.dispatchEvent(new CustomEvent('project-menu-action', { detail: { action: 'open-recent', path: ${JSON.stringify(projectPath)} } }))`)
    await until(() => evaluate(`document.querySelectorAll('video').length === 4`), 'offline project reopened')
    await until(() => evaluate(`![...document.querySelectorAll('div')].some(el => el.className.includes('z-[7000]'))`), 'preloading overlay finished')
    const ready = imported.find(i => i.type === 'video' && i.cerebroBrief.status === 'ready')
    await hover(ready.id, false); assert.equal(await visible(), false)
    await evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Shift', bubbles: true, shiftKey: true }))`)
    await until(visible, 'Shift pressed while already hovering')
    assert.match(await evaluate(`document.querySelector('[data-prm-brief-text]').textContent`), /Убрать тестовый маркер/)
    assert.equal(await evaluate(`(() => { const p=document.querySelector('[data-prm-brief-popup]'); const r=p.getBoundingClientRect(); const t=p.querySelector('[data-prm-brief-text]'); return r.x >= 0 && r.y >= 0 && r.bottom <= innerHeight && t.scrollHeight > t.clientHeight })()`), true)
    await evaluate(`document.querySelector('[data-prm-brief-text]').dispatchEvent(new PointerEvent('pointermove', { bubbles: true, shiftKey: true, buttons: 1 }))`)
    assert.equal(await visible(), true)
    fs.writeFileSync(path.join(dir, 'brief-popup.png'), (await win.webContents.capturePage()).toPNG())
    // Complete the simulated text selection before clicking the source link.
    await evaluate(`window.dispatchEvent(new PointerEvent('pointerup', { buttons: 0, shiftKey: true })); true`)
    await hover(ready.id, true); await until(visible, 'source link popup')
    const linkClick = await evaluate(`(() => { try { const button = document.querySelector('[data-prm-brief-popup] button'); if (!button) return 'Link missing'; button.click(); return 'clicked' } catch (error) { return error.message } })()`)
    assert.equal(linkClick, 'clicked')
    await until(async () => opened.length === 1, 'Cerebro source link'); assert.equal(opened[0], 'cerebro:/Test/episodes/TEST/TEST_0010?tid=1&pid=456')
    await release()
    const image = imported.find(i => i.type === 'image'); await hover(image.id, true); await until(visible, 'image brief'); await release()
    const empty = imported.find(i => i.cerebroBrief.status === 'empty'); await hover(empty.id, true); await until(visible, 'empty brief')
    assert.equal(await evaluate(`document.querySelector('[data-prm-brief-text]').textContent`), 'В Cerebro нет ТЗ для этой задачи.'); await release()
    const missing = imported.find(i => i.cerebroBrief.status === 'not-found'); await hover(missing.id, true); await until(visible, 'missing task')
    assert.match(await evaluate(`document.querySelector('[data-prm-brief-text]').textContent`), /Задача этого шота/); await release()
    await hover(ready.id, true); await until(visible, 'held Shift hover')
    await evaluate(`window.dispatchEvent(new PointerEvent('pointermove', { clientX: 5, clientY: 5, shiftKey: true }))`); await until(async () => !await visible(), 'leave tile')
    await hover(ready.id, true); await until(visible, 'before blur'); await evaluate(`window.dispatchEvent(new Event('blur'))`); await until(async () => !await visible(), 'blur hides popup')
    await hover(ready.id, true); await until(visible, 'before drag')
    await evaluate(`document.querySelector('[data-item-id="${ready.id}"]').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, buttons: 1, shiftKey: true }))`)
    await until(async () => !await visible(), 'pointer press hides popup')
    await evaluate(`window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, buttons: 0, shiftKey: false }))`)
    const dragBefore = await evaluate(`(() => { const r=document.querySelector('[data-item-id="${ready.id}"]').getBoundingClientRect(); return {x:r.x,y:r.y} })()`)
    await evaluate(`(() => {
      const tile=document.querySelector('[data-item-id="${ready.id}"]'); const r=tile.getBoundingClientRect();
      const opts={ bubbles:true, cancelable:true, button:0, buttons:1, clientX:r.x+40, clientY:r.y+10 };
      tile.dispatchEvent(new PointerEvent('pointerdown',opts));
      tile.dispatchEvent(new MouseEvent('mousedown',opts));
      document.dispatchEvent(new MouseEvent('mousemove',{...opts,clientX:opts.clientX+55,clientY:opts.clientY+25}));
      return true;
    })()`)
    await delay(80)
    await evaluate(`document.dispatchEvent(new MouseEvent('mouseup',{bubbles:true,button:0,buttons:0})); window.dispatchEvent(new PointerEvent('pointerup',{buttons:0})); true`)
    const dragAfter = await evaluate(`(() => { const r=document.querySelector('[data-item-id="${ready.id}"]').getBoundingClientRect(); return {x:r.x,y:r.y} })()`)
    assert.ok(Math.abs(dragAfter.x - dragBefore.x) > 20 || Math.abs(dragAfter.y - dragBefore.y) > 20, 'tile can still be dragged')
    assert.equal(imports, 2); assert.equal(queryCount, 8)
    assert.equal(await evaluate(`(window.__testAlerts || []).length`), 0)
    console.log('PASS: Shift held/pressed, release, leave, blur and drag suppression; ready/empty/missing/image popups; saved project works offline with zero extra queries')
    await openPrm(); await until(() => evaluate(`!document.querySelector('[aria-modal=true]')`), 'offline import completed without interruption')
    saved = await save(); assert.equal(saved.items.length, 10); assert.equal(imports, 3); assert.equal(queryCount, 9)
    const failed = saved.items.slice(5)
    assert.ok(failed.every(i => i.cerebroBrief?.status === 'error'))
    await hover(failed[0].id, true); await until(visible, 'offline error popup')
    assert.match(await evaluate(`document.querySelector('[data-prm-brief-text]').textContent`), /Не удалось загрузить ТЗ/); await release()
    failIpc = true
    await openPrm(); await until(() => evaluate(`!document.querySelector('[aria-modal=true]')`), 'IPC failure does not prevent media import')
    saved = await save(); assert.equal(saved.items.length, 15); assert.equal(imports, 4); assert.equal(queryCount, 9)
    assert.ok(saved.items.slice(10).every(i => i.cerebroBrief?.status === 'error'))
    assert.equal(await evaluate(`(window.__testAlerts || []).length`), 0); assert.equal(prompts.length, 0)
    console.log('PASS: offline Cerebro and a rejected IPC call still import all PRM without blocking dialogs; Shift popup reports unavailable briefs')
    clearTimeout(timeout); app.exit(0)
  } catch (error) {
    console.error(error)
    if (win) fs.writeFileSync(path.join(dir, 'failed.png'), (await win.webContents.capturePage()).toPNG())
    clearTimeout(timeout); app.exit(1)
  }
})
