import React, { useEffect, useRef, useState } from 'react'
import { FrameInk } from './FrameInk'
import { useVideoFrameInfo } from '../hooks/useVideoFrameInfo'
import { localPathToMediaUrl } from '../utils/projectSerializer'
import { frameAtTime, timeForFrame } from '../utils/videoFrames'
import type { FrameDrawing, InkStroke } from '../utils/sceneDrawings'
import { frameStepDirectionForKey } from '../utils/videoFrameStep'
import { isTypingTarget } from '../utils/keyboard'
import { useCanvasStore } from '../store/canvasStore'
import { isVideoFilePath } from '../utils/mediaFileExtensions'

export interface ReviewSource {
  name: string
  type: 'video' | 'image'
  path?: string
  url?: string
  proxy?: string
}

export function diskSource(path: string): ReviewSource {
  return { name: path.split(/[/\\]/).pop() || path, path, type: isVideoFilePath(path) ? 'video' : 'image' }
}

function useReviewUrl(source?: ReviewSource) {
  const [result, setResult] = useState({ key: '', url: '', error: '' })
  const projectPath = useCanvasStore(s => s.currentProjectPath)
  const { path, type, url, proxy } = source ?? {}
  const key = JSON.stringify([path, type, url, proxy, projectPath])
  useEffect(() => {
    let active = true
    async function load() {
      const api = window.electronAPI?.projectAPI
      if (url) return url
      if (!api || !path) throw new Error('Исходный файл недоступен.')
      return type === 'video'
        ? (await api.resolveVideoSource(path, { projectPath, existingProxyPath: proxy, generateProxy: 'if-needed' })).srcUrl
        : (await api.resolveImageSource(path)).srcUrl
    }
    if (path || url) void load().then(value => { if (active) setResult({ key, url: value, error: '' }) },
      error => { if (active) setResult({ key, url: '', error: String(error.message || error) }) })
    return () => { active = false }
  }, [key, path, type, url, proxy, projectPath])
  return result.key === key ? result : { key, url: '', error: '' }
}

interface PlayerProps {
  a: ReviewSource
  b?: ReviewSource
  playing: boolean
  onPlaying: (value: boolean) => void
  onEnd: () => void
  prmAudio?: string | null
  staging?: {frame:number; last?:boolean; start?:boolean; ready():void; fail(message:string):void}
  navigation?: { previous?: () => void; next?: () => void; previousShot?: () => void; nextShot?: () => void }
  ink?: { visible: boolean; marks: FrameDrawing[]; editFrame?: number; jump?: { frame: number; last?: boolean }; change: (frame: number, strokes: InkStroke[]) => void; position: (frame: number) => void; show: () => void }
}

