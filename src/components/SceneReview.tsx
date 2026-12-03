import React, { useCallback, useEffect, useRef, useState } from 'react'
import { useCanvasStore } from '../store/canvasStore'
import { usePreloadStore } from '../store/preloadStore'
import { useUiStore } from '../store/uiStore'
import type { ImageItem, VideoItem } from '../types'
import { isTypingTarget } from '../utils/keyboard'
import { mediaUrlToLocalPath } from '../utils/projectSerializer'
import { orderedShots, type SceneAssembly, type SceneEdit } from '../utils/sceneReview'
import { SceneTracks } from './SceneTracks'
import { SendReview } from './SendReview'
import { replaceDrawing, type FrameDrawing, type SceneExport, type ExportKind } from '../utils/sceneDrawings'
import { diskSource, ReviewPlayer, type ReviewSource } from './ReviewPlayer'
import './sceneReview.css'

function fromTile(item: VideoItem | ImageItem): ReviewSource {
  const embedded = item.type === 'image' && item.storage !== 'linked'
  const path = embedded ? undefined : item.sourceFilePath || mediaUrlToLocalPath(item.srcUrl)
  return { name: item.fileName || 'Кадр', type: item.type, path,
    proxy: item.type === 'video' && item.proxyForSourcePath === path ? item.proxyFilePath : undefined,
    url: embedded || !path || item.type === 'image' ? item.srcUrl : undefined }
}

function ComparePanel({ sources }: { sources: ReviewSource[] }) {
  const [options, setOptions] = useState<string[]>([])
  const [selected, setSelected] = useState('')
  const [message, setMessage] = useState('Ищу предыдущую версию…')
  const [prm, setPrm] = useState('')
  const [playing, setPlaying] = useState(false)
  useEffect(() => {
    if (sources.length === 2) return
    const source = sources[0].path
    if (!source) { setMessage('У плитки нет исходного файла. Выберите две плитки для сравнения.'); return }
    let active = true
    void window.electronAPI!.projectAPI.comparisonSources(source).then(result => {
      if (!active) return
      setOptions(result.paths)
      setSelected(result.initial || '')
      if (result.prm) setPrm(result.initial || '')
      setMessage(result.initial ? '' : 'Предыдущей версии и ПРМ этого шота нет.')
    }, err => { if (active) setMessage(err.message || String(err)) })
    return () => { active = false }
  }, [sources])
  const other = sources[1] || (selected ? diskSource(selected) : undefined)
  return <>
    <div className="review-file-pair">
      <div><small>A</small><span title={sources[0].path}>{sources[0].name}</span></div>
      <div><small>B{selected && selected === prm ? ' · ПРМ' : ''}</small>
        {options.length ? <select aria-label="Версия для сравнения" value={selected} onChange={e => { setSelected(e.target.value); setPlaying(false) }}>
          {!selected && <option value="">Выбрать версию</option>}
          {options.map(p => <option key={p} value={p} title={p}>{diskSource(p).name}</option>)}
        </select> : <span title={other?.path}>{other?.name || '—'}</span>}
      </div>
    </div>
    {other ? <ReviewPlayer key={selected || 'pair'} a={sources[0]} b={other} playing={playing} onPlaying={setPlaying} onEnd={() => setPlaying(false)} />
      : <p role="status" className="review-status">{message}</p>}
  </>
}

