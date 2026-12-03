import { app } from 'electron'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import ffmpeg from 'ffmpeg-static'

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'previewv-media-versions-'))
app.setPath('userData', path.join(root, 'profile'))
const shot = 'TRA_0010_comp_'
const name = v => shot + 'v' + String(v).padStart(3, '0') + '_rec709.mp4'
const file = n => path.join(root, n)
const clip = (n, color) => execFileSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i',
  'color=c=' + color + ':s=96x64:r=24', '-frames:v', '8', '-pix_fmt', 'yuv420p', file(n)], { windowsHide: true })
clip(name(1), 'red')
clip(name(10), 'blue')
fs.copyFileSync(file(name(1)), file(shot + 'v099_rec709_ViewInCut.mp4'))
fs.copyFileSync(file(name(1)), file(name(1).replace('0010', '0020')))
fs.copyFileSync(file(name(1)), file(name(10).replace('0010', '0020')))
for (const v of ['001', '002']) {
  execFileSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=red:s=32x32',
    '-frames:v', '1', file('REF_v' + v + '.png')], { windowsHide: true })
}
const original = { type: 'video', id: 'original', x: 30, y: 60, width: 220, height: 160,
  fileName: name(1), videoPath: file(name(1)), aspectApplied: true, flipX: true, uiColor: '#ff00ff',
  cerebroBrief: { status: 'ready', text: 'test brief', shot: 'TRA_0010', importedAt: '2026-11-01' } }
const lockedName = name(1).replace('0010', '0020')
const fixture = { version: 2, viewport: { x: 0, y: 0, scale: 1 }, meta: { createdAt: '2026-11-01', updatedAt: '2026-11-01' }, items: [
  original, { ...original, id: 'locked', x: 500, fileName: lockedName, videoPath: file(lockedName), locked: true },
  { type: 'note', id: 'note', text: 'occupies right side', x: 250, y: 60, width: 210, height: 160 },
  { type: 'image', storage: 'linked', id: 'ref', x: 30, y: 500, width: 100, height: 100,
    imageSourcePath: file('REF_v001.png'), fileName: 'REF_v001.png', sourceVideoId: '' },
] }
const projectPath = file('legacy.previewv')
fs.writeFileSync(projectPath, JSON.stringify(fixture))
process.argv.push(projectPath)
let win
app.on('browser-window-created', (_event, w) => {
  win = w
  w.hide()
  w.show = () => {}
  w.focus = () => {}
  w.webContents.setBackgroundThrottling(false)
  w.webContents.debugger.attach('1.3')
})
const packaged = process.argv.includes('--packaged')
if (packaged) Object.defineProperty(process, 'resourcesPath', { value: path.join(repo, 'release/win-unpacked/resources') })
await import(pathToFileURL(path.join(repo, packaged ? 'release/win-unpacked/resources/app.asar/out/main/index.js' : 'out/main/index.js')).href)

