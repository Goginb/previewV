import { app } from 'electron'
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
function clip(relative, color) {
  const file = path.join(scene, relative)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  execFileSync(ffmpeg, ['-hide_banner','-loglevel','error','-f','lavfi','-i',
    'color=c=' + color + ':s=160x90:r=24','-frames:v','30','-pix_fmt','yuv420p',file], { windowsHide: true })
  return file
}
clip('_dailies/SH_10/SH_10_comp_v2.mp4','red')
const a = clip('_dailies/SH_10/SH_10_comp_v10.mp4','blue')
const b = clip('_dailies/SH_2/SH_2_comp_v1.mp4','lime')
clip('_prm/SH_2_prm.mp4','gray')
clip('_prm/SH_12_prm.mp4','white')
const project = path.join(root,'scene.previewv')
const baseline = [a,b].map((file,i) => ({ id: 'shot'+i, type: 'video', x: 20+i*230, y: 120, width: 205, height: 160, aspectApplied: true, fileName: path.basename(file), videoPath: file }))
fs.writeFileSync(project,JSON.stringify({version: 2, items: baseline, viewport: {x:0,y:0,scale:1}, meta:{createdAt:'2026-01-01',updatedAt:'2026-01-01'}}))
process.argv.push(project)
let win
app.on('browser-window-created', (_,w) => {
  win=w; w.hide(); w.show=()=>{}; w.focus=()=>{}
  w.webContents.setBackgroundThrottling(false); w.webContents.debugger.attach('1.3')
})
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
    await until(()=>evaluate("!document.querySelector('[aria-label=Воспроизвести]')?.disabled && document.querySelector('.review-viewport video')?.readyState>=2"),'clip ready')
    await evaluate("document.querySelector('[aria-label=Воспроизвести]').click()")
    await until(()=>evaluate("document.querySelector('[data-shot=sh_10]').getAttribute('aria-pressed')==='true'"),'sequence advances')
    await until(()=>evaluate("document.querySelector('[data-shot=sh_12]').getAttribute('aria-pressed')==='true'"),'sequence reaches PRM')
    await until(()=>evaluate("!!document.querySelector('[aria-label=Воспроизвести]')"),'sequence ends')
    await evaluate("document.querySelector('[data-shot=sh_10]').click()")
    await until(()=>evaluate("document.querySelector('[data-shot=sh_10]').getAttribute('aria-pressed')==='true'"),'select clip to reorder')
    await evaluate("document.querySelector('.review-edit-actions button').click()")
    await until(()=>ids().then(s=>s[0]==='sh_10'),'reorder')
    await evaluate("document.querySelector('[data-shot=sh_2]').click()")
    await evaluate("document.querySelector('.review-edit-actions button:last-child').click()")
    assert.deepEqual(await ids(),['sh_10','sh_12'])
    clip('_dailies/SH_12/SH_12_comp_v4.mp4','yellow')
    clip('_dailies/SH_10/SH_10_comp_v11.mp4','magenta')
    await key('F5',116)
    await until(()=>evaluate("document.querySelector('[data-shot=sh_12]').textContent.includes('Дейлик') && document.querySelector('[data-shot=sh_10]').title.includes('v11')"),'F5 upgrade')
    assert.deepEqual(await ids(),['sh_10','sh_12'])
    assert.equal(await evaluate("document.querySelector('[data-item-id=shot0] video').src.includes('v10')"),true,'F5 isolated from board')
    await close()
    await menu('save')
    await until(()=>JSON.parse(fs.readFileSync(project,'utf8')).sceneEdits?.[0]?.hidden.includes('sh_2'),'save edits')
    await until(() => evaluate('window.__previewvProjectState?.dirty === false'), 'save acknowledged by renderer')
    await menu('close-project')
    await until(()=>evaluate("!document.querySelector('[data-item-id=shot0]')"),'close board')
    await menu('open-recent')
    await until(()=>evaluate("!!document.querySelector('[data-item-id=shot0]') && !document.querySelector('[data-project-loading]')"),'reopen')
    await openScene()
    assert.deepEqual(await ids(),['sh_10','sh_12'])
    await close()
    await point('[data-item-id=shot0]')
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
    console.log('PASS: full scene from one tile, PRM fallback, sequential playback, reorder/remove, F5 scoped refresh, save/reopen, F7 previous/PRM/two explicit tiles, synchronized playback and seek, native wipe gesture')
    clearTimeout(timeout); app.exit(0)
  }catch(error){console.error(error,await videos().catch(()=>[]),await evaluate("document.querySelector('[data-scene-review]')?.innerText").catch(()=>''));clearTimeout(timeout);app.exit(1)}
})
