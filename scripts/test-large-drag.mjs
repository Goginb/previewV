import {app,ipcMain} from 'electron'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import {createRequire} from 'node:module'
import {execFileSync} from 'node:child_process'
import {fileURLToPath,pathToFileURL} from 'node:url'
const repo=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..')
const dir=path.join(repo,'.tmp-large-project-test');fs.mkdirSync(dir,{recursive:true})
const require=createRequire(import.meta.url),ffmpeg=require('ffmpeg-static')
const video=path.join(dir,'drag-source.mp4')
execFileSync(ffmpeg,['-v','error','-y','-f','lavfi','-i','testsrc2=size=320x180:rate=24','-frames:v','24','-c:v','libx264','-pix_fmt','yuv420p',video],{windowsHide:true})
const count=756
const projectPath=path.join(dir,'drag.previewv')
const originals=Array.from({length:count},(_,i)=>({type:'video',id:'drag-'+i,fileName:'clip-'+String(i).padStart(4,'0')+'.mp4',videoPath:video,sourceFilePath:video,x:20+i%20*360,y:70+Math.floor(i/20)*280,width:320,height:238,aspectApplied:true,...(i===1?{locked:true}:{})}))
fs.writeFileSync(projectPath,JSON.stringify({version:2,items:originals,viewport:{x:0,y:0,scale:1},meta:{createdAt:'2026-11-19T12:00:00Z',updatedAt:'2026-11-19T12:00:00Z'}}))
const mixedPath=path.join(dir,'drag-mixed.previewv')
const imagePath=path.join(dir,'drag-image.png')
fs.writeFileSync(imagePath,Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l9sAAAAASUVORK5CYII=','base64'))
const mixed=[
 {type:'note',id:'mixed-note',text:'Drag test',x:12040,y:1200,width:240,height:140,fontSize:14},
 {type:'image',id:'mixed-image',storage:'linked',sourceVideoId:'',imageSourcePath:imagePath,x:12400,y:1200,width:240,height:140,naturalWidth:1,naturalHeight:1},
 {type:'backdrop',id:'mixed-backdrop',label:'Drag group',x:12000,y:1000,width:1000,height:750,color:'#1d4ed8',brightness:40,saturation:100,labelSize:'sm',collapsed:false,displayMode:'frame',attachedVideoIds:['mixed-note','mixed-image']},
]
fs.writeFileSync(mixedPath,JSON.stringify({version:2,items:[...originals,...mixed],viewport:{x:-11980,y:-900,scale:1},meta:{createdAt:'2026-11-19T12:00:00Z',updatedAt:'2026-11-19T12:00:00Z'}}))
const register=ipcMain.handle.bind(ipcMain)
ipcMain.handle=(channel,handler)=>register(channel,channel==='show-unsaved-dialog'?async()=> 'discard':handler)
process.argv.push(projectPath)
app.setPath('userData',path.join(dir,'drag-profile-'+Date.now()))
let win
app.on('browser-window-created',(_e,w)=>{win=w;win.hide();win.show=()=>{};win.focus=()=>{};win.setSize(1280,850);win.webContents.setBackgroundThrottling(false);win.webContents.debugger.attach('1.3');win.webContents.once('did-finish-load',()=>{void win.webContents.executeJavaScript('window.alert=message=>console.error(message);true')})})
const packaged=process.argv.includes('--packaged')
if(packaged)Object.defineProperty(process,'resourcesPath',{value:path.join(repo,'release/win-unpacked/resources')})
await import(pathToFileURL(path.join(repo,packaged?'release/win-unpacked/resources/app.asar/out/main/index.js':'out/main/index.js')).href)
const evaluate=code=>win.webContents.executeJavaScript(code,true),delay=ms=>new Promise(r=>setTimeout(r,ms))
const send=(method,params)=>win.webContents.debugger.sendCommand(method,params)
async function until(check,label){const deadline=Date.now()+20000;while(Date.now()<deadline){if(await check())return;await delay(40)}throw Error('Timed out: '+label)}
const settle=()=>evaluate('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))')
const box=id=>evaluate(`document.querySelector('[data-item-id="${id}"]').getBoundingClientRect().toJSON()`)
const edit=command=>evaluate(`document.activeElement?.blur();window.dispatchEvent(new CustomEvent('app-edit-command',{detail:{command:${JSON.stringify(command)}}}))`)
async function gesture(label,button,from,delta){
 await send('Performance.enable')
 const before=Object.fromEntries((await send('Performance.getMetrics')).metrics.map(m=>[m.name,m.value]))
 await evaluate(`window.__dragFrames=[];window.__dragLast=0;window.__dragSampling=true;requestAnimationFrame(function sample(t){if(!window.__dragSampling)return;if(window.__dragLast)window.__dragFrames.push(t-window.__dragLast);window.__dragLast=t;requestAnimationFrame(sample)})`)
 if(process.argv.includes('--profile')){await send('Profiler.enable');await send('Profiler.start')}
 const started=Date.now(),buttons=button==='middle'?4:1
 await send('Input.dispatchMouseEvent',{type:'mouseMoved',...from,buttons:0})
 await send('Input.dispatchMouseEvent',{type:'mousePressed',button,buttons,clickCount:1,...from})
 await settle()
 for(let i=1;i<=100;i++)await send('Input.dispatchMouseEvent',{type:'mouseMoved',button,buttons,x:from.x+delta.x*i/100,y:from.y+delta.y*i/100})
 await settle()
 const during=await box('drag-755')
 const mixedDuring=await evaluate(`(() => {const out={};for(const id of ['mixed-note','mixed-image','mixed-backdrop']){const el=document.querySelector('[data-item-id="'+id+'"]');if(el)out[id]=el.getBoundingClientRect().toJSON()}const body=document.querySelector('[data-live-drag-item-id="mixed-backdrop"]');if(body)out.body=body.getBoundingClientRect().toJSON();return out})()`)
 await send('Input.dispatchMouseEvent',{type:'mouseReleased',button,buttons:0,clickCount:1,x:from.x+delta.x,y:from.y+delta.y})
 await settle()
 const frames=await evaluate('window.__dragSampling=false;window.__dragFrames')
 if(process.argv.includes('--profile')){
  const {profile}=await send('Profiler.stop');fs.writeFileSync(path.join(dir,label+'.cpuprofile'),JSON.stringify(profile))
  const hits=new Map();for(const node of profile.nodes){const key=node.callFrame.functionName+' '+node.callFrame.url;hits.set(key,(hits.get(key)||0)+(node.hitCount||0))}console.log('PROFILE '+label,JSON.stringify([...hits].sort((a,b)=>b[1]-a[1]).slice(0,8)))
 }
 const after=Object.fromEntries((await send('Performance.getMetrics')).metrics.map(m=>[m.name,m.value]))
 return {label,ms:Date.now()-started,frames:frames.length,p95FrameMs:[...frames].sort((a,b)=>a-b)[Math.floor(frames.length*.95)],layoutMs:(after.LayoutDuration-before.LayoutDuration)*1000,styleMs:(after.RecalcStyleDuration-before.RecalcStyleDuration)*1000,scriptMs:(after.ScriptDuration-before.ScriptDuration)*1000,during,mixedDuring}
}
const timeout=setTimeout(()=>{console.error('Drag check timed out');app.exit(1)},100000)
app.whenReady().then(async()=>{
 try{
  await until(()=>win&&evaluate(`document.querySelectorAll('video').length===${count}`),'project loaded')
  await until(()=>evaluate(`[...document.querySelectorAll('video[src]')].some(v=>v.readyState>=2)`),'frames ready')
  await evaluate(`for(const v of document.querySelectorAll('video'))v.pause();window.__dragMoves=0;document.addEventListener('mousemove',e=>{window.__dragMoves++});true`)
  await edit('select-all');await settle()
  assert.equal(await evaluate(`document.querySelectorAll('[data-video-tile-root][data-tile-selected="true"]').length`),count)
  const first=await box('drag-0'),locked=await box('drag-1')
  const group=await gesture('group','left',{x:first.x+70,y:first.y+12},{x:180,y:70})
  const moved=await box('drag-0');assert.ok(Math.abs(moved.x-first.x-180)<1);assert.ok(Math.abs(moved.y-first.y-70)<1)
  assert.deepEqual(await box('drag-1'),locked,'locked tile stays put')
  await edit('undo');await settle();assert.ok(Math.abs((await box('drag-0')).x-first.x)<1)
  const pan=await gesture('pan','middle',{x:12,y:650},{x:180,y:70})
  assert.ok(Math.abs((await box('drag-0')).x-first.x-180)<1)
  await evaluate(`window.dispatchEvent(new CustomEvent('project-menu-action',{detail:{action:'open-recent',path:${JSON.stringify(mixedPath)}}}))`)
  await until(()=>evaluate(`!!document.querySelector('[data-item-id="mixed-image"] img')?.complete`),'mixed project loaded')
  await settle();await edit('select-all');await settle()
  for(const leader of ['mixed-note','mixed-image','mixed-backdrop']){
   const ids=['mixed-note','mixed-image','mixed-backdrop']
   const before={};for(const id of ids)before[id]=await box(id)
   const bodyBefore=await evaluate(`document.querySelector('[data-live-drag-item-id="mixed-backdrop"]').getBoundingClientRect().toJSON()`)
   const from=before[leader]
   const move=await gesture(leader,'left',{x:from.x+90,y:from.y+(leader==='mixed-image'?50:12)},{x:100,y:40})
   for(const id of ids){
    const after=await box(id)
    assert.ok(Math.abs(after.x-before[id].x-100)<1,leader+' moves '+id+' horizontally')
    assert.ok(Math.abs(after.y-before[id].y-40)<1,leader+' moves '+id+' vertically')
    assert.ok(Math.abs(move.mixedDuring[id].x-before[id].x-100)<1,leader+' previews '+id+' while dragging')
   }
   assert.ok(Math.abs(move.mixedDuring.body.x-bodyBefore.x-100)<1,'backdrop body follows header during drag')
  }
  await evaluate(`window.dispatchEvent(new CustomEvent('project-menu-action',{detail:{action:'save'}}))`)
  await until(()=>JSON.parse(fs.readFileSync(mixedPath,'utf8')).items.find(item=>item.id==='mixed-backdrop').x===12300,'mixed group positions saved')
  await edit('undo');await settle();assert.ok(Math.abs((await box('mixed-backdrop')).x-220)<1,'one undo restores entire last group movement')
  const summary={count,group,pan,nativeMoves:await evaluate('window.__dragMoves')}
  console.log('PASS: note, image and backdrop drag leaders move the complete group during and after drag; backdrop body follows header; positions save and undo correctly')
  fs.writeFileSync(path.join(dir,process.argv.includes('--baseline')?'drag-before.json':'drag-after.json'),JSON.stringify(summary,null,2))
  console.log('PASS: native group drag and canvas pan with 756 tiles; locked tile preserved and group drag undone in one action')
  console.log(JSON.stringify(summary));clearTimeout(timeout);app.exit(0)
 }catch(error){console.error(error);if(win)fs.writeFileSync(path.join(dir,'drag-failed.png'),(await win.webContents.capturePage()).toPNG());clearTimeout(timeout);app.exit(1)}
})