function MontagePanel({ source }: { source: string }) {
  const [scene, setScene] = useState<SceneAssembly | null>(null)
  const [activeId, setActiveId] = useState('')
  const [playing, setPlaying] = useState(false)
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(true)
  const [frame,setFrame]=useState(1)
  const [selectedMark,setSelectedMark]=useState<{shot:string;frame:number}>()
  const [delivery,setDelivery]=useState<SceneExport>()
  const stepping=useRef(false)
  const [showInk, setShowInk] = useState(true)
  const [jump, setJump] = useState<{shot: string; frame: number}>()
  const [exportStatus, setExportStatus] = useState('')
  const [exporting, setExporting] = useState(false)
  const exportId = useRef('')
  const busyRef = useRef(false)
  const mounted = useRef(false)
  const edits = useCanvasStore(s => s.sceneEdits)
  const saveEdit = useCanvasStore(s => s.setSceneEdit)
  const sceneKey = scene?.directory.toLowerCase()
  const edit = edits.find(entry => entry.scene === sceneKey)
  const shots = orderedShots(scene?.shots ?? [], edit)
  const active = shots.find(s => s.id === activeId) || shots[0]
  const index = shots.findIndex(s => s.id === active?.id)
  const hidden = new Set(edit?.hidden)
  const refresh = useCallback(async () => {
    if (busyRef.current) return
    busyRef.current = true
    setBusy(true)
    setMessage('')
    try {
      const result = await window.electronAPI!.projectAPI.assembleScene(source, useUiStore.getState().dailiesPriorities)
      if (mounted.current) { setScene(result); setMessage('Версии проверены') }
    } catch (err) { if (mounted.current) setMessage(err instanceof Error ? err.message : String(err)) }
    finally { busyRef.current = false; if (mounted.current) setBusy(false) }
  }, [source])
  useEffect(() => {
    mounted.current = true
    void refresh()
    const onKey = (e: KeyboardEvent) => {
      if (!document.querySelector('.send-review[open]') && e.code === 'F5' && !e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey) {
        e.preventDefault(); e.stopImmediatePropagation()
        if (!e.repeat) void refresh()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => { mounted.current = false; window.removeEventListener('keydown', onKey, true) }
  }, [refresh])
  useEffect(() => {
    const progress = (event: Event) => {
      const { id, label } = (event as CustomEvent).detail
      if (id === exportId.current) setExportStatus(label)
    }
    window.addEventListener('review-export-progress', progress)
    return () => {
      window.removeEventListener('review-export-progress', progress)
      if (exportId.current) window.electronAPI!.projectAPI.cancelSceneExport(exportId.current)
      exportId.current = ''
    }
  }, [])
  useEffect(()=>{
    const step = async (e:KeyboardEvent) => {
      if (!active || !e.altKey || e.ctrlKey || e.shiftKey || e.metaKey || !['ArrowUp','ArrowDown'].includes(e.code) ||
        delivery || isTypingTarget(e)) return
      e.preventDefault();e.stopImmediatePropagation()
      if (stepping.current || busyRef.current || e.repeat) return
      stepping.current=true
      const current=active
      try {
        const path=await window.electronAPI!.projectAPI.stepMediaVersion(current.path,e.code==='ArrowUp'?'up':'down')
        if (!mounted.current) return
        if (!path) {setMessage('Соседней версии нет.');return}
        setPlaying(false);setJump({shot:current.id,frame});setScene(prev=>prev && {...prev,
          shots:prev.shots.map(s=>s.id===current.id && s.path===current.path ? {...s,path}:s)})
        setMessage(diskSource(path).name)
      } catch (err) {if(mounted.current)setMessage(String(err))}
      finally {stepping.current=false}
    }
    window.addEventListener('keydown',step,true)
    return ()=>window.removeEventListener('keydown',step,true)
  },[active,frame,delivery])
  function updateDrawings(drawings:FrameDrawing[]) {
    if (sceneKey) saveEdit({scene:sceneKey,order:[],hidden:[],...edit,drawings})
  }
  function openSend(only?:string) {
    if (!scene) return
    setPlaying(false)
    const scope=shots.filter(s=>!only || s.id===only)
    setDelivery({scene:scene.name,shots:scope,drawings:(edit?.drawings ?? []).filter(m=>scope.some(s=>s.id===m.shot))})
  }
  async function exportScene(kind: ExportKind) {
    if (!scene || !shots.length || exportId.current) return
    const id = crypto.randomUUID()
    exportId.current = id
    setPlaying(false); setExporting(true); setExportStatus('Выберите файл…')
    try {
      const path = await window.electronAPI!.projectAPI.exportScene(kind, {
        scene: scene.name, shots, drawings: showInk ? edit?.drawings ?? [] : []
      }, id)
      if (exportId.current === id) setExportStatus(path ? 'Сохранено · ' + path : 'Экспорт отменён')
    } catch (err) {
      if (exportId.current === id) setExportStatus(err instanceof Error ? err.message : String(err))
    } finally {
      if (exportId.current === id) { exportId.current = ''; setExporting(false) }
    }
  }
  function changeOrder(order: string[], hiddenIds: string[]) {
    if (!sceneKey) return
    const next: SceneEdit = { ...edit, scene: sceneKey, order, hidden: hiddenIds }
    saveEdit(next)
  }
  function move(id: string, to: string) {
    const order = shots.map(s => s.id)
    const start = order.indexOf(id), end = order.indexOf(to)
    if (start < 0 || end < 0 || start === end) return
    order.splice(start, 1)
    order.splice(end, 0, id)
    changeOrder(order, [...hidden])
  }
  return <>
    <div className="review-scene-summary">
      <strong>{scene?.name}</strong>{scene && <span>{shots.length} шот.</span>}
      <span className="review-scan-state" role="status">{busy ? 'Проверяю папки сцены…' : message}</span>
      <button type="button" disabled={busy} onClick={() => void refresh()}>Обновить · F5</button>
    </div>
    {active && <>
      <div className="review-current"><strong>{active.name}</strong><span title={active.path}>{diskSource(active.path).name}</span></div>
      <ReviewPlayer key={active.path} a={diskSource(active.path)} ink={{
        visible: showInk, marks: edit?.drawings?.filter(mark => mark.shot === active.id) ?? [],
        jump: jump?.shot === active.id ? jump : undefined, show: () => setShowInk(true),
        position:setFrame,
        erase:removed=>updateDrawings((edit?.drawings ?? []).map(m=>({...m,strokes:m.strokes.filter(s=>!removed.has(s))})).filter(m=>m.strokes.length)),
        change:(at,strokes)=>{updateDrawings(replaceDrawing(edit?.drawings ?? [],active.id,at,strokes,active.path));setSelectedMark({shot:active.id,frame:at})}
      }} playing={playing} onPlaying={setPlaying} onEnd={() => {
        const next = shots[index + 1]
        if (next) {setJump(undefined);setSelectedMark(undefined);setActiveId(next.id)}
        else setPlaying(false)
      }} />
    </>}
    {scene && <>
      <SceneTracks shots={shots} marks={edit?.drawings ?? []} active={active} frame={frame} visible={showInk}
        toggle={()=>setShowInk(v=>!v)} move={move} send={s=>openSend(s.id)}
        selected={edit?.drawings?.find(m=>m.shot===selectedMark?.shot && m.frame===selectedMark?.frame)}
        jump={(shot,at,mark)=>{setActiveId(shot);setPlaying(false);setJump({shot,frame:at});setSelectedMark(mark);if(mark)setShowInk(true)}}
        change={(old,next)=>updateDrawings((edit?.drawings ?? []).flatMap(m=>m===old?(next?[next]:[]):[m]))}/>
      {active && <div className="review-edit-actions">
        <button type="button" disabled={index === 0} onClick={() => move(active.id, shots[index - 1].id)}>← Левее</button>
        <button type="button" disabled={index + 1 === shots.length} onClick={() => move(active.id, shots[index + 1].id)}>Правее →</button>
        <button type="button" onClick={() => { setPlaying(false); changeOrder(shots.map(s => s.id).filter(id => id !== active.id), [...hidden, active.id]) }}>Убрать из монтажа</button>
      </div>}
      {delivery && <SendReview directory={scene.directory} scene={delivery} close={()=>setDelivery(undefined)}/>}

      <div className="review-export-tools">
        <button data-export="pdf" disabled={busy || exporting || !shots.length} onClick={() => void exportScene('pdf')}>Раскадровка PDF…</button>
        <button data-export="mirada" disabled={busy || exporting || !shots.length} onClick={() => void exportScene('mirada')}>Открыть в Mirada…</button>
        <button data-export="movie" disabled={busy || exporting || !shots.length} onClick={()=>void exportScene('movie')}>MP4…</button>
        <button data-send-all disabled={busy || exporting || !shots.some(s=>edit?.drawings?.some(m=>m.shot===s.id))} onClick={()=>openSend()}>Отправить все комментарии…</button>
        {exporting && <button onClick={() => window.electronAPI!.projectAPI.cancelSceneExport(exportId.current)}>Отмена</button>}
        <output>{exportStatus}</output>
      </div>
      {hidden.size > 0 && <label className="review-add-shot">Вернуть шот
        <select value="" onChange={e => { const id = e.target.value; if (id) changeOrder([...shots.map(s => s.id), id], [...hidden].filter(n => n !== id)) }}>
          <option value="">Выбрать…</option>
          {scene.shots.filter(s => hidden.has(s.id)).map(s => <option value={s.id} key={s.id}>{s.name}</option>)}
        </select>
      </label>}
    </>}
  </>
}

type Session = { mode: 'scene'; path: string } | { mode: 'compare'; sources: ReviewSource[] } | { mode: 'message'; text: string }
export function SceneReview({ blocked }: { blocked: boolean }) {
  const [session, setSession] = useState<Session | null>(null)
  const dialog = useRef<HTMLDialogElement>(null)
  const close = useCallback(() => setSession(null), [])
  useEffect(() => {
    if (session && dialog.current && !dialog.current.open) dialog.current.showModal()
  }, [session])
  useEffect(() => {
    const open = (mode: string, anchor?: string) => {
      const state = useCanvasStore.getState()
      if (blocked || session || state.imageEditModeId || usePreloadStore.getState().open ||
        document.querySelector('[aria-modal="true"], [data-previewv-modal="true"], dialog[open]')) return
      const ids = mode === 'scene' && anchor ? [anchor] : state.selectedIds
      const tiles = ids.map(id => state.items.find(item => item.id === id)).filter((item): item is VideoItem | ImageItem => item?.type === 'video' || item?.type === 'image')
      const sources = tiles.map(fromTile)
      if (mode === 'scene') {
        if (sources[0]?.path) setSession({ mode: 'scene', path: sources[0].path })
        else setSession({ mode: 'message', text: 'Выберите шот с исходным файлом дейлика или ПРМ.' })
      } else if ((ids.length === 1 || ids.length === 2) && sources.length === ids.length) setSession({ mode: 'compare', sources })
      else setSession({ mode: 'message', text: 'Для сравнения выберите одну или две медиаплитки.' })
    }
    const onMenu = (e: Event) => { const { mode, anchor } = (e as CustomEvent).detail; open(mode, anchor) }
    const onKey = (e: KeyboardEvent) => {
      if (e.code !== 'F7' || e.defaultPrevented || e.ctrlKey || e.shiftKey || e.altKey || e.metaKey || e.isComposing || isTypingTarget(e)) return
      e.preventDefault()
      if (!e.repeat) open('compare')
    }
    window.addEventListener('previewv-review', onMenu)
    window.addEventListener('keydown', onKey, true)
    return () => { window.removeEventListener('previewv-review', onMenu); window.removeEventListener('keydown', onKey, true) }
  }, [session, blocked])
  if (!session) return null
  const title = session.mode === 'scene' ? 'Монтаж сцены' : 'Сравнение'
  return <dialog ref={dialog} data-previewv-modal="true" data-scene-review={session.mode} aria-label={title}
    className="scene-review" onCancel={e => { if(e.target===e.currentTarget){e.preventDefault();close()} }}>
    <header><h2>{title}</h2><button aria-label="Закрыть" type="button" autoFocus onClick={close}>Закрыть · Esc</button></header>
    {session.mode === 'scene' ? <MontagePanel source={session.path} /> : session.mode === 'compare'
      ? <ComparePanel sources={session.sources} /> : <p role="status" className="review-status">{session.text}</p>}
  </dialog>
}
