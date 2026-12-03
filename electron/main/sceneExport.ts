import { app, BrowserWindow, dialog, ipcMain } from 'electron'
import { execFile, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { basename, dirname, extname, isAbsolute, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { isMediaFilePath, isVideoFilePath } from '../../src/utils/mediaFileExtensions'
import { validDrawing, type ExportKind, type SceneExport } from '../../src/utils/sceneDrawings'
import type { VideoFrameInfo } from '../../src/utils/videoFrames'
import { hasAudioStream } from './videoAudio'
import { installReviewDelivery, writeMirada } from './nativeReview'
import { sceneInkAss } from './sceneInkAss'
import { writeStoryboard, type StoryCard } from './sceneStoryboard'

const execute = promisify(execFile)
interface Tools {
  getFfmpegPath(): Promise<string>
  getFfprobePath(): Promise<string>
  getVideoFrameInfo(path: string): Promise<VideoFrameInfo | null>
  resolveImageSourceFromPath(path: string): Promise<{ projectAssetPath?: string }>
}
interface Stream {
  codec_type?: string; width: number; height: number; sample_aspect_ratio?: string
  side_data_list?: { rotation?: number }[]; tags?: { rotate?: string }
}
function pictureSize(video: Stream) {
  const [num, den] = (video.sample_aspect_ratio || '1:1').split(':').map(Number)
  const ratio = num > 0 && den > 0 ? num/den : 1
  const rotation = video.side_data_list?.find(s => s.rotation != null)?.rotation ?? Number(video.tags?.rotate || 0)
  const aspect = Math.abs(rotation)%180 === 90 ? video.height/(video.width*ratio) : video.width*ratio/video.height
  const even = (n: number) => Math.max(2, 2*Math.round(n/2))
  return {width: even(Math.min(1280, 720*aspect)), height: even(Math.min(720, 1280/aspect))}
}

async function findMirada(owner: BrowserWindow) {
  const candidates = process.platform === 'win32'
    ? [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], join(app.getPath('appData'),'..','Local','Programs')]
      .filter((p): p is string => !!p).map(p => join(p,'Cerebro','mirada.exe'))
    : ['/Applications/Cerebro/mirada.app/Contents/MacOS/mirada','/Applications/Mirada.app/Contents/MacOS/Mirada','/usr/bin/mirada','/opt/cerebro/mirada']
  for (const file of candidates) if (await fs.stat(file).then(s => s.isFile(), () => false)) return file
  const result = await dialog.showOpenDialog(owner, {title:'Выберите приложение Mirada',properties:['openFile']})
  if (result.canceled) return null
  const file = result.filePaths[0]
  if (!file || !/^mirada(?:\.exe)?$/i.test(basename(file))) throw Error('Выберите исполняемый файл Mirada.')
  return file
}
function openMirada(executable: string, output: string) {
  return new Promise<void>((done, fail) => {
    const child = spawn(executable,[output],{cwd:dirname(executable),detached:true,stdio:'ignore',shell:false})
    child.once('error',fail)
    child.once('spawn',() => { child.unref(); done() })
  })
}

async function renderExport(kind: ExportKind, scene: SceneExport, work: string, output: string, tools: Tools,
  signal: AbortSignal, progress: (label: string) => void) {
  const [ffmpeg, probe] = await Promise.all([tools.getFfmpegPath(), tools.getFfprobePath()])
  const run = async (binary: string, args: string[]) => {
    signal.throwIfAborted()
    try {
      const {stdout} = await execute(binary,args,{cwd:work,signal,windowsHide:true,maxBuffer:4*1024*1024,encoding:'utf8'})
      return stdout
    } catch (err) {
      signal.throwIfAborted()
      const message = (err as {stderr?:string}).stderr?.trim()
      throw new Error(message?.slice(-1600) || 'Не удалось обработать медиафайл.')
    }
  }
  const encode = (args: string[]) => run(ffmpeg,['-nostdin','-hide_banner','-loglevel','error','-y',...args])
  const cards: StoryCard[] = [], segments: string[] = []
  for (const [i, shot] of scene.shots.entries()) {
    signal.throwIfAborted()
    progress((i+1)+' / '+scene.shots.length+' · '+shot.name)
    try {
      const still = !isVideoFilePath(shot.path)
      let source = shot.path
      if (still) {
        const image = await tools.resolveImageSourceFromPath(source)
        // Normalize the first image of an animated or layered input before looping it.
        source = image.projectAssetPath || source
        await encode(['-i',source,'-frames:v','1','-update','1','still.png'])
        source = join(work,'still.png')
      }
      const info = still ? {fps:24,frameCount:1,duration:2} : await tools.getVideoFrameInfo(source)
      if (!info || !info.frameCount || !(info.duration > 0)) throw Error('Не удалось прочитать длительность и кадры.')
      const meta = JSON.parse(await run(probe,['-v','error','-show_streams','-of','json','-i',source])) as {streams: Stream[]}
      const video = meta.streams.find(s => s.codec_type === 'video' && s.width && s.height)
      if (!video) throw Error('Видеодорожка не найдена.')
      const {width,height} = pictureSize(video)
      const marks = scene.drawings.filter(d => d.shot === shot.id).sort((a,b) => a.frame-b.frame)
      const outside = marks.find(m => (m.endFrame ?? m.frame) > info.frameCount)
      if (outside) throw Error('Кадр '+outside.frame+' выходит за длину новой версии. Удалите отметку или выключите слой рисунков.')
      let filter = 'settb=AVTB,setpts=PTS-STARTPTS,scale='+width+':'+height+',setsar=1'
      if (marks.length) {
        await fs.writeFile(join(work,'ink.ass'),sceneInkAss(marks,width,height,info,still))
        filter += ',setpts=PTS*10,ass=ink.ass,setpts=PTS/10'
      }
      if (kind === 'pdf') {
        const frames = marks.length ? marks.map(m => m.frame) : [Math.max(1,Math.ceil(info.frameCount/2))]
        const prefix = 'frame-'+i+'-'
        filter += ",select='"+frames.map(n => 'eq(n,'+(n-1)+')').join('+')+"'"
        await encode(['-i',source,'-map','0:V:0','-vf',filter,'-an','-fps_mode','vfr','-frames:v',String(frames.length),'-q:v','3',prefix+'%05d.jpg'])
        for (const [j, frame] of frames.entries()) {
          const image = prefix+String(j+1).padStart(5,'0')+'.jpg'
          await fs.access(join(work,image))
          cards.push({image,file:basename(shot.path),shot:shot.name,frame})
        }
      } else {
        const segment = 'shot-'+i+'.mov'
        const prm = shot.prmAudio && shot.prmAudio!==source && await hasAudioStream(shot.prmAudio,probe).catch(()=>false) ? shot.prmAudio : null
        const silent = !prm && !meta.streams.some(s => s.codec_type === 'audio')
        const args = still ? ['-loop','1','-framerate','24'] : []
        args.push('-i',source)
        if (prm) args.push('-i',prm)
        if (silent) args.push('-f','lavfi','-i','anullsrc=r=48000:cl=stereo')
        await encode([...args,'-map','0:V:0','-map',silent || prm?'1:a:0':'0:a:0','-map_metadata','-1',
          '-vf',filter+',pad=1280:720:(ow-iw)/2:(oh-ih)/2','-c:v','libx264','-preset','veryfast','-crf','18','-pix_fmt','yuv420p',
          '-fps_mode','vfr','-enc_time_base','1:90000','-video_track_timescale','90000',
          '-af','aresample=48000:async=1:first_pts=0,apad','-ac','2','-ar','48000','-c:a','pcm_s16le','-t',String(info.duration),segment])
        segments.push("file '"+segment+"'")
      }
    } catch (err) { signal.throwIfAborted(); throw Error(shot.name+' · '+(err instanceof Error ? err.message : String(err))) }
  }
  signal.throwIfAborted()
  progress(kind === 'pdf' ? 'Сохраняю PDF…' : 'Собираю MP4…')
  if (kind === 'pdf') await writeStoryboard(work,scene.scene,cards,output,signal)
  else {
    await fs.writeFile(join(work,'shots.txt'),segments.join('\n'))
    await encode(['-f','concat','-safe','1','-i','shots.txt','-c:v','copy','-c:a','aac','-b:a','192k','-movflags','+faststart',output])
  }
}

export function installSceneExport(tools: Tools) {
  installReviewDelivery(tools)
  const jobs = new Map<number,{id:string; controller:AbortController}>()
  ipcMain.on('review:cancel-export',(event, id) => {
    const job = jobs.get(event.sender.id)
    if (job && job.id === id) job.controller.abort()
  })
  ipcMain.handle('review:export',async (event, kind: ExportKind, scene: SceneExport, id: string) => {
    const sender = event.sender, senderId = sender.id, owner = BrowserWindow.fromWebContents(sender)
    if (!owner || jobs.has(senderId)) throw Error('Экспорт уже выполняется.')
    if (!['pdf','mirada','movie'].includes(kind) || typeof id !== 'string' || typeof scene?.scene !== 'string' ||
      !Array.isArray(scene.shots) || !scene.shots.length || !scene.shots.every(s => typeof s?.name === 'string' && typeof s.id === 'string' &&
        typeof s.path === 'string' && isAbsolute(s.path) && isMediaFilePath(s.path)) ||
      !Array.isArray(scene.drawings) || !scene.drawings.every(validDrawing)) throw Error('Неверные данные монтажа.')
    const controller = new AbortController(), signal = controller.signal
    const abort = () => controller.abort()
    jobs.set(senderId,{id,controller}); sender.once('destroyed',abort)
    let work: string | undefined, temporary: string | undefined
    try {
      const mirada = kind === 'mirada' ? await findMirada(owner) : null
      if (kind === 'mirada' && !mirada) return null
      signal.throwIfAborted()
      const ext = kind === 'pdf' ? '.pdf' : kind === 'mirada' ? '.lista' : '.mp4'
      const title = kind === 'pdf' ? 'Раскадровка' : 'Монтаж'
      const name = basename(scene.scene).replace(/[<>:"/\\|?*\x00-\x1f]/g,'_') || 'Сцена'
      const choice = await dialog.showSaveDialog(owner,{title,defaultPath:join(app.getPath('documents'),name+' — '+title+ext),
        filters:[{name:title,extensions:[ext.slice(1)]}]})
      if (choice.canceled || !choice.filePath) return null
      signal.throwIfAborted()
      const output = resolve(choice.filePath)
      if (extname(output).toLowerCase() !== ext) throw Error('Выберите файл с расширением '+ext)
      if (scene.shots.some(s => resolve(s.path).toLowerCase() === output.toLowerCase())) throw Error('Выберите отдельный файл для монтажа.')
      work = await fs.mkdtemp(join(app.getPath('temp'),'previewv-export-'))
      temporary = join(dirname(output),'.previewv-'+randomUUID()+ext)
      const progress = (label:string) => sender.send('review:export-progress',{id,label})
      if (kind === 'mirada' && mirada) await writeMirada(scene,temporary,mirada,tools,signal,progress)
      else await renderExport(kind,scene,work,temporary,tools,signal,progress)
      signal.throwIfAborted()
      await fs.rename(temporary,output)
      temporary = undefined
      if (mirada && !signal.aborted) {
        try { await openMirada(mirada,output) }
        catch { throw Error('Монтаж сохранён в '+output+'. Не удалось запустить Mirada.') }
      }
      return output
    } catch (error) { if (signal.aborted) return null; throw error }
    finally {
      jobs.delete(senderId); sender.removeListener('destroyed',abort)
      if (temporary) await fs.rm(temporary,{force:true}).catch(() => {})
      if (work) await fs.rm(work,{recursive:true,force:true,maxRetries:3}).catch(() => {})
    }
  })
}