export function ReviewPlayer({ a, b, playing, onPlaying, onEnd, ink, staging, navigation, prmAudio }: PlayerProps) {
  const primary = useReviewUrl(a)
  const secondary = useReviewUrl(b)
  const left = useRef<HTMLVideoElement | null>(null)
  const sound = useRef<HTMLAudioElement>(null)
  const [audio, setAudio] = useState<{source:string; url?:string; ready:boolean}>()
  useEffect(() => {
    if (!prmAudio) return
    let live = true
    void window.electronAPI?.projectAPI.resolvePrmAudio(prmAudio).then(url=>{
      if (live) setAudio({source:prmAudio, url:url ?? undefined, ready:!url})
    },()=>{ if (live) setAudio({source:prmAudio,ready:true}) })
    return () => {live=false}
  },[prmAudio])
  const soundtrack = audio && audio.source===prmAudio ? audio : undefined
  const right = useRef<HTMLVideoElement | null>(null)
  const [ready, setReady] = useState({ a: false, b: false })
  const [time, setTime] = useState(0)
  const scrubStart = useRef(1)
  const [color, setColor] = useState('#ff4040')
  const [size, setSize] = useState({ width: 0, height: 0 })
  const info = useVideoFrameInfo(a.path ? localPathToMediaUrl(a.path) : '', !!ink && a.type === 'video')
  const frame = a.type === 'image' ? 1 : info ? frameAtTime(time, info) : 0
  const marks = ink?.marks.filter(mark => mark.frame <= frame && frame <= (mark.endFrame ?? mark.frame)) ?? []
  const strokes = marks.flatMap(mark => mark.strokes)
  const destination = marks.find(m => m.frame === ink?.editFrame)
  const editableStrokes = destination?.strokes ?? []
  const canDraw = !staging && (!!destination || !marks.some(m=>m.frame===frame))
  const addStroke = (stroke:InkStroke) => {
    if (canDraw) ink?.change(destination?.frame ?? frame,[...editableStrokes,stroke])
  }
  const erase = (removed:Set<InkStroke>) => {
    if (destination) ink?.change(destination.frame,editableStrokes.filter(s=>!removed.has(s)))
  }
  useEffect(() => { if (frame && !staging) ink?.position(frame) }, [frame, ink?.position, !!staging])
  const [wipe, setWipe] = useState(50)
  const [error, setError] = useState('')
  const duration = Math.min(...[left.current?.duration, right.current?.duration].filter((v): v is number => !!v && Number.isFinite(v)))
  const end = Number.isFinite(duration) ? duration : 2
  const loaded = ready.a && (!b || ready.b) && (!prmAudio || !!soundtrack?.ready)
  const position = useRef(0)
  const onFinish = useRef(onEnd)
  onFinish.current = onEnd
  const failed = error || primary.error || secondary.error
  useEffect(() => {
    const onSpace = (event: KeyboardEvent) => {
      if (staging || document.querySelector('.send-review[open]') || event.code !== 'Space' || event.ctrlKey || event.altKey || event.metaKey || event.shiftKey ||
        (event.target as HTMLElement | null)?.closest('select,textarea,input:not([type=range]),[contenteditable=true]')) return
      event.preventDefault()
      event.stopImmediatePropagation()
      if (!event.repeat && loaded && !failed) onPlaying(!playing)
    }
    window.addEventListener('keydown', onSpace, true)
    return () => window.removeEventListener('keydown', onSpace, true)
  }, [playing, onPlaying, loaded, failed, !!staging])
  const seek = (target: number) => {
    for (const video of [left.current, right.current]) if (video?.readyState) video.currentTime = target
    if (sound.current?.readyState) sound.current.currentTime = target
    position.current = target
    setTime(target)
  }
  useEffect(() => {
    if (staging || !loaded || !ink?.jump || !frame || (a.type === 'video' && !info)) return
    seek(info ? timeForFrame(ink.jump.last ? info.frameCount : ink.jump.frame, info) : 0)
  }, [loaded, ink?.jump, info, a.type])
  const stageCallbacks = useRef(staging)
  stageCallbacks.current = staging
  const stageDone = useRef(false)
  useEffect(() => {
    stageDone.current = false
    if (!staging) return
    if (failed) { stageCallbacks.current?.fail(failed); return }
    if (staging.start) return
    // A failed metadata probe must not leave a hidden replacement waiting indefinitely.
    const timer = window.setTimeout(() => { if (!stageDone.current) stageCallbacks.current?.fail('Не удалось подготовить кадр.') }, 30000)
    return () => window.clearTimeout(timer)
  }, [!!staging, staging?.frame, staging?.last, staging?.start, failed])
  useEffect(() => {
    if (!staging || !loaded || failed || (a.type === 'video' && !info && !staging.start)) return
    const video = left.current
    let paint = 0
    const presented = () => {
      cancelAnimationFrame(paint)
      paint = requestAnimationFrame(() => { paint = requestAnimationFrame(() => {stageDone.current=true; stageCallbacks.current?.ready()}) })
    }
    if (video && (info || staging.start)) {
      const target = staging.start ? 0 : timeForFrame(staging.last ? info!.frameCount : staging.frame,info!)
      video.addEventListener('seeked', presented)
      if (Math.abs(video.currentTime-target)>0.000001) seek(target)
      if (!video.seeking && video.readyState >= 2) presented()
    } else presented()
    return () => {cancelAnimationFrame(paint); video?.removeEventListener('seeked',presented)}
  }, [!!staging, staging?.frame, staging?.last, staging?.start, loaded, failed, info, a.type])
  const back = loaded && !failed && (a.type === 'image' || info) && (frame > 1 || !!navigation?.previousShot)
  const forward = loaded && !failed && (a.type === 'image' || info) && (frame < (info?.frameCount ?? 1) || !!navigation?.nextShot)
  function stepFrame(direction: -1 | 1) {
    if (!(direction < 0 ? back : forward)) return
    onPlaying(false)
    const current = info ? frameAtTime(position.current,info) : 1
    if (info && current+direction >= 1 && current+direction <= info.frameCount) seek(timeForFrame(current+direction,info))
    else if (direction < 0) navigation?.previousShot?.()
    else navigation?.nextShot?.()
  }
  useEffect(() => {
    if (!ink || staging) return
    const onFrame = (e: KeyboardEvent) => {
      const direction = frameStepDirectionForKey(e)
      if (!direction || isTypingTarget(e) || document.querySelector('.send-review[open]') || e.defaultPrevented) return
      e.preventDefault(); e.stopImmediatePropagation(); stepFrame(direction)
    }
    window.addEventListener('keydown', onFrame, true)
    return () => window.removeEventListener('keydown', onFrame, true)
  })
  useEffect(() => {
    if (!playing || !loaded || failed) return
    const videos = [left.current, right.current].filter((v): v is HTMLVideoElement => !!v)
    const master = videos[0]
    const audioEl = sound.current
    const syncSound = (t:number) => {
      if (!audioEl || audioEl.seeking || t >= audioEl.duration) return
      if (Math.abs(audioEl.currentTime-t) > .065) audioEl.currentTime = t
    }
    let active = true, frame = 0
    if (position.current >= end - 0.005) seek(0)
    let last = performance.now()
    const tick = (now: number) => {
      if (!active) return
      const t = master ? master.currentTime : Math.min(end, position.current + (now - last) / 1000)
      last = now
      position.current = t
      setTime(t)
      if (t >= end - 0.001 || videos.some(v => v.ended)) { onFinish.current(); return }
      syncSound(t)
      if (videos.length === 2 && !videos[1].seeking && Math.abs(videos[1].currentTime - t) > 0.045) videos[1].currentTime = t
      frame = requestAnimationFrame(tick)
    }
    const pauseSound = () => audioEl?.pause()
    const playSound = () => {
      const t = master?.currentTime ?? position.current
      if (!active || !audioEl || t >= audioEl.duration || master?.seeking || master?.paused) return
      syncSound(t)
      if (audioEl.paused) void audioEl.play().catch((reason:Error) => {
        if (active && reason.name !== 'AbortError' && prmAudio) setAudio({source:prmAudio,ready:true})
      })
    }
    master?.addEventListener('waiting',pauseSound)
    master?.addEventListener('seeking',pauseSound)
    master?.addEventListener('playing',playSound)
    master?.addEventListener('seeked',playSound)
    if (audioEl && !master) playSound()
    Promise.all(videos.map(v => v.play())).then(() => {
      if (active) { last = performance.now(); frame = requestAnimationFrame(tick) }
    }, () => { if (active) { setError('Не удалось начать воспроизведение.'); onPlaying(false) } })
    return () => {
      active = false
      cancelAnimationFrame(frame)
      master?.removeEventListener('waiting',pauseSound)
      master?.removeEventListener('seeking',pauseSound)
      master?.removeEventListener('playing',playSound)
      master?.removeEventListener('seeked',playSound)
      videos.forEach(v => v.pause())
      pauseSound()
    }
  }, [playing, loaded, failed, end, onPlaying, soundtrack?.url])

  const layer = (media: ReviewSource, src: string, side: 'a' | 'b') => {
    if (!src) return null
    const mark = (e: React.SyntheticEvent<HTMLVideoElement | HTMLImageElement>) => {
      if (side === 'a' && ink) {
        const el = e.currentTarget
        setSize(el instanceof HTMLVideoElement ? { width: el.videoWidth, height: el.videoHeight } : { width: el.naturalWidth, height: el.naturalHeight })
      }
      setReady(prev => prev[side] ? prev : { ...prev, [side]: true })
    }
    const fail = () => { setError('Не удалось открыть ' + media.name); if (!staging) onPlaying(false) }
    return media.type === 'video'
      ? <video ref={side === 'a' ? left : right} src={src} muted={!!soundtrack?.url || (side === 'b' && a.type === 'video')} playsInline preload="auto"
          onLoadedData={mark} onError={fail} className="h-full w-full object-contain" />
      : <img src={src} alt={media.name} draggable={false} onLoad={mark} onError={fail} className="h-full w-full object-contain" />
  }
  return <>
    {soundtrack?.url && <audio key={soundtrack.url} ref={sound} src={soundtrack.url} preload="auto"
      onCanPlay={()=>setAudio(prev=>prev && prev.url===soundtrack.url && !prev.ready ? {...prev,ready:true} : prev)}
      onError={()=>setAudio({source:soundtrack.source,ready:true})} />}
    <div className="review-viewport">
      {layer(a, primary.url, 'a')}
      {ink && loaded && size.width > 0 && frame > 0 && <FrameInk {...size} strokes={ink.visible ? strokes : []} editableStrokes={editableStrokes} canDraw={canDraw} color={color}
        onPause={() => {scrubStart.current=frame;onPlaying(false);ink.show()}} onAdd={addStroke} onErase={erase}
        onScrub={delta => { if (info) seek(timeForFrame(scrubStart.current+delta,info)) }} />}
      {b && <>
        <div className="review-wipe-layer" style={{ clipPath: 'inset(0 0 0 ' + wipe + '%)' }}>{layer(b, secondary.url, 'b')}</div>
        <div className="review-wipe-line" style={{ left: wipe + '%' }}><span>↔</span></div>
        <input className="review-wipe-input" aria-label="Граница сравнения" type="range" min="0" max="100" step="0.1"
          value={wipe} onChange={e => setWipe(Number(e.target.value))} />
      </>}
      {(failed || !loaded) && <div className="review-overlay-status" role="status">{failed || 'Загрузка…'}</div>}
    </div>
    {ink && <div className="review-ink-tools">
      <label className="review-brush-color" title="Цвет кисти · ЛКМ рисует, ПКМ стирает, зажатое колесо перематывает" style={{color}}>
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2"><path d="m15 4 3-2 3 3-2 3-8 8-4-4zM8 14c-5-1-3 5-6 6 4 2 9-1 8-4"/></svg>
        <input type="color" aria-label="Цвет кисти" value={color} onChange={e=>setColor(e.target.value)}/>
      </label>
      <button title="Убрать последний штрих" aria-label="Убрать последний штрих" disabled={!editableStrokes.length || playing}
        onClick={()=>erase(new Set(editableStrokes.slice(-1)))}>↶</button>
      <button aria-label="Предыдущая пометка" title="Предыдущая пометка" disabled={!navigation?.previous} onClick={navigation?.previous}>❮❮</button>
      <button aria-label="Предыдущий кадр" title="Предыдущий кадр · < / Б" disabled={!back} onClick={() => stepFrame(-1)}>‹</button>
      <span data-ink-frame>Кадр {frame || '…'}</span>
      <button aria-label="Следующий кадр" title="Следующий кадр · > / Ю" disabled={!forward} onClick={() => stepFrame(1)}>›</button>
      <button aria-label="Следующая пометка" title="Следующая пометка" disabled={!navigation?.next} onClick={navigation?.next}>❯❯</button>
    </div>}
    <div className="review-transport">
      <button type="button" disabled={!loaded || !!failed} aria-label={playing ? 'Пауза' : 'Воспроизвести'} onClick={() => onPlaying(!playing)}>{playing ? '❚❚' : '▶'}</button>
      <input aria-label="Позиция просмотра" type="range" min="0" max={end} step="0.001" value={time} disabled={!loaded} onChange={e => seek(Number(e.target.value))} />
      <span>{time.toFixed(1)} / {end.toFixed(1)} с</span>
    </div>
  </>
}