const evaluate = code => win.webContents.executeJavaScript(code, true)
const delay = ms => new Promise(resolve => setTimeout(resolve, ms))
async function until(check, label) {
  const end = Date.now() + 15000
  while (Date.now() < end) { if (await check()) return; await delay(40) }
  throw Error('Timeout: ' + label)
}
async function press(code, vk, modifiers = 0) {
  for (const type of ['keyDown', 'keyUp']) {
    await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent', { type, code, key: code.replace('Key', ''), windowsVirtualKeyCode: vk, modifiers })
  }
}
const tileCount = () => evaluate('document.querySelectorAll("[data-item-id]").length')
const notice = () => evaluate('document.querySelector("[data-media-version-status]")?.textContent || ""')
const frameColor = id => evaluate(`(() => {
  const v = document.querySelector('[data-item-id="${id}"] video')
  if (!v || v.readyState < 2) return null
  const c = document.createElement('canvas'); const ctx = c.getContext('2d')
  ctx.drawImage(v, 0, 0); return [...ctx.getImageData(5, 5, 1, 1).data].slice(0, 3)
})()`)
const menu = (action, p) => evaluate('window.dispatchEvent(new CustomEvent("project-menu-action",{detail:' + JSON.stringify({ action, path: p }) + '}))')
const itemsOnDisk = () => JSON.parse(fs.readFileSync(projectPath, 'utf8')).items
const timeout = setTimeout(() => app.exit(1), 95000)
app.whenReady().then(async () => {
  try {
    await until(() => win && tileCount().then(n => n === 4), 'old project open')
    await until(() => frameColor('original').then(c => c && c[0] > 200), 'original pixels')
    await until(() => evaluate('!document.querySelector("[data-project-loading]")'), 'project ready')
    await press('KeyH', 72, 8)
    await until(() => evaluate('document.querySelector("[data-important-hotkeys-modal]")?.textContent.includes("F6")'), 'Shift+H')
    await press('F5', 116)
    assert.equal(await notice(), '')
    await press('Escape', 27)
    await press('KeyI', 73)
    await until(() => evaluate('document.querySelector("[data-previewv-modal]")?.textContent.includes("F5")'), 'guide')
    await press('Escape', 27)
    await evaluate('const input=document.createElement("textarea"); input.id="typing"; document.body.append(input); input.focus()')
    await press('F6', 117)
    assert.equal(await notice(), '')
    await evaluate('document.getElementById("typing").remove()')
    await press('F6', 117)
    await until(() => notice().then(s => s.includes('Добавлено версий · 2')), 'F6 adds video and linked image')
    assert.equal(await tileCount(), 6)
    await until(() => evaluate("[...document.querySelectorAll('video')].some(v => v.src.includes('v010'))"), 'new video attached')
    const newVideo = await evaluate(`[...document.querySelectorAll('video')].find(v => v.src.includes('v010'))?.closest('[data-item-id]').dataset.itemId`)
    await until(() => frameColor(newVideo).then(c => c && c[2] > 200), 'new blue pixels')
    assert.ok((await frameColor('original'))[0] > 200)
    await press('F6', 117)
    await until(() => notice().then(s => s.includes('Новых версий')), 'F6 idempotent')
    await press('KeyZ', 90, 2)
    await until(() => tileCount().then(n => n === 4), 'one undo removes both')
    await press('F6', 117)
    await until(() => tileCount().then(n => n === 6), 'add again')
    await menu('save')
    await until(() => itemsOnDisk().length === 6, 'save F6')
    const afterAdd = itemsOnDisk()
    const added = afterAdd.find(i => i.fileName === name(10))
    const intersects = (a, b) => a.x < b.x+b.width && a.x+a.width > b.x && a.y < b.y+b.height && a.y+a.height > b.y
    assert.ok(added && afterAdd.every(i => i.id === added.id || !intersects(i, added)), 'place beside old without covering another tile')
    clip(name(11), 'lime')
    await press('F5', 116)
    await until(() => notice().then(s => s.includes('Обновлено плиток · 1')), 'F5 updates only newest on board')
    await until(() => frameColor(added.id).then(c => c && c[1] > 200), 'F5 changed actual media')
    assert.ok((await frameColor('original'))[0] > 200)
    await press('KeyZ', 90, 2)
    await until(() => frameColor(added.id).then(c => c && c[2] > 200), 'undo F5 restores old media')
    await press('F5', 116)
    await until(() => frameColor(added.id).then(c => c && c[1] > 200), 'replace after undo')
    await menu('save')
    await until(() => itemsOnDisk().some(i => i.videoPath === file(name(11))), 'save F5')
    const saved = itemsOnDisk()
    const updated = saved.find(i => i.id === added.id)
    assert.deepEqual(updated, { ...added, fileName: name(11), videoPath: file(name(11)) })
    assert.deepEqual(saved.find(i => i.id === 'original'), afterAdd.find(i => i.id === 'original'))
    assert.equal(saved.find(i => i.id === 'locked').videoPath, file(lockedName))
    await until(() => evaluate('window.__previewvProjectState?.dirty === false'), 'save acknowledged by renderer')
    await menu('close-project')
    await until(() => tileCount().then(n => n === 0), 'close saved project')
    await menu('open-recent', projectPath)
    await until(() => frameColor(added.id).then(c => c && c[1] > 200), 'reopened latest media')
    await until(() => evaluate('!document.querySelector("[data-project-loading]")'), 'reopened board ready')
    await press('F6', 117)
    await until(() => notice().then(s => s.includes('Новых версий')), 'reopened board has no duplicate')
    console.log('PASS: native F5/F6, guide/Shift+H and typing, matching variant, video pixels, linked images, locks, adjacent placement, idempotence, undo, save and reopen')
    clearTimeout(timeout); app.exit(0)
  } catch (error) {
    console.error(error, await notice().catch(() => ''))
    clearTimeout(timeout); app.exit(1)
  }
})
