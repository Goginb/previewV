import { app, dialog, ipcMain } from 'electron'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import ffmpeg from 'ffmpeg-static'

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'previewv-scene-review-'))
const scene = path.join(root, '2026', 'Film', 'episodes', 'SH')
app.setPath('userData', path.join(root, 'profile'))
function clip(relative, color, sound = false, rate = 24) {
  const file = path.join(scene, relative)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  execFileSync(ffmpeg, ['-hide_banner','-loglevel','error','-f','lavfi','-i',
    'color=c=' + color + ':s=160x90:r='+rate,...(sound ? ['-f','lavfi','-i','sine=frequency=440:sample_rate=48000','-c:a','aac'] : []),'-t',String(30/rate),'-pix_fmt','yuv420p',file], { windowsHide: true })
  return file
}
clip('_dailies/SH_10/SH_10_comp_v2.mp4','red')
const a = clip('_dailies/SH_10/SH_10_comp_v10.mp4','blue')
const b = clip('_dailies/SH_2/SH_2_comp_v1.mp4','lime')
clip('_prm/SH_2_prm.mp4','gray',true)
clip('_prm/SH_12_prm.mp4','white')
const project = path.join(root,'scene.previewv')
const baseline = [a,b].map((file,i) => ({ id: 'shot'+i, type: 'video', x: 20+i*230, y: 120, width: 205, height: 160, aspectApplied: true, fileName: path.basename(file), videoPath: file }))
const imageDir = path.join(project+'.assets','images')
fs.mkdirSync(imageDir,{recursive:true})
execFileSync(ffmpeg,['-v','error','-i',a,'-frames:v','1',path.join(imageDir,'frame.png')],{windowsHide:true})
const still = {type:'image',storage:'asset',id:'still',x:495,y:160,width:120,height:90,sourceVideoId:'shot0',fileName:'frame.png',assetPath:'images/frame.png'}
fs.writeFileSync(project,JSON.stringify({version: 2, items: [...baseline,still], viewport: {x:0,y:0,scale:1}, meta:{createdAt:'2026-01-01',updatedAt:'2026-01-01'}}))
process.argv.push(project)
let win
app.on('browser-window-created', (_,w) => {
  if (win) return
  win=w; w.hide(); w.show=()=>{}; w.focus=()=>{}
  w.webContents.setBackgroundThrottling(false); w.webContents.debugger.attach('1.3')
})
const nativeExport = process.argv.includes('--native-export')
let importPath
const nativeOpen = dialog.showOpenDialog.bind(dialog)
const extra = clip('extra/reference.mp4','orange')
dialog.showOpenDialog = (...args) => args.at(-1)?.title === 'Добавить в монтаж' ?
  Promise.resolve({canceled:false,filePaths:[importPath || extra]}) : nativeOpen(...args)
