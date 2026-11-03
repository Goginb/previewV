import { app, ipcMain } from 'electron'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { fileURLToPath, pathToFileURL } from 'node:url'
const repo=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..')
const dir=path.join(repo,'.tmp-video-audio-test'); fs.mkdirSync(dir,{recursive:true})
const require=createRequire(import.meta.url), ffmpeg=require('ffmpeg-static')
const ffprobe=path.join(repo,'node_modules/ffprobe-static/bin',process.platform,process.arch,process.platform==='win32'?'ffprobe.exe':'ffprobe')
const run=args=>execFileSync(ffmpeg,['-y','-hide_banner','-loglevel','error',...args],{windowsHide:true,timeout:20000})
const oldSource=path.join(dir,'old-source.mov'), oldProxy=path.join(dir,'old-silent.mp4'), direct=path.join(dir,'direct.mp4'), newSource=path.join(dir,'new-source.mov'), generic=path.join(dir,'generic.mov')
run(['-f','lavfi','-i','testsrc2=size=320x180:rate=24','-f','lavfi','-i','sine=frequency=440:sample_rate=48000','-t','8','-c:v','prores_ks','-profile:v','0','-c:a','pcm_s16le',oldSource])
fs.copyFileSync(oldSource,newSource)
run(['-i',oldSource,'-map','0:v:0','-c:v','libx264','-pix_fmt','yuv420p','-an',oldProxy])
run(['-i',oldSource,'-c:v','libx264','-pix_fmt','yuv420p','-c:a','aac',direct])
run(['-i',direct,'-c:v','copy','-c:a','pcm_s16le',generic])
const hash=file=>createHash('sha256').update(fs.readFileSync(file)).digest('hex')
const originalHash=hash(oldSource), proxyHash=hash(oldProxy)
const projectPath=path.join(dir,'audio.previewv'), profile=path.join(dir,'profile-'+Date.now())
app.setPath('userData',profile)
const items=[{type:'video',id:'old',fileName:'old-source.mov',videoPath:oldSource,videoProxyPath:oldProxy,proxyForVideoPath:oldSource,x:20,y:100,width:340,height:250,aspectApplied:true},{type:'video',id:'direct',fileName:'direct.mp4',videoPath:direct,x:400,y:100,width:340,height:250,aspectApplied:true},{type:'video',id:'silent',fileName:'silent.mp4',videoPath:oldProxy,x:780,y:100,width:340,height:250,aspectApplied:true},{type:'backdrop',id:'backdrop',label:'Audio backdrop',x:20,y:450,width:700,height:180,color:'#1d4ed8',brightness:40,saturation:100,labelSize:'md',collapsed:false,displayMode:'frame',attachedVideoIds:[]}]
fs.writeFileSync(projectPath,JSON.stringify({version:2,items,viewport:{x:0,y:0,scale:1},meta:{createdAt:'2026-11-03T12:00:00Z',updatedAt:'2026-11-03T12:00:00Z'}}))
const projectText=fs.readFileSync(projectPath,'utf8');process.argv.push(projectPath)
const requests=[],register=ipcMain.handle.bind(ipcMain)
ipcMain.handle=(channel,handler)=>register(channel,channel==='video:prepare-audio'?async(...args)=>{requests.push(args[1]);return handler(...args)}:handler)
let win
app.on('browser-window-created',(_event,created)=>{win=created;win.hide();win.show=()=>{};win.focus=()=>{};win.setSize(1280,850);win.webContents.setBackgroundThrottling(false);win.webContents.debugger.attach('1.3')})
const packaged=process.argv.includes('--packaged')
if(packaged)Object.defineProperty(process,'resourcesPath',{value:path.join(repo,'release/win-unpacked/resources')})
await import(pathToFileURL(path.join(repo,packaged?'release/win-unpacked/resources/app.asar/out/main/index.js':'out/main/index.js')).href)
const evaluate=code=>win.webContents.executeJavaScript(code,true),delay=ms=>new Promise(resolve=>setTimeout(resolve,ms))
async function until(check,label){const deadline=Date.now()+20000;while(Date.now()<deadline){if(await check())return;await delay(45)}throw Error('Timed out: '+label)}
const video=id=>`document.querySelector('[data-item-id="${id}"] video')`
async function hover(id,part='header'){
 const point=await evaluate(`(()=>{const t=document.querySelector('[data-item-id="${id}"]');const r=t.getBoundingClientRect();return {x:r.x+70,y:${part==='controls'?'r.bottom-16':'r.y+12'}}})()`)
 await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent',{type:'mouseMoved',...point,buttons:0})
}
async function key(code,key,options={}){return evaluate(`(()=>{const e=new KeyboardEvent('keydown',{bubbles:true,cancelable:true,code:${JSON.stringify(code)},key:${JSON.stringify(key)},...${JSON.stringify(options)}});document.body.dispatchEvent(e);return e.defaultPrevented})()`)}
async function context(target='canvas'){
 await evaluate(`(()=>{const t=${target==='tile'?`document.querySelector('[data-item-id="old"]')`:`document.getElementById('previewv-canvas-root')`};t.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,clientX:100,clientY:${target==='backdrop'?465:170}}));return true})()`)
 await until(()=>evaluate(`!!document.querySelector('[data-context-hotkeys]')`),'context menu')
}
async function unhover(){await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent',{type:'mouseMoved',x:1200,y:740,buttons:0})}
const timeout=setTimeout(()=>{console.error('Audio check timed out');app.exit(1)},100000)
app.whenReady().then(async()=>{
 try{
  await until(()=>win&&evaluate(`document.querySelectorAll('video').length===3`),'project loaded')
  await until(()=>evaluate(`[...document.querySelectorAll('video')].every(v=>v.readyState>=2)`),'media ready')
  for(const id of ['old','direct','silent']){
   if(await evaluate(`${video(id)}.paused`))await evaluate(`document.querySelector('[data-item-id="${id}"] button[aria-label="Play"]').click()`)
   await evaluate(`document.querySelector('[data-item-id="${id}"] button[aria-label="Pause"]').click()`)
  }
  await context();assert.equal(await evaluate(`document.querySelector('[data-context-audio]').getAttribute('aria-pressed')`),'true')
  await evaluate(`document.querySelector('[data-context-hotkeys]').click()`)
  await until(()=>evaluate(`!!document.querySelector('[data-important-hotkeys-modal]')`),'context hotkeys')
  await key('Escape','Escape');await until(()=>evaluate(`!document.querySelector('[data-important-hotkeys-modal]')`),'hotkeys close')
  await context('tile');await evaluate(`document.querySelector('[data-context-guide]').click()`)
  await until(()=>evaluate(`!!document.querySelector('[data-audio-help]')`),'sound instructions')
  assert.ok(await evaluate(`document.querySelector('[data-audio-help]').textContent.includes('Как вернуть звук')`))
  await key('Escape','Escape');await until(()=>evaluate(`!document.getElementById('help-guide-title')`),'guide close')
  await context('backdrop');assert.equal(await evaluate(`!!document.querySelector('[data-backdrop-ctx-menu] [data-context-hotkeys]')`),true)
  await evaluate(`document.querySelector('[data-context-audio]').click()`)
  assert.equal(await evaluate(`document.querySelector('[data-item-id="old"] [data-video-audio-button]').getAttribute('aria-pressed')`),'false')
  await key('Backquote','ё',{repeat:true});assert.equal(await evaluate(`document.querySelector('[data-video-audio-button]').getAttribute('aria-pressed')`),'false')
  await key('Backquote','ё');assert.equal(await evaluate(`document.querySelector('[data-video-audio-button]').getAttribute('aria-pressed')`),'true')
  assert.ok(await evaluate(`document.querySelector('[data-video-audio-notice]').textContent.includes('Звук включён')`))
  console.log('PASS: right-click on canvas, video and backdrop opens hotkeys/guide; audio state, tilde in Russian and hold guard work')

  await evaluate(`${video('old')}.currentTime=1;document.querySelector('[data-item-id="old"] button[aria-label="Play"]').click();true`)
  await unhover();await hover('old')
  await until(()=>evaluate(`${video('old')}.currentSrc.includes('audio-proxies') && ${video('old')}.readyState>=2 && !${video('old')}.muted && !${video('old')}.paused`),'old proxy repaired while hovering header')
  assert.ok(await evaluate(`${video('old')}.currentTime>0.8`))
  await until(async()=>win.webContents.isCurrentlyAudible(),'real audio output')
  const repaired=await evaluate(`${video('old')}.currentSrc`)
  await hover('old','controls');assert.equal(await evaluate(`${video('old')}.muted`),false)
  await context('tile');await evaluate(`document.querySelector('[data-context-audio]').click()`)
  assert.equal(await evaluate(`[...document.querySelectorAll('video')].every(v=>v.muted)`),true)
  await context('tile');await evaluate(`document.querySelector('[data-context-audio]').click()`)
  await unhover();await hover('old');await until(()=>evaluate(`!${video('old')}.muted`),'context audio restore')
  assert.equal(await evaluate(`${video('old')}.currentSrc`),repaired)
  assert.equal(hash(oldSource),originalHash);assert.equal(hash(oldProxy),proxyHash)
  console.log('PASS: old saved silent proxy gets native AAC playback, cursor on controls keeps sound, and restore uses cached copy without changing source/proxy/project')

  await evaluate(`document.querySelector('[data-item-id="direct"] button[aria-label="Play"]').click()`)
  await hover('direct');await until(()=>evaluate(`!${video('direct')}.muted && ${video('old')}.muted`),'single hovered player audible')
  await hover('silent');await until(()=>evaluate(`document.querySelector('[data-item-id="silent"] [data-video-audio-button]').title.includes('нет звуковой дорожки')`),'no audio source feedback')
  const a=await evaluate(`window.electronAPI.projectAPI.resolveVideoSource(${JSON.stringify(newSource)},{projectPath:${JSON.stringify(projectPath)},generateProxy:true})`)
  const b=await evaluate(`window.electronAPI.projectAPI.resolveVideoSource(${JSON.stringify(generic)},{projectPath:${JSON.stringify(projectPath)},generateProxy:true})`)
  for(const result of [a,b]){
   assert.ok(result.proxyFilePath)
   const streams=JSON.parse(execFileSync(ffprobe,['-v','error','-select_streams','a:0','-show_entries','stream=codec_name','-of','json',result.proxyFilePath],{windowsHide:true}).toString()).streams
   assert.equal(streams[0]?.codec_name,'aac')
  }
  const silentCopy=await evaluate(`window.electronAPI.projectAPI.resolveVideoSource(${JSON.stringify(oldProxy)},{projectPath:${JSON.stringify(projectPath)},generateProxy:true})`)
  assert.ok(silentCopy.proxyFilePath);assert.notEqual(silentCopy.proxyFilePath,oldProxy)
  const silentStreams=JSON.parse(execFileSync(ffprobe,['-v','error','-select_streams','a:0','-show_entries','stream=index','-of','json',silentCopy.proxyFilePath],{windowsHide:true}).toString()).streams
  assert.equal(silentStreams.length,0);assert.equal(hash(oldProxy),proxyHash)
  await context();await evaluate(`new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))`)
  fs.writeFileSync(path.join(dir,'audio-context-menu.png'),(await win.webContents.capturePage()).toPNG())
  assert.equal(fs.readFileSync(projectPath,'utf8'),projectText)
  console.log('PASS: only hovered player is unmuted; absent audio is explained; newly generated ProRes and general proxies retain AAC audio')
  clearTimeout(timeout);app.exit(0)
 }catch(error){console.error(error);if(win)fs.writeFileSync(path.join(dir,'failed.png'),(await win.webContents.capturePage()).toPNG());clearTimeout(timeout);app.exit(1)}
})
