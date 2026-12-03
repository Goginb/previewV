import { app, ipcMain } from 'electron'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { createHash, randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { basename, delimiter, dirname, isAbsolute, join } from 'node:path'
import helper from './mirada_review.py?raw'
import type { VideoFrameInfo } from '../../src/utils/videoFrames'
import { validDrawing, type FrameDrawing, type SceneExport } from '../../src/utils/sceneDrawings'
import type { SceneShot } from '../../src/utils/sceneReview'
import type { ReviewDestination, DeliveryChoice, DeliveryResult } from '../../src/utils/reviewDelivery'
import { isMediaFilePath, isVideoFilePath } from '../../src/utils/mediaFileExtensions'
import { mapConcurrent } from '../../src/utils/mapConcurrent'

interface Tools {
  getFfmpegPath(): Promise<string>
  getFfprobePath(): Promise<string>
  getVideoFrameInfo(path: string): Promise<VideoFrameInfo | null>
}
const exec = promisify(execFile)

async function sdk<T>(payload: unknown, mirada?: string, signal?: AbortSignal): Promise<T> {
  const roots = [mirada && dirname(mirada),process.env.ProgramFiles && join(process.env.ProgramFiles,'Cerebro'),
    process.env['ProgramFiles(x86)'] && join(process.env['ProgramFiles(x86)'],'Cerebro'),
    '/Applications/Cerebro.app/Contents/Resources','/opt/cerebro'].filter((s): s is string => !!s)
  let sdkRoot: string | undefined
  for (const root of roots) {
    const candidate = join(root,'py-site-packages')
    if (await fs.stat(join(candidate,'pycerebro','vista.py')).then(f=>f.isFile(),()=>false)) { sdkRoot=candidate;break }
  }
  if (!sdkRoot) throw Error('Для рецензий установите настольный Cerebro с SDK Mirada.')
  const env = {...process.env, PYTHONUTF8:'1',PYTHONNOUSERSITE:'1',PYTHONDONTWRITEBYTECODE:'1'}
  const runtime: NodeJS.ProcessEnv = env
  let python = 'python3'
  runtime.PYTHONPATH = sdkRoot
  if (process.platform === 'win32') {
    python = join(sdkRoot,'python.exe')
    const zip = (await fs.readdir(sdkRoot)).find(n=>/^python3\d+\.zip$/.test(n))
    if (!zip) throw Error('Не найдена библиотека Python установленного Cerebro.')
    runtime.PYTHONHOME=sdkRoot
    runtime.PYTHONPATH=[join(sdkRoot,zip,'lib','python3.'+zip.slice(7,-4)),sdkRoot,join(sdkRoot,'win')].join(delimiter)
    runtime.PATH=[join(sdkRoot,'DLLs'),dirname(sdkRoot),process.env.PATH].join(delimiter)
  }
  const work=await fs.mkdtemp(join(app.getPath('temp'),'previewv-sdk-'))
  try {
    const script=join(work,'review.py'), input=join(work,'request.json')
    await Promise.all([fs.writeFile(script,helper),fs.writeFile(input,JSON.stringify(payload))])
    let stdout: string
    try {
      const result=await exec(python,['-s',script,input],{cwd:sdkRoot,env:runtime,signal,encoding:'utf8',windowsHide:true,maxBuffer:16*1024*1024})
      stdout=result.stdout
    } catch { throw Error('Не удалось запустить SDK установленного Cerebro.') }
    const reply=JSON.parse(stdout.trim().split(/\r?\n/).at(-1) || '{}')
    if (reply.error || !('result' in reply)) throw Error(reply.error || 'Cerebro не подтвердил операцию.')
    return reply.result as T
  } finally { await fs.rm(work,{recursive:true,force:true}).catch(()=>{}) }
}
function validScene(scene: SceneExport) {
  return scene && Array.isArray(scene.shots) && scene.shots.every(s=>typeof s?.name==='string' && typeof s.id==='string' &&
    typeof s.path==='string' && isAbsolute(s.path) && isMediaFilePath(s.path)) &&
    Array.isArray(scene.drawings) && scene.drawings.every(validDrawing)
}
async function nativeClip(shot: SceneShot, path: string, marks: FrameDrawing[], tools: Tools, signal?: AbortSignal) {
  if (!isAbsolute(path) || !isMediaFilePath(path)) throw Error('Некорректный исходник · '+shot.name)
  signal?.throwIfAborted()
  const probe = await tools.getFfprobePath()
  const args=['-v','error','-select_streams','V:0','-show_streams','-of','json','-i',path]
  const {stdout}=await exec(probe,args,{windowsHide:true,signal,encoding:'utf8'}).catch(()=>{ throw Error('Не удалось открыть '+basename(path)) })
  const v=JSON.parse(stdout).streams?.[0]
  const info=isVideoFilePath(path) ? await tools.getVideoFrameInfo(path) : {frameCount:1,fps:24}
  if (!info || !v?.width || !v.height) throw Error('Не удалось прочитать параметры шота '+shot.name)
  const rotate=Number(v.side_data_list?.find((s:{rotation?:number})=>s.rotation!=null)?.rotation ?? v.tags?.rotate ?? 0)
  const sideways=Math.abs(rotate)%180===90
  if (marks.some(m=>(m.endFrame ?? m.frame)>info.frameCount)) throw Error(shot.name+' · пометка выходит за последний кадр.')
  return {name:shot.name,path,marks,frames:info.frameCount,fps:info.fps,width:sideways?v.height:v.width,height:sideways?v.width:v.height}
}
type Clip = Awaited<ReturnType<typeof nativeClip>>
type Group = {id:string;name:string;source:string;clips:Clip[];target?:number;error?:string}
export async function writeMirada(scene:SceneExport, output:string, mirada:string, tools:Tools, signal:AbortSignal, progress:(label:string)=>void) {
  let done=0
  const clips=await mapConcurrent(scene.shots,3,async shot=>{
    const clip=await nativeClip(shot,shot.path,scene.drawings.filter(m=>m.shot===shot.id),tools,signal)
    progress(++done+' / '+scene.shots.length+' · '+shot.name)
    return clip
  })
  await sdk({action:'lista',output,clips},mirada,signal)
}

export function installReviewDelivery(tools:Tools) {
  const plans=new Map<number,{token:string;directory:string;groups:Group[];targets:ReviewDestination[]}>()
  const running=new Set<number>()
  const preparing=new Map<number,string>()
  ipcMain.handle('review:prepare-delivery',async(event,directory:string,scene:SceneExport,targetsByShot:Record<string,number>={})=>{
    if (!validScene(scene) || typeof directory!=='string' || !isAbsolute(directory)) throw Error('Неверные параметры сцены.')
    const owner=event.sender.id
    if (running.has(owner)) throw Error('Идёт отправка.')
    const token=randomUUID()
    preparing.set(owner,token);plans.delete(owner)
    const batches=scene.shots.flatMap(shot=>{
      const versions=new Map<string,FrameDrawing[]>()
      for (const mark of scene.drawings.filter(m=>m.shot===shot.id)) {
        const path=mark.sourcePath || shot.path
        const marks=versions.get(path)
        if(marks) marks.push(mark)
        else versions.set(path,[mark])
      }
      return [...versions.entries()].map(([path,marks])=>({shot,path,marks,
        id:versions.size===1 ? shot.id : shot.id+'@'+createHash('sha256').update(path).digest('hex').slice(0,16)}))
    })
    const groups=await mapConcurrent(batches,3,async ({shot,path,marks,id}):Promise<Group>=>{
      const group={id,name:shot.name,source:basename(path),target:targetsByShot[id]}
      try {return {...group,clips:[await nativeClip(shot,path,marks,tools)]}}
      catch(e) {return {...group,clips:[],error:e instanceof Error ? e.message : String(e)}}
    })
    if (!groups.length) throw Error('Нет комментариев для отправки.')
    const ready=groups.filter(g=>!g.error)
    const found=ready.length ? await sdk<ReviewDestination[]>({action:'prepare',directory,groups:ready}) : []
    const targets=groups.map(g=>({...found.find(t=>t.id===g.id),id:g.id,name:g.name,source:g.source,...(g.error?{error:g.error}:{})}))
    if (!event.sender.isDestroyed() && preparing.get(owner)===token) plans.set(owner,{token,directory,groups:ready,targets})
    return {token,targets}
  })
  ipcMain.handle('review:send-delivery',async(event,token:string,choices:DeliveryChoice[])=>{
    const owner=event.sender.id, plan=plans.get(owner)
    if (!plan || token!==plan.token || running.has(owner) || !Array.isArray(choices)) throw Error('Откройте отправку ещё раз.')
    const groups=plan.groups.flatMap(g=>{
      const choice=choices.find(c=>c.id===g.id), target=plan.targets.find(t=>t.id===g.id)
      if (!choice || !target || target.error) return []
      if (!target.task || target.needsTarget || !target.destinations?.some(d=>d.id===target.task)) throw Error('Выберите подзадачу шота.')
      if (typeof choice.repeat!=='boolean' || (choice.status!==null && !target.options?.some(o=>o.id===choice.status))) throw Error('Недоступный статус.')
      return [{...g,selection:{task:target.task,counts:target.counts,status:choice.status,repeat:choice.repeat}}]
    })
    plans.delete(owner);running.add(owner)
    try { return await sdk<DeliveryResult[]>({action:'send',directory:plan.directory,groups,ffmpeg:await tools.getFfmpegPath()}) }
    finally { running.delete(owner) }
  })
  app.on('web-contents-created',(_,contents)=>{const id=contents.id;contents.once('destroyed',()=>{plans.delete(id);preparing.delete(id)})})
}
