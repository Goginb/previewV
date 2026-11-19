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
fs.writeFileSync(projectPath, JSON.stringify({ version: 1, viewport: { x: 0, y: 0, scale: 1 }, meta: { createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z' }, items: [...clips.map((clip, i) => ({
  type: 'video', id: `clip-${i}`, fileName: clip.name, videoPath: path.join(taskDir, clip.name), sourceFilePath: path.join(taskDir, clip.name), srcUrl: 'media:///' + path.join(taskDir, clip.name).replace(/\\/g, '/'), x: 20 + i * 370, y: 100, width: 320, height: 238, aspectApplied: true,
})), { type: 'note', id: 'frame-test-note', text: 'Тестовая заметка', x: 20, y: 440, width: 340, height: 160, fontSize: 14 }] }))
process.argv.push(projectPath)
const originalProject = fs.readFileSync(projectPath, 'utf8')
const prmRoot = path.join(taskDir, 'local-prm')
fs.mkdirSync(prmRoot, { recursive: true })
for (const name of ['ARN_1420_prm_rec709.mov', 'ARN_1420_prm_v010_rec709.mov', 'ARN_1420_prm_rec709_PROMO.mov', 'ARN_1290_prm_rec709.mov']) fs.copyFileSync(path.join(taskDir, '25fps.mov'), path.join(prmRoot, name))
const scans = []
const handlers = {
  'studio:get-import-layout': async () => ({ scenes: ['Scene'], episodes: [] }),
  'prm:import-briefs': async () => ({ briefs: {} }),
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

async function selectClip(index, keepEditorFocus = false) {
  if (!keepEditorFocus) await evaluate(`document.activeElement?.blur(); true`)
  await evaluate(`(() => {
    const tile=document.querySelector('[data-item-id="clip-${index}"]'); const r=tile.getBoundingClientRect();
    const point={bubbles:true,cancelable:true,button:0,buttons:1,clientX:r.x+40,clientY:r.y+10};
    tile.dispatchEvent(new MouseEvent('mousedown', point));
    document.dispatchEvent(new MouseEvent('mouseup',{...point,buttons:0}));
    return true;
  })()`)
  await until(() => evaluate(`!!document.querySelector('[data-item-id="clip-${index}"]').style.boxShadow`), 'video selected')
}
async function press(code, key, options = {}) {
  return evaluate(`(() => {
    const target=document.activeElement || document.body;
    const event=new KeyboardEvent('keydown',{bubbles:true,cancelable:true,code:${JSON.stringify(code)},key:${JSON.stringify(key)},...${JSON.stringify(options)}});
    target.dispatchEvent(event);
    target.dispatchEvent(new KeyboardEvent('keyup',{bubbles:true,code:${JSON.stringify(code)},key:${JSON.stringify(key)}}));
    return event.defaultPrevented;
  })()`)
}
const frameNumbers = () => evaluate(`[0,1,2].map(i=>Number(document.querySelector('[data-item-id="clip-'+i+'"] [data-current-frame]').textContent))`)
async function expectFrame(index, frame) {
  await until(() => evaluate(`!document.querySelector('[data-item-id="clip-${index}"] video').seeking && Number(document.querySelector('[data-item-id="clip-${index}"] [data-current-frame]').textContent) === ${frame}`), `keyboard frame ${frame} on ${index}`)
}
async function typeNative(code, key, shift = false) {
  const windowsVirtualKeyCode=code === 'Comma' ? 188 : 190;
  await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent',{type:'keyDown',code,key,text:key,unmodifiedText:key,windowsVirtualKeyCode,modifiers:shift ? 8 : 0});
  await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent',{type:'keyUp',code,key,windowsVirtualKeyCode});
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
    // No selection means no global seeking; physical Slash remains the search key.
    await evaluate(`window.__frameKeyEvents=[]; window.addEventListener('keydown',e=>window.__frameKeyEvents.push({code:e.code,key:e.key,target:e.target.tagName,prevented:e.defaultPrevented,trusted:e.isTrusted}),true); true`)
    const initialFrames=await frameNumbers()
    assert.equal(await press('Period','.'),false); assert.equal(await press('Comma',','),false)
    assert.deepEqual(await frameNumbers(),initialFrames)
    assert.equal(await press('Numpad4', '4'), false, 'no selected video')
    await selectClip(0)
    const rates = () => evaluate(`[...document.querySelectorAll('video')].map(v=>v.playbackRate)`)
    for (const [key, rate] of [[0, 0.5], [2, 2], [3, 3], [4, 4], [1, 1]]) {
      assert.equal(await press('Numpad' + key, String(key)), true)
      assert.deepEqual(await rates(), [rate, 1, 1])
    }
    await press('Numpad4', 'ArrowLeft')
    assert.deepEqual(await rates(), [4, 1, 1], 'physical numpad works with Num Lock off')
    assert.equal(await evaluate(`document.querySelector('[data-video-playback-rate]').textContent.trim()`), '4×')
    await evaluate(`(() => {
      const video = document.querySelector('[data-item-id="clip-0"] video')
      video.load()
      return true
    })()`)
    await until(() => evaluate(`document.querySelector('[data-item-id="clip-0"] video').readyState >= 2`), 'rate after media reload')
    assert.deepEqual(await rates(), [4, 1, 1])
    assert.equal(await evaluate(`document.querySelector('[data-item-id="clip-0"] video').paused`), true)
    assert.equal(await press('Digit1', '1'), false)
    assert.equal(await press('Numpad1', '1', { ctrlKey: true }), false)
    await evaluate(`(() => { const input=document.createElement('input'); document.body.append(input); input.focus(); input.id='rate-test-input'; return true })()`)
    assert.equal(await press('Numpad1', '1'), false, 'typing does not change rate')
    await evaluate(`document.querySelector('#rate-test-input').remove()`)
    await press('KeyH', 'H', { shiftKey: true })
    assert.match(await evaluate(`document.querySelector('[data-important-hotkeys-modal]').textContent`), /Num 0–4/)
    assert.equal(await press('Numpad1', '1'), false, 'help does not change rate')
    await press('KeyH', 'H', { shiftKey: true })
    assert.deepEqual(await rates(), [4, 1, 1])
    await press('Numpad1', '1')
    console.log('PASS: five numpad speeds apply only to selected video, survive reload, preserve pause, and respect editors and help dialogs')
    await selectClip(0)
    await seek(0,0.5)
    let current=(await frameNumbers())[0]
    for (const [code,key,shiftKey] of [['Comma',',',false],['Comma','б',false],['Comma','<',true],['Comma','Б',true],['Period','.',false],['Period','ю',false],['Period','>',true],['Period','Ю',true]]) {
      const others=(await frameNumbers()).slice(1)
      const handled=await press(code,key,{shiftKey})
      if(!handled) console.error('Frame key event trace: '+await evaluate(`JSON.stringify(window.__frameKeyEvents)`))
      assert.equal(handled,true,JSON.stringify({code,key,shiftKey}))
      current+=code==='Comma' ? -1 : 1
      await expectFrame(0,current)
      assert.deepEqual((await frameNumbers()).slice(1),others)
    }
    for (const modifier of ['ctrlKey','metaKey','altKey','isComposing']) {
      assert.equal(await press('Period','.',{[modifier]:true}),false)
      assert.equal((await frameNumbers())[0],current)
    }
    // Auto-repeat may arrive before decoding the previous seek completes.
    for(let n=0;n<5;n++) await press('Period','.',{repeat:true})
    current+=5; await expectFrame(0,current)
    for(let i=0;i<clips.length;i++) {
      await selectClip(i); await seek(i,0); await press('Comma',','); await expectFrame(i,1)
      await press('Period','ю'); await expectFrame(i,2)
      await seek(i,1); await press('Period','>',{shiftKey:true}); await expectFrame(i,clips[i].count)
      await press('Comma','б'); await expectFrame(i,clips[i].count-1)
    }
    // Frame stepping pauses playing media and keeps it paused across playback-manager ticks.
    await selectClip(0); await seek(0,0.5)
    await evaluate(`document.querySelector('[data-item-id="clip-0"] button[aria-label="Play"]').click()`)
    await until(() => evaluate(`!document.querySelector('[data-item-id="clip-0"] video').paused`),'selected video playing')
    const playingTarget=await evaluate(`(() => {
      const v=document.querySelector('[data-item-id="clip-0"] video'); const original=v.pause; let pausedAt=v.currentTime;
      v.pause=function(){original.call(this);pausedAt=this.currentTime};
      document.body.dispatchEvent(new KeyboardEvent('keydown',{bubbles:true,cancelable:true,code:'Period',key:'.'}));
      v.pause=original;
      return Math.min(${clips[0].count},Math.floor(pausedAt*${clips[0].fps}+0.000001)+2);
    })()`)
    await expectFrame(0,playingTarget); await delay(750)
    assert.equal(await evaluate(`document.querySelector('[data-item-id="clip-0"] video').paused`),true)
    await expectFrame(0,playingTarget)
    for(let i=0;i<clips.length;i++) await seek(i,0.5)
    await press('KeyA','a',{ctrlKey:true})
    const groupBefore=await frameNumbers(); await press('Period','ю')
    for(let i=0;i<clips.length;i++) await expectFrame(i,groupBefore[i]+1)
    await press('Comma','<',{shiftKey:true})
    for(let i=0;i<clips.length;i++) await expectFrame(i,groupBefore[i])
    console.log('PASS: selected-only comma/period frame keys in both layouts and with Shift; repeat, frame boundaries, auto-pause and group selection at 24/25/29.97 FPS')

    // Real note editing still receives punctuation/letters while a video remains selected.
    await evaluate(`document.querySelector('[data-item-id="frame-test-note"] button[aria-label="Редактировать заметку"]').click()`)
    await until(() => evaluate(`document.activeElement?.tagName === 'TEXTAREA'`),'note editor focused')
    await selectClip(0,true)
    assert.equal(await evaluate(`document.activeElement?.tagName`),'TEXTAREA')
    assert.equal(await press('F3', 'F3'), false, 'F3 does not capture while editing text')
    assert.equal(await evaluate(`document.querySelectorAll('[data-image-tile-root]').length`), 0)
    const editFrames=await frameNumbers()
    await evaluate(`(() => {const t=document.activeElement;t.setSelectionRange(t.value.length,t.value.length);return true})()`)
    for (const [code,key,shift] of [['Comma',',',false],['Period','.',false],['Comma','б',false],['Period','ю',false],['Comma','<',true],['Period','>',true]]) await typeNative(code,key,shift)
    assert.match(await evaluate(`document.activeElement.value`),/,.бю<>$/)
    assert.deepEqual(await frameNumbers(),editFrames)
    await evaluate(`document.activeElement.blur(); true`)
    await press('Slash','.')
    await until(() => evaluate(`!!document.querySelector('input[placeholder="Search by file name..."]')`),'existing search key')
    await until(() => evaluate(`document.activeElement === document.querySelector('input[placeholder="Search by file name..."]')`),'search focused')
    const searchFrames=await frameNumbers(); await typeNative('Period','ю')
    assert.equal(await evaluate(`document.querySelector('input[placeholder="Search by file name..."]').value`),'ю')
    assert.deepEqual(await frameNumbers(),searchFrames); await press('Escape','Escape')
    await until(() => evaluate(`!document.querySelector('input[placeholder="Search by file name..."]')`),'search closed')

    await press('KeyH','H',{shiftKey:true})
    await until(() => evaluate(`!!document.querySelector('[data-important-hotkeys-modal]')`),'Shift+H open')
    const helpFrames=await frameNumbers()
    const importantText=await evaluate(`document.querySelector('[data-important-hotkeys-modal]').textContent`)
    for(const text of [', / Б / <','. / Ю / >','Предыдущий кадр','Следующий кадр']) assert.ok(importantText.includes(text))
    assert.match(importantText, /Видео — снять кадр; изображение — рисовать; ещё раз — запечь рисунок/)
    assert.doesNotMatch(importantText, /\bF4\b/)
    await press('Period','.'); assert.deepEqual(await frameNumbers(),helpFrames)
    await evaluate(`new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))`)
    fs.writeFileSync(path.join(taskDir,'frame-hotkeys-help.png'),(await win.webContents.capturePage()).toPNG())
    await press('Escape','Escape'); await until(() => evaluate(`!document.querySelector('[data-important-hotkeys-modal]')`),'Shift+H closed')
    await press('KeyI','i')
    await until(() => evaluate(`!!document.getElementById('help-guide-title')`),'guide open')
    assert.ok(await evaluate(`document.body.textContent.includes('Покадровый просмотр: выделите видеоплитку')`))
    await evaluate(`[...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='Хоткеи').click()`)
    const guideText=await evaluate(`document.querySelector('[data-previewv-modal=true]').textContent`)
    for(const text of [', / Б / <','. / Ю / >','Предыдущий кадр','Следующий кадр']) assert.ok(guideText.includes(text))
    assert.match(guideText, /Ещё F3 — рисование/)
    assert.doesNotMatch(guideText, /\bF4\b/)
    await press('Comma',','); assert.deepEqual(await frameNumbers(),helpFrames)
    await press('Escape','Escape'); await until(() => evaluate(`!document.getElementById('help-guide-title')`),'guide closed')
    console.log('PASS: native punctuation/Russian input in notes and search is preserved; frame keys appear in guide and Shift+H and do not seek behind modals')

    const selected = () => evaluate(`[...document.querySelectorAll('[data-tile-selected=true]')].map(el => el.dataset.itemId).sort()`)
    const clickTile = (id, modifiers = {}) => evaluate(`(() => {
      const tile = document.querySelector('[data-item-id="' + ${JSON.stringify(id)} + '"]')
      const r = tile.getBoundingClientRect()
      const opts = { bubbles: true, cancelable: true, button: 0, clientX: r.x + 15, clientY: r.y + 8, ...${JSON.stringify(modifiers)} }
      tile.dispatchEvent(new MouseEvent('mousedown', { ...opts, buttons: 1 }))
      tile.dispatchEvent(new MouseEvent('mouseup', opts))
      tile.dispatchEvent(new MouseEvent('click', opts))
    })()`)
    const marquee = (id, modifiers = {}, blank = false) => evaluate(`(() => {
      const canvas = document.getElementById('previewv-canvas-root')
      const r = document.querySelector('[data-item-id="' + ${JSON.stringify(id)} + '"]').getBoundingClientRect()
      const opts = { bubbles: true, cancelable: true, button: 0, ...${JSON.stringify(modifiers)} }
      const x = r.left - 4, y = r.top - 4
      const bx = ${blank} ? x : r.right + 4, by = ${blank} ? y : r.bottom + 4
      canvas.dispatchEvent(new MouseEvent('mousedown', { ...opts, buttons: 1, clientX: x, clientY: y }))
      window.dispatchEvent(new MouseEvent('mousemove', { ...opts, buttons: 1, clientX: bx, clientY: by }))
      window.dispatchEvent(new MouseEvent('mouseup', { ...opts, clientX: bx, clientY: by }))
    })()`)
    await marquee('clip-0', {}, true)
    assert.deepEqual(await selected(), [])
    await clickTile('clip-0', { ctrlKey: true })
    assert.deepEqual(await selected(), [], 'Ctrl never adds a tile')
    await clickTile('clip-0')
    await clickTile('frame-test-note', { shiftKey: true })
    await clickTile('frame-test-note', { shiftKey: true })
    assert.deepEqual(await selected(), ['clip-0', 'frame-test-note'], 'Shift adds without toggling')
    await clickTile('frame-test-note', { ctrlKey: true })
    assert.deepEqual(await selected(), ['clip-0'])
    await marquee('clip-1', { shiftKey: true })
    assert.deepEqual(await selected(), ['clip-0', 'clip-1'])
    await marquee('clip-0', { ctrlKey: true })
    assert.deepEqual(await selected(), ['clip-1'])
    await marquee('clip-1', { shiftKey: true }, true)
    await marquee('clip-1', { ctrlKey: true }, true)
    assert.deepEqual(await selected(), ['clip-1'], 'modified background clicks keep the selection')
    await marquee('clip-2')
    assert.deepEqual(await selected(), ['clip-2'], 'unmodified marquee still replaces the selection')
    console.log('PASS: Shift adds and Ctrl subtracts via clicks or marquee, mixed video/note selection works, and plain marquee still replaces')

    await marquee('clip-0', {}, true)
    assert.equal(await press('KeyL', 'l'), false, 'layout needs selection')
    await press('KeyA', 'a', { ctrlKey: true })
    const layout = 'dialog[data-layout-rows-dialog]'
    assert.equal(await press('KeyL', 'д'), true, 'physical L works in Russian layout')
    await until(() => evaluate(`document.querySelector('${layout}')?.open`), 'rows dialog')
    assert.equal(await evaluate(`document.activeElement.type`), 'number')
    const setRows = value => evaluate(`(() => {
      const input = document.querySelector('${layout} input')
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, ${JSON.stringify(value)})
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })()`)
    const coordinates = () => evaluate(`[...document.querySelectorAll('[data-item-id]')].map(e => {
      const { x, y } = e.getBoundingClientRect()
      return { id: e.dataset.itemId, x, y }
    })`)
    const nativeKey = async (key, windowsVirtualKeyCode) => {
      await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent', { type: 'keyDown', key, code: key, windowsVirtualKeyCode })
      await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent', { type: 'keyUp', key, code: key, windowsVirtualKeyCode })
    }
    const beforeLayout = await coordinates()
    await setRows('5')
    assert.equal(await evaluate(`document.querySelector('${layout} button[type=submit]').disabled`), true)
    await nativeKey('Escape', 27)
    await until(() => evaluate(`!document.querySelector('${layout}')`), 'layout cancelled')
    assert.deepEqual(await coordinates(), beforeLayout)
    await press('KeyL', 'l')
    await until(() => evaluate(`document.querySelector('${layout}')?.open`), 'layout opened again')
    await setRows('3')
    assert.match(await evaluate(`document.getElementById('layout-rows-preview').textContent`), /1–2/)
    await nativeKey('Enter', 13)
    await until(() => evaluate(`!document.querySelector('${layout}')`), 'layout applied by Enter')
    const rowY = (await coordinates()).sort((a,b) => a.y - b.y || a.x - b.x).map(e => e.y)
    assert.equal(new Set(rowY).size, 3)
    assert.equal(rowY[0], rowY[1])
    await press('KeyZ', 'z', { ctrlKey: true })
    assert.deepEqual(await coordinates(), beforeLayout)
    console.log('PASS: L asks for rows, rejects invalid counts, applies with Enter, cancels with Escape, and undoes as one action')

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
    await selectClip(0)
    await until(() => evaluate(`document.querySelector('[data-item-id="clip-0"] video').readyState >= 2`), 'ready to capture')
    assert.equal(await press('F3', 'F3'), true)
    const captured = '[data-image-tile-root][data-tile-selected=true]'
    const drawingTools = ' button[title^="Pencil"]'
    await until(() => evaluate(`document.querySelector('${captured} img')?.naturalWidth === 320`), 'captured frame selected and decoded')
    assert.equal(await evaluate(`document.querySelectorAll('[data-image-tile-root]').length`), 1)
    assert.match(await evaluate(`document.querySelector('${captured}').textContent`), /F3 — draw/)
    assert.equal(await evaluate(`!!document.querySelector('${captured}${drawingTools}')`), false)
    const frameSrc = await evaluate(`document.querySelector('${captured} img').src`)
    assert.match(frameSrc, /^data:image\/png;base64,/)
    assert.equal(await evaluate(`(() => {
      const img = document.querySelector('${captured} img')
      const canvas = document.createElement('canvas')
      canvas.width = img.naturalWidth; canvas.height = img.naturalHeight
      const ctx = canvas.getContext('2d')
      ctx.drawImage(img, 0, 0)
      return ctx.getImageData(5, 5, 1, 1).data[3] === 255
    })()`), true, 'real frame has opaque pixels')

    await press('F3', 'F3', { repeat: true })
    assert.equal(await evaluate(`!!document.querySelector('${captured}${drawingTools}')`), false, 'holding F3 does not open drawing')
    assert.equal(await press('F4', 'F4'), false)
    assert.equal(await evaluate(`!!document.querySelector('${captured}${drawingTools}')`), false)
    await press('F3', 'F3')
    await until(() => evaluate(`!!document.querySelector('${captured}${drawingTools}')`), 'second F3 opens drawing')
    await press('F3', 'F3', { repeat: true })
    assert.equal(await evaluate(`!!document.querySelector('${captured}${drawingTools}')`), true, 'holding F3 must not bake')
    await until(() => evaluate(`(() => {
      const canvas = document.querySelector('${captured} canvas')
      return document.querySelector('${captured} img')?.naturalWidth > 0 &&
        canvas?.width > 0 && canvas.width === canvas.parentElement.clientWidth
    })()`), 'drawing surface ready')
    await evaluate(`(() => {
      const canvas = document.querySelector('${captured} canvas')
      const r = canvas.getBoundingClientRect()
      const start = { bubbles: true, cancelable: true, buttons: 1, button: 0, clientX: r.x + r.width / 3, clientY: r.y + r.height / 3 }
      canvas.dispatchEvent(new MouseEvent('mousedown', start))
      canvas.dispatchEvent(new MouseEvent('mousemove', { ...start, clientX: start.clientX + 40 }))
      canvas.dispatchEvent(new MouseEvent('mouseup', { ...start, buttons: 0 }))
    })()`)
    assert.equal(await evaluate(`(() => {
      const canvas = document.querySelector('${captured} canvas')
      const ctx = canvas.getContext('2d')
      return ctx.getImageData(Math.floor(canvas.width / 3), Math.floor(canvas.height / 3), 1, 1).data[3] > 0
    })()`), true, 'drawing adds an overlay stroke')
    assert.equal(await press('F3', 'F3'), true)
    await until(() => evaluate(`!document.querySelector('${captured}${drawingTools}') && document.querySelector('${captured} img')?.src !== ${JSON.stringify(frameSrc)}`), 'F3 bakes stroke and closes editor')
    const frameId = await evaluate(`document.querySelector('${captured}').dataset.itemId`)
    const hasBakedStroke = () => evaluate(`(() => {
      const img = document.querySelector('[data-item-id="${frameId}"] img')
      if (!img?.complete || !img.naturalWidth) return false
      const canvas = document.createElement('canvas')
      canvas.width = img.naturalWidth; canvas.height = img.naturalHeight
      const ctx = canvas.getContext('2d')
      ctx.drawImage(img, 0, 0)
      const pixel = ctx.getImageData(Math.floor(canvas.width / 3), Math.floor(canvas.height / 3), 1, 1).data
      return pixel[0] > 180 && pixel[1] < 110 && pixel[2] < 110 && pixel[3] === 255
    })()`)
    await until(hasBakedStroke, 'stroke is in base image pixels')
    await press('F3', 'F3')
    await until(() => evaluate(`!!document.querySelector('${captured}${drawingTools}')`), 'F3 reopens saved image')
    assert.equal(await hasBakedStroke(), true, 'stroke survives reopening the drawing editor')
    await evaluate(`document.querySelector('${captured} button[title^="Bake"]').dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }))`)
    await until(() => evaluate(`!document.querySelector('${captured}${drawingTools}')`), 'Bake button still closes the editor')

    await evaluate(`(async () => {
      const canvas = document.createElement('canvas')
      canvas.width = 160; canvas.height = 100
      const ctx = canvas.getContext('2d')
      ctx.fillStyle = '#208e5b'; ctx.fillRect(0, 0, 160, 100)
      const png = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'))
      const files = new DataTransfer()
      files.items.add(new File([png], 'standalone.png', { type: 'image/png' }))
      document.getElementById('previewv-canvas-root').dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, clientX: 200, clientY: 300, dataTransfer: files }))
    })()`)
    await until(() => evaluate(`!!document.querySelector('[data-image-tile-root] [title="standalone.png"]')`), 'standalone image imported')
    const standalone = await evaluate(`document.querySelector('[data-image-tile-root] [title="standalone.png"]').closest('[data-item-id]').dataset.itemId`)
    await clickTile(standalone)
    await press('F3', 'F3')
    await until(() => evaluate(`!!document.querySelector('[data-item-id="${standalone}"]${drawingTools}')`), 'F3 opens drawing on imported image')
    assert.equal(await evaluate(`document.querySelectorAll('[data-image-tile-root]').length`), 2)
    await press('F3', 'F3')
    await until(() => evaluate(`!document.querySelector('[data-item-id="${standalone}"]${drawingTools}')`), 'F3 closes standalone image editor')
    await evaluate(`window.dispatchEvent(new CustomEvent('project-menu-action', { detail: { action: 'save' } }))`)
    await until(() => JSON.parse(fs.readFileSync(projectPath, 'utf8')).items.some(item => item.id === frameId && item.assetPath), 'baked frame saved to project asset')
    await evaluate(`window.dispatchEvent(new CustomEvent('project-menu-action', { detail: { action: 'open-recent', path: ${JSON.stringify(projectPath)} } }))`)
    await until(() => evaluate(`document.querySelector('[data-item-id="${frameId}"] img')?.src.startsWith('media:')`), 'project reopened from disk')
    await until(hasBakedStroke, 'saved project asset still contains the stroke')
    console.log('PASS: F3 captures, opens drawing, bakes strokes and closes editor; pixels survive reopening and project save/reload; Bake and imported images still work; F4 does nothing')
    clearTimeout(timeout); app.exit(0)
  } catch (error) {
    console.error(error)
    if (win) fs.writeFileSync(path.join(taskDir, 'failed.png'), (await win.webContents.capturePage()).toPNG())
    clearTimeout(timeout); app.exit(1)
  }
})