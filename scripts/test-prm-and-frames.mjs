import { app, ipcMain } from 'electron'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { execFileSync } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const taskDir = path.join(repo, '.tmp-prm-frames-test')
fs.mkdirSync(taskDir, { recursive: true })
const require = createRequire(import.meta.url)
const { scanPrmDirectory } = require(path.join(repo, '.tmp-tests/electron/main/prmScanner.js'))
const clips = [ { name: '24fps.mp4', count: 48, fps: 24 }, { name: '25fps.mov', count: 50, fps: 25 }, { name: '2997fps.mp4', count: 60, fps: 30000 / 1001 } ]
const ffmpeg = require('ffmpeg-static')
function makeClip(name, rate, count, codec = 'libx264', extra = []) {
  execFileSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=' + rate, ...extra, '-frames:v', String(count), '-c:v', codec, '-pix_fmt', 'yuv420p', '-an', path.join(taskDir, name)], { windowsHide: true, timeout: 15000 })
}
for (const clip of clips) makeClip(clip.name, String(clip.fps === 30000 / 1001 ? '30000/1001' : clip.fps), clip.count)
makeClip('25fps.webm', '25', 50, 'libvpx')
makeClip('variable.mp4', '25', 20, 'libx264', ['-vf', "select='lt(n,10)+gte(n,20)',setpts=PTS-STARTPTS", '-fps_mode', 'vfr'])
app.setPath('userData', path.join(taskDir, 'profile-' + Date.now()))
const projectPath = path.join(taskDir, 'frames.previewv')
fs.writeFileSync(projectPath, JSON.stringify({ version: 1, viewport: { x: 0, y: 0, scale: 1 }, meta: { createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z' }, items: clips.map((clip, i) => ({
  type: 'video', id: `clip-${i}`, fileName: clip.name, videoPath: path.join(taskDir, clip.name), sourceFilePath: path.join(taskDir, clip.name), srcUrl: 'media:///' + path.join(taskDir, clip.name).replace(/\\/g, '/'), x: 20 + i * 370, y: 100, width: 320, height: 238, aspectApplied: true,
})) }))
process.argv.push(projectPath)
const originalProject = fs.readFileSync(projectPath, 'utf8')
const prmRoot = path.join(taskDir, 'local-prm')
fs.mkdirSync(prmRoot, { recursive: true })
for (const name of ['ARN_1420_prm_rec709.mov', 'ARN_1420_prm_v010_rec709.mov', 'ARN_1420_prm_rec709_PROMO.mov', 'ARN_1290_prm_rec709.mov']) fs.copyFileSync(path.join(taskDir, '25fps.mov'), path.join(prmRoot, name))
const scans = []
const handlers = {
  'studio:get-import-layout': async () => ({ scenes: ['Scene'], episodes: [] }),
  'prm:confirm-brief-import': async () => 'skip',
  'prm:get-years': async () => ['2026'], 'prm:get-projects': async () => ['LocalTest'], 'prm:get-scenes': async () => ['Scene'],
  'scan-prm': async (_event, payload) => { const result = await scanPrmDirectory(prmRoot, payload.lastVersionOnly); scans.push({ payload, result }); return result },
}
const register = ipcMain.handle.bind(ipcMain)
ipcMain.handle = (channel, handler) => register(channel, handlers[channel] || handler)
let win
app.on('browser-window-created', (_event, created) => {
  win = created; win.hide(); win.show = () => {}; win.focus = () => {}
  win.webContents.setBackgroundThrottling(false)
  win.webContents.debugger.attach('1.3')
  win.webContents.once('did-finish-load', () => { void win.webContents.executeJavaScript('window.alert = () => {}; true') })
})
const packaged = process.argv.includes('--packaged')
if (packaged) Object.defineProperty(process, 'resourcesPath', { value: path.join(repo, 'release/win-unpacked/resources') })
await import(pathToFileURL(path.join(repo, packaged ? 'release/win-unpacked/resources/app.asar/out/main/index.js' : 'out/main/index.js')).href)
const delay = ms => new Promise(resolve => setTimeout(resolve, ms))
const evaluate = code => win.webContents.executeJavaScript(code, true)
async function until(check, label) { const deadline = Date.now() + 15000; while (Date.now() < deadline) { if (await check()) return; await delay(40) } throw new Error('Timed out: ' + label) }
async function seek(index, pct) {
  await evaluate(`(() => {
    const track = document.querySelector('[data-item-id="clip-${index}"] [role=slider]');
    const r = track.getBoundingClientRect();
    const point = { bubbles: true, cancelable: true, pointerId: 1, pointerType: 'mouse', button: 0, clientX: r.x + r.width * ${pct}, clientY: r.y + r.height / 2 };
    track.dispatchEvent(new PointerEvent('pointerdown', { ...point, buttons: 1 }));
    window.dispatchEvent(new PointerEvent('pointerup', { ...point, buttons: 0 }));
    return true;
  })()`)
  const expected = 1 + Math.round((clips[index].count - 1) * pct)
  await until(() => evaluate(`!document.querySelector('[data-item-id="clip-${index}"] video').seeking && document.querySelector('[data-item-id="clip-${index}"] [data-current-frame]').textContent.trim() === '${expected}'`), `seek clip ${index} frame ${expected}`)
}

