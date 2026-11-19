import { app, ipcMain } from 'electron'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { execFileSync } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const dir = path.join(repo, '.tmp-large-project-test')
const fixture = path.join(dir, 'folder-import-fixture')
const require = createRequire(import.meta.url)
fs.mkdirSync(fixture, { recursive: true })
const ffmpeg = require('ffmpeg-static')
const samples = {}
for (const [codec, encoder] of [['h264', 'libx264'], ['prores', 'prores_ks'], ['mjpeg', 'mjpeg']]) {
  samples[codec] = path.join(dir, 'folder-import-' + codec + '.mov')
  execFileSync(ffmpeg, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=24', '-frames:v', '12', '-c:v', encoder, samples[codec]], { windowsHide: true })
}
const corrupt = path.join(dir, 'folder-import-corrupt.mov')
const missing = path.join(dir, 'folder-import-missing.mov')
fs.writeFileSync(corrupt, 'corrupt test video')
for (let i = 0; i < 128; i++) fs.copyFileSync(samples.h264, path.join(fixture, String(i).padStart(4, '0') + '.mov'))
const sourceIndex = process.argv.indexOf('--source')
const source = sourceIndex < 0 ? fixture : process.argv[sourceIndex + 1]
if (!source || !path.isAbsolute(source)) throw new Error('Source must be an absolute folder path')
app.setPath('userData', path.join(dir, 'folder-import-profile-' + Date.now()))
let win
const inspected = []
const resolved = new Set()
const register = ipcMain.handle.bind(ipcMain)
ipcMain.handle = (channel, handler) => {
  if (channel === 'pick-folder-dialog') return register(channel, async () => source)
  if (channel === 'inspect-video-sources') return register(channel, async (event, payload) => {
    const started = Date.now()
    const rows = await handler(event, payload)
    inspected.push({ count: payload.paths.length, ms: Date.now() - started, rows })
    return rows
  })
  if (channel === 'resolve-video-source') return register(channel, async (event, payload) => {
    const result = await handler(event, payload)
    resolved.add(payload.path)
    return result
  })
  return register(channel, handler)
}
app.on('browser-window-created', (_event, created) => {
  win = created; win.hide(); win.show = () => {}; win.focus = () => {}
  win.webContents.setBackgroundThrottling(false)
})
const packaged = process.argv.includes('--packaged')
if (packaged) Object.defineProperty(process, 'resourcesPath', { value: path.join(repo, 'release/win-unpacked/resources') })
await import(pathToFileURL(path.join(repo, packaged ? 'release/win-unpacked/resources/app.asar/out/main/index.js' : 'out/main/index.js')).href)
const delay = ms => new Promise(resolve => setTimeout(resolve, ms))
const evaluate = code => win.webContents.executeJavaScript(code, true)
async function until(check, label, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) { if (await check()) return; await delay(40) }
  throw new Error('Timed out: ' + label)
}
const timeout = setTimeout(() => { console.error('Folder import timed out'); app.exit(1) }, 150000)
app.whenReady().then(async () => {
  try {
    await until(() => win && evaluate(`!!document.getElementById('previewv-canvas-root')`), 'app ready')
    const probePaths = [samples.h264, samples.prores, samples.mjpeg, corrupt, missing]
    const probe = await evaluate(`window.electronAPI.projectAPI.inspectVideoSources({paths:${JSON.stringify(probePaths)},requestId:'fixture-probe'})`)
    assert.equal(probe.length, 3, 'corrupt and missing files do not block remaining files')
    assert.equal(probe.find(row => row.path === samples.prores).isProres, true)
    assert.equal(probe.find(row => row.path === samples.mjpeg).isMjpeg, true)
    assert.equal(probe.find(row => row.path === samples.h264).isProres, false)
    const paths = await evaluate(`window.electronAPI.projectAPI.enumerateFolderMedia(${JSON.stringify(source)})`)
    assert.ok(paths.length >= 100, 'exercise a large batch')
    await evaluate(`(() => {
      window.__inspectionEvents = []; window.__inspectionUi = [];
      window.addEventListener('video-inspection-progress', e => window.__inspectionEvents.push(e.detail));
      window.__inspectionTimer = setInterval(() => {
        const overlay = document.querySelector('[data-project-loading]');
        if (overlay) window.__inspectionUi.push(overlay.textContent);
      }, 20);
      window.dispatchEvent(new CustomEvent('project-menu-action', {detail:{action:'add-folder'}}));
    })()`)
    const started = Date.now()
    await until(() => evaluate(`document.querySelectorAll('video').length === ${paths.length} && !document.querySelector('[data-project-loading]')`), 'all folder tiles imported', 120000)
    await until(() => resolved.size === paths.length, 'all video sources resolved', 30000)
    await until(() => evaluate(`[...document.querySelectorAll('video[src]')].some(video => video.readyState >= 2)`), 'visible frames ready')
    const result = await evaluate(`(() => {
      clearInterval(window.__inspectionTimer);
      const videos = [...document.querySelectorAll('video')];
      return { events:window.__inspectionEvents, ui:window.__inspectionUi,
        tiles:videos.length, attached:videos.filter(v=>v.hasAttribute('src')).length,
        ready:videos.filter(v=>v.readyState>=2).length, errors:videos.filter(v=>v.error).length,
        playing:videos.filter(v=>!v.paused).length };
    })()`)
    assert.equal(result.events.length, paths.length + 1)
    assert.deepEqual(result.events.map(event => event.completed), Array.from({length:paths.length+1},(_,i)=>i))
    assert.ok(result.events.every(event => event.total === paths.length && !event.failed))
    assert.equal(new Set(result.events.map(event => event.requestId)).size, 1)
    assert.ok(result.ui.some(text => /Проверка видео/.test(text) && /[1-9]\d*\//.test(text) && /\.mov/i.test(text)), 'counter and current file are rendered during import')
    assert.ok(result.attached > 0 && result.attached <= 24, 'batch respects decoder budget')
    assert.ok(result.ready > 0)
    assert.equal(result.errors, 0)
    assert.equal(result.playing, 0, 'large batch starts paused')
    const last = inspected.at(-1)
    const summary = {source, tiles:result.tiles, inspectMs:last.ms, importMs:Date.now()-started, progressUpdates:result.events.length, attached:result.attached, ready:result.ready, errors:result.errors,
      codecs:last.rows.reduce((out,row)=>{const key=row.isProres?'prores':row.isMjpeg?'mjpeg':'other';out[key]=(out[key]||0)+1;return out},{})}
    fs.writeFileSync(path.join(dir, 'folder-import-result.json'), JSON.stringify(summary,null,2))
    console.log('PASS: H264/ProRes/MJPEG classification; corrupt files do not block the batch; Add folder imports every file, renders live progress and respects decoder budget')
    console.log(JSON.stringify(summary))
    clearTimeout(timeout); app.exit(0)
  } catch (error) {
    console.error(error)
    if (win) fs.writeFileSync(path.join(dir,'folder-import-failed.png'), (await win.webContents.capturePage()).toPNG())
    clearTimeout(timeout); app.exit(1)
  }
})