let outputFile
if (nativeExport) dialog.showSaveDialog = async () => ({canceled:false, filePath:outputFile})
const packaged = process.argv.includes('--packaged')
if (packaged) Object.defineProperty(process,'resourcesPath',{ value:path.join(repo,'release/win-unpacked/resources') })
await import(pathToFileURL(path.join(repo,packaged?'release/win-unpacked/resources/app.asar/out/main/index.js':'out/main/index.js')).href)
const evaluate = code => win.webContents.executeJavaScript(code,true)
const debug = (command,args) => win.webContents.debugger.sendCommand(command,args)
const sleep = ms => new Promise(resolve=>setTimeout(resolve,ms))
async function until(check,label) {
  const end=Date.now()+16000
  while(Date.now()<end) { if(await check()) return; await sleep(40) }
  throw Error('Timed out: '+label)
}
async function key(code,vk,modifiers=0) {
  for (const type of ['keyDown','keyUp']) await debug('Input.dispatchKeyEvent',{type,code,key:code.replace('Key',''),windowsVirtualKeyCode:vk,modifiers})
}
async function point(selector,button='left',modifiers=0) {
  const {x,y}=await evaluate(`(()=>{const r=document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+Math.min(16,r.height/2)}})()`)
  for (const type of ['mousePressed','mouseReleased']) await debug('Input.dispatchMouseEvent',{type,x,y,button,clickCount:1,modifiers})
}
const ids = () => evaluate("[...document.querySelectorAll('[data-shot]')].map(b=>b.dataset.shot)")
const close = async () => { await key('Escape',27); await until(()=>evaluate("!document.querySelector('dialog[data-scene-review]')"),'close review') }
const videos = () => evaluate("[...document.querySelectorAll('.review-viewport video')].map(v=>({path: v.currentSrc, ready:v.readyState, t:v.currentTime}))")
async function wipePixels() {
  const bounds = await evaluate("(()=>{const r=document.querySelector('.review-viewport').getBoundingClientRect();return {x:Math.ceil(r.x),y:Math.ceil(r.y),width:Math.floor(r.width)-2,height:Math.floor(r.height)-2}})()")
  const capture=await win.webContents.capturePage(bounds)
  const {width,height}=capture.getSize()
  const pixels=capture.toBitmap()
  return [.3,.65].map(f=>{
    const index=4*(Math.floor(height*.55)*width+Math.floor(width*f))
    return [pixels[index+2],pixels[index+1],pixels[index]]
  })
}
const menu = (action) => evaluate('window.dispatchEvent(new CustomEvent("project-menu-action",{detail:'+JSON.stringify({action,path:project})+'}))')
async function openScene() {
  await point('[data-item-id="shot0"]','right')
  await until(()=>evaluate("!!document.querySelector('[data-review-action=scene]')"),'context menu')
  await evaluate("document.querySelector('[data-review-action=scene]').click()")
  await until(()=>ids().then(i=>i.length>0),'scene assembled')
}
async function dragPointer(from, to) {
  await debug('Input.dispatchMouseEvent',{type:'mousePressed',...from,button:'left',buttons:1,clickCount:1})
  await debug('Input.dispatchMouseEvent',{type:'mouseMoved',...to,buttons:1})
  await debug('Input.dispatchMouseEvent',{type:'mouseReleased',...to,button:'left',clickCount:1})
}
const coords = (selector, fraction=.5) => evaluate('(()=>{const r=document.querySelector('+JSON.stringify(selector)+').getBoundingClientRect();return {x:r.left+r.width*'+fraction+',y:r.top+r.height/2}})()')
async function checkComments() {
  const click = selector => evaluate('document.querySelector('+JSON.stringify(selector)+').click()')
  const waitFrame = n => until(()=>evaluate("document.querySelector('[data-ink-frame]').textContent === 'Кадр "+n+"'"),'frame '+n)
  await click('[data-comment-shot=sh_10]')
  await waitFrame(2)
  assert.ok(await evaluate("document.querySelector('.montage-comments').getBoundingClientRect().left>=document.querySelector('.review-viewport').getBoundingClientRect().right-1"),'comments beside viewer')
  const card = '.montage-comment-card:has([data-comment-shot=sh_10])'
  const editor = card+' textarea'
  if (!await evaluate("!!document.querySelector('.montage-comment-card textarea')")) await click(card+' [aria-label="Редактировать текст"]')
  await point(editor)
  await debug('Input.insertText',{text:'Проверить край Б, Ю.'})
  await key('Enter',13)
  assert.ok(!await evaluate("document.querySelector('.montage-comment-card textarea')"))
  const ink = '.montage-player:not(.staging) [data-frame-ink]'
  const count = () => evaluate('document.querySelector('+JSON.stringify(ink)+').querySelectorAll("circle,polyline").length')
  const original = await count()
  const center = await coords(ink)
  const dot = async button => {
    for (const type of ['mousePressed','mouseReleased']) await debug('Input.dispatchMouseEvent',{type,...center,button,buttons:type==='mouseReleased'?0:button==='right'?2:1,clickCount:1})
  }
  await dot('left'); await dot('right')
  assert.equal(await count(),original,'Enter locks saved ink')
  await click(card+' [aria-label="Редактировать рисунок"]')
  assert.ok(!await evaluate("document.querySelector('.montage-comment-card textarea')"))
  await dot('left'); assert.equal(await count(),original+1)
  await key('Enter',13)
  assert.ok(await evaluate("!document.querySelector('.montage-comment-card [aria-label=\"Сохранить пометку\"]')"),'Enter from the viewer finishes edits')
  await click(card+' [aria-label="Редактировать рисунок"]')
  await click('.montage-player:not(.staging) [aria-label="Убрать последний штрих"]')
  await click(card+' [aria-label="Сохранить пометку"]')
  await click(card+' [aria-label="Редактировать текст"]')
  await dot('left'); assert.equal(await count(),original,'editing text leaves the strokes locked')
  await point(editor)
  await evaluate("document.querySelector('.montage-comment-card textarea').setSelectionRange(999,999)")
  await debug('Input.dispatchKeyEvent',{type:'keyDown',code:'Enter',key:'Enter',windowsVirtualKeyCode:13,modifiers:8,text:'\r'})
  await debug('Input.dispatchKeyEvent',{type:'keyUp',code:'Enter',key:'Enter',windowsVirtualKeyCode:13,modifiers:8})
  assert.ok(await evaluate("document.querySelector('.montage-comment-card textarea').value.endsWith('\\n')"),'Shift+Enter inserts a line')
  await key('Backspace',8)
  await key('Enter',13)
  assert.match(await evaluate("document.querySelector('[data-comment-shot=sh_10]').textContent"),/Проверить край Б, Ю\./)
  await click('[data-comment-shot=sh_10]')
  await evaluate("document.querySelector('[data-comment-shot=sh_10]').focus()")
  await key('Period',190,8); await waitFrame(3)
  await key('Comma',188); await waitFrame(2)
  await click('[data-shot=sh_12]')
  await until(()=>evaluate("document.querySelector('.review-current strong')?.textContent==='SH_12' && document.querySelector('.review-viewport video')?.currentSrc.includes('SH_12') && !!document.querySelector('[data-frame-ink]') && !document.querySelector('.review-viewport video').seeking"),'next shot ready')
  const p = await evaluate("(()=>{const s=document.querySelector('[data-frame-ink]'),v=s.viewBox.baseVal,p=new DOMPoint(v.width*.45,v.height*.45).matrixTransform(s.getScreenCTM());return {x:p.x,y:p.y}})()")
  assert.ok(await evaluate('!!document.elementFromPoint('+p.x+','+p.y+')?.closest("[data-frame-ink]")'), 'drawable frame hit '+JSON.stringify(p)+' '+await evaluate('document.elementFromPoint('+p.x+','+p.y+')?.outerHTML?.slice(0,140)'))
  await debug('Input.dispatchMouseEvent',{type:'mousePressed',...p,button:'left',buttons:1,clickCount:1})
  await until(()=>evaluate("!!document.querySelector('[data-frame-ink] circle')"),'brush starts on the requested shot')
  await debug('Input.dispatchMouseEvent',{type:'mouseMoved',x:p.x+12,y:p.y,button:'left',buttons:1})
  await debug('Input.dispatchMouseEvent',{type:'mouseReleased',x:p.x+12,y:p.y,button:'left',clickCount:1})
  await until(()=>evaluate("!!document.querySelector('[data-comment-shot=sh_12]')"),'uncommented drawing listed')
  await click('[aria-label="Предыдущая пометка"]'); await waitFrame(2)
  assert.equal(await evaluate("document.querySelector('[data-shot=sh_10]').getAttribute('aria-pressed')"),'true')
  await click('[aria-label="Следующая пометка"]'); await waitFrame(1)
  assert.equal(await evaluate("document.querySelector('[data-shot=sh_12]').getAttribute('aria-pressed')"),'true')
  await key('Comma',188,8); await waitFrame(30)
  await key('Period',190); await waitFrame(1)
  await click('[data-comment-shot=sh_12]')
  await click('[aria-label="Удалить пометку"]')
  await click('[data-comment-shot=sh_10]')
  await waitFrame(2)
  await evaluate(`window.versionPaints=[];window.monitorVersion=true;
    function checkPaint() {
      const old=document.querySelector('.montage-player:not(.staging)'), vid=old.querySelector('video');
      window.versionPaints.push({ready:vid?.readyState,overlay:!!old.querySelector('.review-overlay-status'),staged:!!document.querySelector('.montage-player.staging')});
      if(window.monitorVersion)requestAnimationFrame(checkPaint)
    } requestAnimationFrame(checkPaint)`)
  await key('ArrowDown',40,1)
  await until(()=>evaluate("document.querySelector('[data-shot=sh_10]').title.includes('v2.')"),'comment to earlier version')
  await waitFrame(2)
  await key('ArrowUp',38,1)
  await until(()=>evaluate("document.querySelector('[data-shot=sh_10]').title.includes('v10.')"),'comment to newer version')
  const paints = await evaluate('window.monitorVersion=false;window.versionPaints')
  assert.ok(paints.some(p=>p.staged),'replacement decoded offscreen')
  assert.ok(paints.every(p=>p.ready>=2 && !p.overlay),'visible version always decoded without loading overlay')
}
async function checkMultipleCuts() {
  const two=path.join(path.dirname(extra),'FOG_0040_comp_v01.mp4')
  fs.copyFileSync(extra,two);importPath=two
  for (let i=-1;i<2;i++) {
    for (const type of ['mousePressed','mouseReleased']) await debug('Input.dispatchMouseEvent',{type,x:580,y:80,button:'right',clickCount:1})
    await until(()=>evaluate("!!document.querySelector('[data-new-montage]')"),'new montage always available')
    await evaluate("document.querySelector('[data-new-montage]').click()")
    await until(()=>evaluate("!!document.querySelector('[data-import-disk]:enabled')"),'empty cut ready')
    await evaluate("document.querySelector('[data-import-disk]').click()")
    await until(()=>ids().then(s=>s.length===1),'import to independent cut')
    if (i===-1) {
      const before=fs.readFileSync(project)
      await evaluate("document.querySelector('[data-discard-montage]').click()")
      await until(()=>evaluate("!document.querySelector('[data-scene-review]')"),'discard brand new montage')
      assert.deepEqual(fs.readFileSync(project),before,'discard leaves disk untouched')
      continue
    }
    const name=i?'FOG (2)':'FOG'
    assert.equal(await evaluate("document.querySelector('.review-scene-summary strong').textContent"),name)
    if (i===1) {
      await key('KeyS',83,2)
      await until(()=>JSON.parse(fs.readFileSync(project,'utf8')).sceneEdits.length===3,'manual checkpoint')
      const before=fs.readFileSync(project)
      await key('Delete',46)
      await until(()=>ids().then(s=>!s.length),'remove shot after manual save')
      await evaluate("document.querySelector('[data-discard-montage]').click()")
      await until(()=>evaluate("!document.querySelector('[data-scene-review]')"),'discard existing montage')
      assert.deepEqual(fs.readFileSync(project),before)
      const keySaved=JSON.parse(before).sceneEdits.find(e=>e.assembly.name===name).scene
      await evaluate('window.dispatchEvent(new CustomEvent("previewv-review",{detail:{mode:"saved",anchor:'+JSON.stringify(keySaved)+'}}))')
      await until(()=>ids().then(s=>s.length===1),'reopen restores manually saved shot')
    }
    if (i===0) {
      await evaluate("document.querySelector('.scene-review .previewv-titlebar [aria-label=\"Закрыть окно\"]').click()")
      await until(()=>evaluate("!document.querySelector('dialog[data-scene-review]').open && [...document.querySelectorAll('button')].some(b=>b.textContent.trim()===\"Don\u0027t save\")"),'application close prompt accessible')
      await evaluate("[...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='Cancel').click()")
      await until(()=>evaluate("document.querySelector('dialog[data-scene-review]').open"),'cancel returns to montage')
      // Simulate a failed atomic replacement without touching anything outside the fixture.
      fs.renameSync(project,project+'.previous'); fs.mkdirSync(project)
      try {
        await evaluate("document.querySelector('[data-scene-review] > header [aria-label=Закрыть]').click()")
        await until(()=>evaluate("document.querySelector('[data-scene-review] [role=alert]')?.textContent.includes('Не удалось сохранить')"),'failed autosave keeps edit open')
        assert.equal((await ids()).length,1)
      } finally {fs.rmdirSync(project);fs.renameSync(project+'.previous',project)}
    }
    await evaluate("document.querySelector('[data-scene-review] > header [aria-label=Закрыть]').click()")
    await until(()=>evaluate("!document.querySelector('[data-scene-review]')"),'close button autosave')
    const saved=JSON.parse(fs.readFileSync(project,'utf8')).sceneEdits
    assert.equal(saved.length,i+2)
    assert.equal(saved.find(e=>e.assembly.name===name).assembly.shots[0].path,two)
    const original=saved.find(e=>e.assembly.name==='SH')
    assert.equal(original.drawings.find(m=>m.shot==='sh_10').comment,nativeExport ? 'Проверить край' : 'Проверить край Б, Ю.')
    assert.match(original.assembly.shots.find(s=>s.id==='sh_10').path,/v10\.mp4$/)
  }
  importPath=undefined
}
async function checkTimeline() {
  assert.ok(await evaluate("document.querySelector('[data-scene-review]').getBoundingClientRect().width>=innerWidth-1"))
  assert.equal(await evaluate("document.querySelector('.review-edit-actions')"),null)

  assert.ok(await evaluate(`['Свернуть окно','Развернуть или восстановить окно','Закрыть окно'].every(label=>{
    const b=document.querySelector('.scene-review .previewv-titlebar [aria-label="'+label+'"]'),r=b.getBoundingClientRect()
    return document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)?.closest('button')===b
  })`),'window controls are visible and clickable above montage')
  const currentZoom = () => evaluate("Number(document.querySelector('.cut-tools input[type=range]').value)")
  const initial = await currentZoom()
  await debug('Input.dispatchMouseEvent',{type:'mouseWheel',...await coords('.cut-scroll'),deltaX:0,deltaY:-100,modifiers:3})
  await until(()=>currentZoom().then(n=>n>initial),'wheel zoom')
  await dragPointer(await coords('.cut-handle'), await coords('[data-column=sh_10] .cut-ruler',.6))
  await until(()=>evaluate("document.querySelector('[data-shot=sh_10]').getAttribute('aria-pressed')==='true' && parseInt(document.querySelector('[data-ink-frame]').textContent.split(' ')[1])>=16"),'scrub across cut')
  await evaluate("document.querySelector('[data-import-board]').click()")
  await until(()=>evaluate("!!document.querySelector('.picking-board[open]')"),'real board exposed')
  await dragPointer(await coords('[data-item-id=shot0]'), await coords('[data-shot=sh_12]'))
  await until(()=>ids().then(list=>list.length===4),'insert dragged canvas tile')
  assert.ok(await evaluate("!document.querySelector('.picking-board')"))
  await key('KeyZ',90,2)
  await until(()=>ids().then(list=>list.length===3),'undo canvas import')
  await evaluate("document.querySelector('[data-import-board]').click()")
  await point('[data-item-id=still]')
  await until(()=>evaluate("document.querySelector('.cut-board-tools button')?.textContent.includes('(1)')"),'pick embedded screenshot')
  await evaluate("document.querySelector('.cut-board-tools button').click()")
  await until(()=>evaluate("document.querySelector('.review-viewport img')?.naturalWidth>0"),'embedded canvas image imported')
  const png = await evaluate("window.electronAPI.projectAPI.montageImagePath(document.querySelector('.review-viewport img').src)")
  assert.ok(fs.readFileSync(png).subarray(1,4).equals(Buffer.from('PNG')),'self-contained image materializes for export')
  await key('KeyZ',90,2)
  await until(()=>ids().then(list=>list.length===3),'undo image import')
  await evaluate("document.querySelector('[data-import-disk]').click()")
  await until(()=>ids().then(list=>list.length===4),'disk file import')
  await key('KeyZ',90,2)
  await until(()=>ids().then(list=>list.length===3),'undo disk import')
  await key('KeyZ',90,10)
  await until(()=>ids().then(list=>list.length===4),'redo disk import')
  await key('KeyZ',90,2)
}
async function moveClip(from,to) {
  await evaluate(`(()=>{const a=document.querySelector('[data-shot="${from}"]'),b=document.querySelector('[data-shot="${to}"]'),r=b.getBoundingClientRect(),dt=new DataTransfer();
    a.dispatchEvent(new DragEvent('dragstart',{bubbles:true,dataTransfer:dt}));
    for(const name of ['dragover','drop']) b.dispatchEvent(new DragEvent(name,{bubbles:true,cancelable:true,dataTransfer:dt,clientX:r.x+r.width*.2,clientY:r.y+4}));
    a.dispatchEvent(new DragEvent('dragend',{bubbles:true,dataTransfer:dt}))})()`)
}
async function drawOnSecondFrame() {
  await until(()=>evaluate("!document.querySelector('[aria-label=\"Следующий кадр\"]')?.disabled && !!document.querySelector('[data-frame-ink]')"),'frame metadata')
  await evaluate("document.querySelector('[aria-label=\"Следующий кадр\"]').click()")
  await until(()=>evaluate("document.querySelector('[data-ink-frame]').textContent==='Кадр 2'"),'frame 2')

  const points=await evaluate("(()=>{const s=document.querySelector('[data-frame-ink]'),v=s.viewBox.baseVal;return [.3,.7].map(x=>{const p=new DOMPoint(x*v.width,.5*v.height).matrixTransform(s.getScreenCTM());return {x:p.x,y:p.y}})})()")
  await debug('Input.dispatchMouseEvent',{type:'mousePressed',...points[0],button:'left',buttons:1,clickCount:1})
  await debug('Input.dispatchMouseEvent',{type:'mouseMoved',...points[1],buttons:1})
  await debug('Input.dispatchMouseEvent',{type:'mouseReleased',...points[1],button:'left',clickCount:1})
  await until(()=>evaluate("!!document.querySelector('[data-mark=sh_10]') && !!document.querySelector('[data-frame-ink] polyline')"),'ink stored in track')
  const center={x:(points[0].x+points[1].x)/2,y:points[0].y}
  for(const type of ['mousePressed','mouseReleased']) await debug('Input.dispatchMouseEvent',{type,...center,button:'right',buttons:type==='mousePressed'?2:0,clickCount:1})
  await until(()=>evaluate("!document.querySelector('[data-mark=sh_10]')"),'right button erases hit stroke')
  await debug('Input.dispatchMouseEvent',{type:'mousePressed',...points[0],button:'left',buttons:1,clickCount:1})
  await debug('Input.dispatchMouseEvent',{type:'mouseMoved',...points[1],buttons:1})
  await debug('Input.dispatchMouseEvent',{type:'mouseReleased',...points[1],button:'left',clickCount:1})
  await debug('Input.dispatchMouseEvent',{type:'mousePressed',...center,button:'middle',buttons:4,clickCount:1})
  await debug('Input.dispatchMouseEvent',{type:'mouseMoved',x:center.x+16,y:center.y,buttons:4})
  await debug('Input.dispatchMouseEvent',{type:'mouseReleased',x:center.x+16,y:center.y,button:'middle',clickCount:1})
  await until(()=>evaluate("document.querySelector('[data-ink-frame]').textContent==='Кадр 6'"),'middle drag scrubs without drawing')
  await evaluate("document.querySelector('[data-mark=sh_10]').click()")
  await until(()=>evaluate("document.querySelector('[data-ink-frame]').textContent==='Кадр 2'"),'marker restores frame')
  await evaluate("document.querySelector('[aria-label=\"Следующий кадр\"]').click()")
  await until(()=>evaluate("document.querySelector('[data-ink-frame]').textContent==='Кадр 3' && !document.querySelector('[data-frame-ink] polyline')"),'unmarked adjacent frame')
}
async function exportTo(kind, filename) {
  outputFile=path.join(root,filename)
  await evaluate('document.querySelector('+JSON.stringify('[data-export='+kind+']')+').click()')
  await until(()=>evaluate("!document.querySelector('[data-export=pdf]').disabled"),'export finished')
  const message=await evaluate("document.querySelector('.review-export-tools output').textContent")
  assert.ok(fs.existsSync(outputFile),message)
  return outputFile
}
async function checkExports() {
  const pdf=await exportTo('pdf','раскадровка.pdf')
  const info=execFileSync('pdfinfo',[pdf],{windowsHide:true,encoding:'utf8'})
  assert.match(info,/Pages:\s+1/)
  const raster=path.join(root,'page')
  execFileSync('pdftoppm',['-f','1','-l','1','-singlefile','-scale-to','1120','-png',pdf,raster],{windowsHide:true})
  const redPixels=file=>{
    const rgb=execFileSync(ffmpeg,['-v','error','-i',file,'-f','rawvideo','-pix_fmt','rgb24','-frames:v','1','pipe:1'],{maxBuffer:6000000,windowsHide:true})
    let n=0;for(let j=0;j<rgb.length;j+=3) if(rgb[j]>200 && rgb[j+1]<115 && rgb[j+2]<125) n++
    return n
  }
  assert.ok(redPixels(raster+'.png')>90,'red ink visible in printed PDF image')
  const movie=await exportTo('movie','PreviewV-test-'+path.basename(root)+'.mp4')
  const pixels=execFileSync(ffmpeg,['-v','error','-i',movie,'-vf','crop=2:2:640:360','-pix_fmt','rgb24','-f','rawvideo','-frames:v','3','pipe:1'],{windowsHide:true})
  assert.equal(pixels.length,36)
  const rgb=n=>[...pixels.subarray(n*12,n*12+3)]
  assert.ok(rgb(0)[2]>180 && rgb(2)[2]>180 && rgb(1)[2]<125 && rgb(1)[0]>190,'movie ink only on frame 2: '+[rgb(0),rgb(1),rgb(2)].join('/'))
  const probe=path.join(repo,'node_modules/ffprobe-static/bin/win32/x64/ffprobe.exe')
  const media=JSON.parse(execFileSync(probe,['-v','error','-show_streams','-of','json',movie],{windowsHide:true}))
  assert.equal(Number(media.streams.find(s=>s.codec_type==='video').nb_frames),60)
  assert.ok(media.streams.some(s=>s.codec_type==='audio'))
  const audio=execFileSync(ffmpeg,['-v','error','-i',movie,'-map','0:a:0','-ac','1','-ar','8000','-f','s16le','pipe:1'],{windowsHide:true})
  const peak = start => {let v=0;for(let j=start;j<start+1600;j+=2) v=Math.max(v,Math.abs(audio.readInt16LE(j)));return v}
  assert.ok(peak(4800)>500 && peak(26000)<100,'original audio and silence follow shot order')
  await evaluate("document.querySelector('.review-drawing-track input').click()")
  const clean=await exportTo('pdf','чистая.pdf')
  execFileSync('pdftoppm',['-singlefile','-scale-to','1120','-png',clean,raster],{windowsHide:true})
  assert.equal(redPixels(raster+'.png'),0,'hidden track excluded from export')
  // A damaged source and a user cancellation must preserve an existing export.
  const guard = path.join(root,'existing.pdf'), previous = Buffer.from('previous export')
  fs.writeFileSync(guard,previous)
  outputFile=guard
  const request = {scene:'Тест',shots:[{id:'one',name:'Шот',kind:'daily',path:a}],drawings:[]}
  const cancelled = await evaluate('(async()=>{const api=window.electronAPI.projectAPI, id=crypto.randomUUID();window.addEventListener("review-export-progress",()=>api.cancelSceneExport(id),{once:true});return await api.exportScene("pdf",'+JSON.stringify(request)+',id)})()')
  assert.equal(cancelled,null)
  assert.deepEqual(fs.readFileSync(guard),previous)
  request.shots[0].path=path.join(root,'missing.mp4')
  await assert.rejects(evaluate('window.electronAPI.projectAPI.exportScene("pdf",'+JSON.stringify(request)+',crypto.randomUUID())'))
  assert.deepEqual(fs.readFileSync(guard),previous)
  assert.ok(!fs.readdirSync(root).some(f=>f.startsWith('.previewv-')),'partial export cleaned up')
  await evaluate("document.querySelector('.review-drawing-track input').click()")
  const markPos=await evaluate("(()=>{const b=document.querySelector('[data-mark=sh_10]');b.scrollIntoView({block:'center',behavior:'instant'});const r=b.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2,dx:b.parentElement.clientWidth/3}})()")
  const {x,y,dx}=markPos
  await debug('Input.dispatchMouseEvent',{type:'mousePressed',x,y,button:'left',buttons:1,clickCount:1})
  await debug('Input.dispatchMouseEvent',{type:'mouseMoved',x:x+dx,y,buttons:1})
  await debug('Input.dispatchMouseEvent',{type:'mouseReleased',x:x+dx,y,button:'left',clickCount:1})
  await until(()=>evaluate("!!document.querySelector('.cut-mark.range')"),'stretch native marker')
  await evaluate("document.querySelector('.montage-comment-card:has([data-comment-shot=sh_10]) [aria-label=\"Редактировать текст\"]').click()")
  await evaluate("document.querySelector('.montage-comment-card textarea').select()")
  await debug('Input.insertText',{text:'Проверить край'})
  await key('Enter',13)
  const lista=await exportTo('mirada','PreviewV-native-'+path.basename(root)+'.lista')
  const sql=q=>execFileSync('sqlite3',['-readonly',lista,q],{windowsHide:true,encoding:'utf8'}).trim()
  assert.equal(sql('select count(*) from file_order'),'2')
  assert.equal(sql('select comment from comments'),'Проверить край')
  assert.equal(sql('select count(*) from bitmaps where type=2 and frame=1 and duration>1'),'1')
  assert.equal(sql('select count(*) from comments c join bitmaps b on b.comment_id=c.comment_id and b.file_id=c.file_id where c.duration=b.duration'),'1')
  console.log('PASS: editable native Mirada playlist, stroke, frame span and text: '+lista)
  console.log('PASS: storyboard PDF and clean PDF rasterized, annotated MP4 frame accuracy, cut order, audio and silence: '+movie)
}
async function checkDeliveryDialog() {
  await evaluate("document.querySelector('[data-shot=sh_12]').click()")
  await until(()=>evaluate("!!document.querySelector('[data-frame-ink]') && document.querySelector('.review-viewport video')?.currentSrc.includes('SH_12')"),'second shot for batch')
  const pt=await evaluate("(()=>{const svg=document.querySelector('[data-frame-ink]');svg.scrollIntoView({block:'center',behavior:'instant'});const r=svg.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()")
  for(const type of ['mousePressed','mouseReleased']) await debug('Input.dispatchMouseEvent',{type,...pt,button:'left',buttons:type==='mousePressed'?1:0,clickCount:1})
  await until(()=>evaluate("!!document.querySelector('[data-mark=sh_12]')"),'two annotated shots')
  let choices
  ipcMain.removeHandler('review:prepare-delivery');ipcMain.removeHandler('review:send-delivery')
  ipcMain.handle('review:prepare-delivery',(_event,dir,scene,targets)=>{
    assert.equal(dir.toLowerCase(),path.dirname(path.dirname(path.dirname(a))).toLowerCase())
    const marks=scene.drawings.filter(m=>m.shot==='sh_10')
    assert.equal(marks[0].sourcePath,a,'original v10 retained after F5')
    return {token:'test',targets:scene.shots.map((s,i)=>{
      const child=i+51, task=targets[s.id] || (i===0?child:undefined)
      return {id:s.id,name:s.name,task,needsTarget:!task,destinations:[{id:child,name:'compositing'}],
        counts:task?{key:1}:{},options:task?[{id:12+i,name:'На доработку'}]:[]}
    })}
  })
  ipcMain.handle('review:send-delivery',(_e,_token,c)=>{choices=c;return c.map(o=>({name:o.id,id:o.id,sent:1,status:o.status}))})
  await evaluate("document.querySelector('[data-shot=sh_10]').dispatchEvent(new MouseEvent('contextmenu',{bubbles:true}))")
  await evaluate("document.querySelector('.cut-context [role=menuitem]').click()")
  await until(()=>evaluate("!!document.querySelector('.repeat-question input')"),'duplicate confirmation')
  assert.equal(await evaluate("document.querySelector('.repeat-question input').checked"),false)
  assert.equal(await evaluate("document.querySelector('[data-confirm-send]').disabled"),true)
  await evaluate("document.querySelector('.send-review button:last-child').click()")
  await evaluate("document.querySelector('[data-send-all]').click()")
  await until(()=>evaluate("!!document.querySelector('[aria-label=\"Задача для всех\"]')"),'missing subtask requires selection')
  assert.equal(await evaluate("document.querySelector('[data-confirm-send]').disabled"),true)
  await evaluate("(()=>{const s=document.querySelector('[aria-label=\"Задача для всех\"]');s.value='compositing';s.dispatchEvent(new Event('change',{bubbles:true}))})()")
  await until(()=>evaluate("!!document.querySelector('[data-all-rework]')"),'all tasks have a work destination')
  await evaluate("document.querySelector('[data-all-rework]').click();document.querySelector('.repeat-question input').click()")
  await evaluate("document.querySelector('[data-confirm-send]').click()")
  await until(()=>!!choices,'user initiated batch')
  assert.ok(choices.every((c,i)=>c.repeat && c.status===12+i))
  await evaluate("document.querySelector('.send-review button:last-child').click()")
}
async function compare(expected) {
  await key('F7',118)
  await until(()=>videos().then(v=>v.length===2&&v.every(i=>i.ready>=2)&&v[1].path.includes(expected)), 'F7: '+expected)
}
const timeout=setTimeout(()=>app.exit(1),120000)
app.whenReady().then(async()=>{
  try {
    await until(()=>win && evaluate("!!document.querySelector('[data-item-id=shot0] video') && !document.querySelector('[data-project-loading]')"),'fixture')
    await openScene()
    assert.deepEqual(await ids(),['sh_2','sh_10','sh_12'])
    assert.match(await evaluate("document.querySelector('[data-shot=sh_12]').textContent"),/ПРМ/)
    await until(()=>evaluate("!document.querySelector('[aria-label=Воспроизвести]')?.disabled && document.querySelector('.montage-player audio')?.readyState>=3 && document.querySelector('[data-preroll] video')?.readyState>=3"),'PRM audio and next video primed')
    assert.equal(await evaluate("document.querySelectorAll('.prm-audio-clip.has-audio').length"),1)
    await evaluate(`(()=>{
      window.nextDecoder=document.querySelector('[data-preroll] video')
      window.cutPaints=[]
      function sample(){
        const player=document.querySelector('.montage-player:not(.staging)'), video=player?.querySelector('video')
        const shot=document.querySelector('.review-current strong')?.textContent
        window.cutPaints.push({shot,ready:video?.readyState,overlay:!!player?.querySelector('.review-overlay-status'),time:video?.currentTime,at:performance.now()})
        if(shot!=='SH_12')requestAnimationFrame(sample)
      }
      requestAnimationFrame(sample)
    })()`)
    await evaluate("document.querySelector('[aria-label=Воспроизвести]').click()")
    await until(()=>evaluate("(()=>{const p=document.querySelector('.montage-player:not(.staging)'),a=p.querySelector('audio'),v=p.querySelector('video');return a && !a.paused && a.currentTime>.08 && v.muted && Math.abs(a.currentTime-v.currentTime)<.09})()"),'PRM plays in sync')
    await until(()=>evaluate("document.querySelector('[data-shot=sh_10]').getAttribute('aria-pressed')==='true'"),'sequence advances')
    assert.ok(await evaluate("document.querySelector('.montage-player:not(.staging) video')===window.nextDecoder"),'promoted the already decoded frame')
    await until(()=>evaluate("document.querySelector('[data-shot=sh_12]').getAttribute('aria-pressed')==='true'"),'sequence reaches PRM')
    await until(()=>evaluate("!!document.querySelector('.montage-player:not(.staging) [aria-label=Воспроизвести]')"),'sequence ends')
    const paints = await evaluate("window.cutPaints")
    assert.ok(paints.length>5 && paints.every(p=>p.ready>=2 && !p.overlay),'every displayed shot had a decoded picture')
    const cut = paints.findIndex(p=>p.shot==='SH_10')
    assert.ok(cut>0 && paints[cut].at-paints[cut-1].at<100 && paints[cut-1].time>1.18,'cut directly from the end of the outgoing shot')
    if (process.argv.includes('--native-export')) {
      const movie = await exportTo('movie','PRM-audio.mp4')
      const pcm = execFileSync(ffmpeg,['-v','error','-i',movie,'-map','0:a:0','-ac','1','-ar','8000','-f','s16le','pipe:1'],{windowsHide:true})
      const peak = seconds => {
        let value=0
        for(let i=seconds*16000;i<seconds*16000+1600;i+=2) value=Math.max(value,Math.abs(pcm.readInt16LE(i)))
        return value
      }
      assert.ok(peak(.5)>500 && peak(1.5)<100 && peak(3)<100,'PRM audio only under its matching shot in MP4')
    }
    await evaluate("document.querySelector('[data-shot=sh_10]').click()")
    await until(()=>evaluate("document.querySelector('[data-shot=sh_10]').getAttribute('aria-pressed')==='true'"),'select clip to reorder')
    await key('ArrowDown',40,1)
    await until(()=>evaluate("document.querySelector('[data-shot=sh_10]').title.includes('v2.')"),'Alt down montage')
    await key('ArrowUp',38,1)
    await until(()=>evaluate("document.querySelector('[data-shot=sh_10]').title.includes('v10.')"),'Alt up montage')
    await checkTimeline()
    await evaluate("document.querySelector('[data-shot=sh_10]').click()")
    await until(()=>evaluate("document.querySelector('.review-current strong').textContent==='SH_10' && document.querySelector('[data-ink-frame]').textContent==='Кадр 1' && !document.querySelector('.review-viewport video').seeking"),'back to first frame')
    await drawOnSecondFrame()
    await checkComments()
    await moveClip('sh_10','sh_2')
    await until(()=>ids().then(s=>s[0]==='sh_10'),'reorder')
    await evaluate("document.querySelector('[data-shot=sh_2]').click()")
    await key('Delete',46)
    assert.deepEqual(await ids(),['sh_10','sh_12'])
    clip('_dailies/SH_12/SH_12_comp_v4.mp4','yellow')
    clip('_dailies/SH_10/SH_10_comp_v11.mp4','magenta',true,25)
    await key('F5',116)
    await until(()=>evaluate("document.querySelector('[data-shot=sh_12]').textContent.includes('Дейлик') && document.querySelector('[data-shot=sh_10]').title.includes('v11')"),'F5 upgrade')
    assert.deepEqual(await ids(),['sh_10','sh_12'])
    assert.equal(await evaluate("document.querySelector('[data-item-id=shot0] video').src.includes('v10')"),true,'F5 isolated from board')
    await evaluate("document.querySelector('[data-import-disk]').click()")
    await until(()=>ids().then(list=>list.length===3),'add file before saving')
    const fileId=(await ids())[2]
    await evaluate("(()=>{const dt=new DataTransfer(),ink=document.querySelector('.ink-label'),video=document.querySelector('.video-label');ink.dispatchEvent(new DragEvent('dragstart',{bubbles:true,dataTransfer:dt}));video.dispatchEvent(new DragEvent('drop',{bubbles:true,dataTransfer:dt}))})()")
    await until(()=>evaluate("!!document.querySelector('.video-first')"),'move video track above annotations')
    await close()
    assert.ok(JSON.parse(fs.readFileSync(project,'utf8')).sceneEdits[0].hidden.includes('sh_2'),'Esc saves to disk without Ctrl+S')
    await menu('close-project')
    await until(()=>evaluate("!document.querySelector('[data-item-id=shot0]')"),'close board')
    await menu('open-recent')
    await until(()=>evaluate("!!document.querySelector('[data-item-id=shot0]') && !document.querySelector('[data-project-loading]')"),'reopen')
    await debug('Input.dispatchMouseEvent',{type:'mousePressed',x:580,y:80,button:'right',clickCount:1})
    await debug('Input.dispatchMouseEvent',{type:'mouseReleased',x:580,y:80,button:'right',clickCount:1})
    await until(()=>evaluate("!!document.querySelector('[data-open-montage]')"),'saved montage on empty canvas menu')
    await evaluate("document.querySelector('[data-open-montage]').click()")
    await until(()=>ids().then(list=>list.length===3),'saved edit opens independently')
    assert.deepEqual(await ids(),['sh_10','sh_12',fileId])
    assert.ok(await evaluate("!!document.querySelector('.video-first') && Number(document.querySelector('.cut-tools input[type=range]').value)>65"))
    await until(()=>evaluate("document.querySelector('[data-shot][aria-pressed=true]').title.endsWith('reference.mp4')"),'saved playhead and manual file restored')
    await key('Delete',46)
    assert.deepEqual(await ids(),['sh_10','sh_12'])
    await evaluate("document.querySelector('[data-shot=sh_12]').click()")
    await evaluate("document.querySelector('[data-mark=sh_10]').click()")
    await until(()=>evaluate("document.querySelector('[data-ink-frame]').textContent==='Кадр 2' && !!document.querySelector('[data-frame-ink] polyline')"),'reopened mark restores correct shot and frame after F5')
    if (nativeExport) await checkExports()
    await checkDeliveryDialog()
    await evaluate("document.querySelector('[data-comment-shot=sh_10]').click()")
    await key('ArrowDown',40,1)
    await until(()=>evaluate("document.querySelector('[data-shot=sh_10]').title.includes('v10.')"),'pin version for autosave')
    await close()
    await checkMultipleCuts()
    await point('[data-item-id=shot0]')
    await key('ArrowDown',40,1)
    await until(()=>evaluate("document.querySelector('[data-item-id=shot0] video').src.includes('v2.mp4')"),'Alt down board')
    await key('ArrowUp',38,1)
    await until(()=>evaluate("document.querySelector('[data-item-id=shot0] video').src.includes('v10.mp4')"),'Alt up board selects adjacent instead of latest')
    await compare('comp_v2.mp4')
    await until(()=>wipePixels().then(([left,right])=>left[2]>180 && right[0]>180),'real blue/red wipe output')
    await evaluate("document.querySelector('[aria-label=Воспроизвести]').click()")
    await until(()=>videos().then(v=>v[0].t>0.2 && v[1].t>0.2 && Math.abs(v[0].t-v[1].t)<0.07),'synchronized playback')
    await evaluate("document.querySelector('[aria-label=Пауза]').click()")
    const pos=await evaluate("(()=>{const r=document.querySelector('.review-wipe-input').getBoundingClientRect();return {x:r.left+r.width*.8,y:r.top+r.height*.5}})()")
    for(const type of ['mousePressed','mouseReleased']) await debug('Input.dispatchMouseEvent',{type,...pos,button:'left',clickCount:1})
    assert.ok(await evaluate("Number(document.querySelector('.review-wipe-input').value)>75"))
    await until(()=>wipePixels().then(([,right])=>right[2]>180 && right[0]<60),'drag reveals different picture')
    const timeline=await evaluate("(()=>{const r=document.querySelector('[aria-label=\"Позиция просмотра\"]').getBoundingClientRect();return {x:r.left+r.width*.6,y:r.top+r.height/2}})()")
    for(const type of ['mousePressed','mouseReleased']) await debug('Input.dispatchMouseEvent',{type,...timeline,button:'left',clickCount:1})
    await until(()=>videos().then(v=>v[0].t>.65&&Math.abs(v[0].t-v[1].t)<.01),'shared seek')
    await close()
    await point('[data-item-id=shot1]')
    await compare('SH_2_prm.mp4')
    await close()
    await point('[data-item-id=shot0]')
    await point('[data-item-id=shot1]','left',8)
    await compare('SH_2_comp_v1.mp4')
    assert.equal(await evaluate("document.querySelector('.review-file-pair select')"),null)
    await close()
    console.log('PASS: Enter locks annotations, independent text and drawing controls, working window close prompt, discard new montage and changes after Ctrl+S, right comment list, text and marker navigation across cuts, frame hotkeys, no blank frame during Alt version swaps, autosave/retry, three named montages, fullscreen montage, wheel zoom, cross-shot playhead drag, canvas drag import, disk import, undo/redo, lane drag, Delete, Ctrl+S, independent reopen with shot, zoom and imported file, full scene from one tile, PRM fallback, sequential playback, reorder/remove, F5 scoped refresh, save/reopen, F7 previous/PRM/two explicit tiles, synchronized playback and seek, native wipe gesture')
    clearTimeout(timeout); app.exit(0)
  }catch(error){console.error(error,await videos().catch(()=>[]),await evaluate("document.querySelector('[data-scene-review]')?.innerText").catch(()=>''));clearTimeout(timeout);app.exit(1)}
})