async function openPrm() {
  await evaluate(`document.getElementById('previewv-canvas-root').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 100, clientY: 450 }))`)
  await until(() => evaluate(`!![...document.querySelectorAll('button')].find(b => b.textContent.replace(/\\s/g, '') === 'ImportPRM')`), 'PRM menu')
  await evaluate(`[...document.querySelectorAll('button')].find(b => b.textContent.replace(/\\s/g, '') === 'ImportPRM').click()`)
  await until(() => evaluate(`!!document.querySelector('[role=dialog] input[type=checkbox]')`), 'PRM modal')
}
const timeout = setTimeout(() => { console.error('PRM/frame check timed out'); app.exit(1) }, 65000)
app.whenReady().then(async () => {
  try {
    await until(() => win && evaluate('document.querySelectorAll("video").length === 3'), 'fixture loaded')
    await until(() => evaluate(`[...document.querySelectorAll('video')].every(v => v.readyState >= 2)`), 'videos ready')
    for (let i = 0; i < clips.length; i++) {
      const prefix = '[data-item-id="clip-' + i + '"]'
      if (await evaluate(`document.querySelector('${prefix} video').paused`)) {
        await evaluate(`document.querySelector('${prefix} button[aria-label="Play"]').click()`)
        await until(() => evaluate(`!document.querySelector('${prefix} video').paused && !!document.querySelector('${prefix} button[aria-label="Pause"]')`), 'play before pause')
      }
      await evaluate(`document.querySelector('${prefix} button[aria-label="Pause"]').click()`)
      await until(() => evaluate(`document.querySelector('${prefix} video').paused`), 'pause clip')
    }
    await until(() => evaluate(`document.querySelectorAll('video').length === 3 && [...document.querySelectorAll('video')].every(v => v.readyState >= 2 && v.paused)`), 'videos paused and ready')
    for (let i = 0; i < clips.length; i++) {
      const clip = clips[i]
      await until(() => evaluate(`document.querySelector('[data-item-id="clip-${i}"] [data-last-frame]').textContent.trim() === '${clip.count}'`), `last frame ${clip.count}`)
      const info = await evaluate(`window.electronAPI.projectAPI.getVideoFrameInfo(${JSON.stringify(path.join(taskDir, clip.name))})`)
      assert.equal(info.frameCount, clip.count); assert.ok(Math.abs(info.fps - clip.fps) < 0.000001)
      assert.equal(await evaluate(`document.querySelector('[data-item-id="clip-${i}"] [data-first-frame]').textContent.trim()`), '1')
      await seek(i, 0); await seek(i, 1); await seek(i, 0.5)
      const middle = 1 + Math.round((clip.count - 1) * 0.5)
      await evaluate(`document.querySelector('[data-item-id="clip-${i}"] button[title="Next frame"]').click()`)
      await until(() => evaluate(`document.querySelector('[data-item-id="clip-${i}"] [data-current-frame]').textContent.trim() === '${middle + 1}'`), 'next frame')
      await evaluate(`document.querySelector('[data-item-id="clip-${i}"] button[title="Previous frame"]').click()`)
      await until(() => evaluate(`document.querySelector('[data-item-id="clip-${i}"] [data-current-frame]').textContent.trim() === '${middle}'`), 'previous frame')
    }
    console.log('PASS: real timelines at 24, 25 and 29.97 FPS show 1/last/current, seek to ends and middle, and step both ways')
    fs.writeFileSync(path.join(taskDir, 'frame-timelines.png'), (await win.webContents.capturePage()).toPNG())
    const webm = await evaluate(`window.electronAPI.projectAPI.getVideoFrameInfo(${JSON.stringify(path.join(taskDir, '25fps.webm'))})`)
    assert.equal(webm.frameCount, 50)
    const variable = await evaluate(`window.electronAPI.projectAPI.getVideoFrameInfo(${JSON.stringify(path.join(taskDir, 'variable.mp4'))})`)
    assert.equal(variable.frameCount, 20); assert.equal(variable.timestamps.length, 20); assert.ok(Math.abs(variable.timestamps[10] - 0.8) < 0.000001)
    console.log('PASS: WebM without nb_frames and variable-rate MP4 are counted using presentation timestamps')
    await openPrm()
    assert.equal(await evaluate(`document.querySelector('[role=dialog] input[type=checkbox]').checked`), true)
    fs.writeFileSync(path.join(taskDir, 'prm-checkbox.png'), (await win.webContents.capturePage()).toPNG())
    await until(() => evaluate(`![...document.querySelectorAll('[role=dialog] button')].find(b => b.textContent.trim() === 'Импортировать').disabled`), 'PRM import enabled')
    await evaluate(`[...document.querySelectorAll('[role=dialog] button')].find(b => b.textContent.trim() === 'Импортировать').click()`)
    await until(() => evaluate('document.querySelectorAll("video").length === 6 && !document.querySelector("[role=dialog]")'), 'latest PRM imported')
    assert.equal(scans[0].payload.lastVersionOnly, true); assert.equal(scans[0].result.length, 3)
    assert.ok(!scans[0].result.some(p => path.basename(p) === 'ARN_1420_prm_rec709.mov'))
    assert.ok(scans[0].result.some(p => p.includes('PROMO')))
    await openPrm()
    await evaluate(`document.querySelector('[role=dialog] input[type=checkbox]').click()`)
    await evaluate(`[...document.querySelectorAll('[role=dialog] button')].find(b => b.textContent.trim() === 'Импортировать').click()`)
    await until(() => evaluate('document.querySelectorAll("video").length === 10 && !document.querySelector("[role=dialog]")'), 'all PRM versions imported')
    assert.equal(scans[1].payload.lastVersionOnly, false); assert.equal(scans[1].result.length, 4)
    assert.equal(fs.readFileSync(projectPath, 'utf8'), originalProject)
    console.log('PASS: checked PRM imports latest 3, unchecked imports all 4, preserves PROMO variant and the original project')
    clearTimeout(timeout); app.exit(0)
  } catch (error) {
    console.error(error)
    if (win) fs.writeFileSync(path.join(taskDir, 'failed.png'), (await win.webContents.capturePage()).toPNG())
    clearTimeout(timeout); app.exit(1)
  }
})