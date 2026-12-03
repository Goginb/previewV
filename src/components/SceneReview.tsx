import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useCanvasStore } from '../store/canvasStore'
import { usePreloadStore } from '../store/preloadStore'
import { useUiStore } from '../store/uiStore'
import type { ImageItem, VideoItem } from '../types'
import { isTypingTarget } from '../utils/keyboard'
import { mediaUrlToLocalPath } from '../utils/projectSerializer'
import { orderedShots, type SceneShot, type SceneEdit, type MontageView } from '../utils/sceneReview'
import { isMediaFilePath } from '../utils/mediaFileExtensions'
import { boardShot, fileShot, MontageCanvasImport } from './MontageCanvasImport'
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

function MontagePanel({ source, savedKey, picking, setPicking }: {
  source: string; savedKey?: string; picking: boolean; setPicking(value: boolean): void
}) {
  const [sceneKey, setSceneKey] = useState(savedKey ?? '')
  const history = useRef<{ past: SceneEdit[]; future: SceneEdit[] }>({ past: [], future: [] })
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
  const edit = edits.find(entry => entry.scene === sceneKey)
  const scene = edit?.assembly
  const shots = orderedShots(scene?.shots ?? [], edit)
  const active = shots.find(s => s.id === activeId) || shots[0]
  const index = shots.findIndex(s => s.id === active?.id)
  const timelineView = useRef({zoom:65, scroll:0})
  const restored = useRef('')
  const latestView = useRef<{scene:string; view:MontageView}>()
  useLayoutEffect(() => {
    if (!edit?.assembly) return
    if (restored.current !== edit.scene) {
      restored.current = edit.scene
      const saved = edit.view
      if (saved && shots.some(shot => shot.id === saved.shot)) {
        setActiveId(saved.shot); setFrame(saved.frame); setJump({shot:saved.shot, frame:saved.frame})
      }
    }
    latestView.current = {scene:edit.scene, view:{...timelineView.current, shot:active?.id ?? '', frame:Math.max(1,frame)}}
  })
  useEffect(() => {
    const generation = useCanvasStore.getState().projectGeneration
    function flush() {
      const current = latestView.current, state = useCanvasStore.getState()
      if (!current || state.projectGeneration !== generation) return
      const original = state.sceneEdits.find(e => e.scene === current.scene)
      const view = {...current.view, ...timelineView.current}
      if (original && (original.view?.shot !== view.shot || original.view.frame !== view.frame ||
        original.view.zoom !== view.zoom || original.view.scroll !== view.scroll)) state.setSceneEdit({...original, view})
    }
    window.addEventListener('previewv-flush-montage',flush)
    return () => {window.removeEventListener('previewv-flush-montage',flush); flush()}
  }, [])
  const hidden = new Set(edit?.hidden)
  const storeEdit = useCallback((next: SceneEdit, record = true) => {
    const previous = useCanvasStore.getState().sceneEdits.find(e => e.scene === next.scene)
    if (record && previous) {
      history.current.past = [...history.current.past.slice(-99), previous]
      history.current.future = []
    }
    saveEdit(next)
  }, [saveEdit])
  const refresh = useCallback(async (initial = false) => {
    if (busyRef.current) return
    busyRef.current = true; setBusy(true); setMessage('')
    try {
      const saved = useCanvasStore.getState().sceneEdits.find(e =>
        savedKey ? e.scene === savedKey : source && e.anchor === source)
      if (initial && saved?.assembly) { setSceneKey(saved.scene); return }
      const anchor = saved?.anchor ?? source
      const assembly = anchor ? await window.electronAPI!.projectAPI.assembleScene(anchor, useUiStore.getState().dailiesPriorities) :
        { directory: '', name: saved?.assembly?.name ?? 'Монтаж проекта', shots: [] }
      if (!mounted.current) return
      const key = saved?.scene ?? (assembly.directory.toLowerCase() || 'project-montage')
      const current = useCanvasStore.getState().sceneEdits.find(e => e.scene === key)
      setSceneKey(key)
      if (initial && current?.assembly) return
      const imported = current?.assembly?.shots.filter(s => s.kind === 'file') ?? []
      let updated = imported
      const files = imported.filter(s => !s.imageData).map(s => s.path)
      if (!initial && files.length) {
        const { updates } = await window.electronAPI!.projectAPI.scanMediaVersions(files)
        updated = imported.map(shot => {
          const version = updates.find(v => v.sourcePaths.includes(shot.path))
          return version ? { ...shot, path: version.latestPath, name: diskSource(version.latestPath).name } : shot
        })
      }
      if (!mounted.current) return
      const latest = useCanvasStore.getState().sceneEdits.find(e => e.scene === key)
      const replacements = new Map(updated.map((s,i) => [s.id, {from:imported[i].path, shot:s}]))
      const extra = (latest?.assembly?.shots ?? []).filter(s => s.kind === 'file').map(s => {
        const replacement = replacements.get(s.id)
        return replacement?.from === s.path ? replacement.shot : s
      })
      const nextShots = [...assembly.shots, ...extra]
      const old = latest?.assembly?.shots
      if (!old || old.length !== nextShots.length || nextShots.some((s,i) =>
        s.path !== old[i].path || s.id !== old[i].id || s.kind !== old[i].kind || s.name !== old[i].name)) {
        storeEdit({ order: [], hidden: [], ...latest, scene: key, anchor, assembly: { ...assembly, shots: nextShots } }, !initial)
      }
      setMessage(initial ? '' : 'Версии проверены')
    } catch (err) { if (mounted.current) setMessage(err instanceof Error ? err.message : String(err)) }
    finally { busyRef.current = false; if (mounted.current) setBusy(false) }
  }, [source, savedKey, storeEdit])
  useEffect(() => {
    mounted.current = true
    void refresh(true)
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
        delivery || picking || active.imageData || isTypingTarget(e)) return
      e.preventDefault();e.stopImmediatePropagation()
      if (stepping.current || busyRef.current || e.repeat) return
      stepping.current=true
      const current=active
      try {
        const path=await window.electronAPI!.projectAPI.stepMediaVersion(current.path,e.code==='ArrowUp'?'up':'down')
        if (!mounted.current) return
        if (!path) {setMessage('Соседней версии нет.');return}
        const latest = useCanvasStore.getState().sceneEdits.find(e => e.scene === sceneKey)
        if (!latest?.assembly) return
        setPlaying(false);setJump({shot:current.id,frame})
        storeEdit({...latest, assembly: {...latest.assembly, shots: latest.assembly.shots.map(s =>
          s.id === current.id && s.path === current.path ? {...s, path} : s)}})
        setMessage(diskSource(path).name)
      } catch (err) {if(mounted.current)setMessage(String(err))}
      finally {stepping.current=false}
    }
    window.addEventListener('keydown',step,true)
    return ()=>window.removeEventListener('keydown',step,true)
  },[active,frame,delivery,picking,sceneKey,storeEdit])
  function updateDrawings(drawings:FrameDrawing[]) {
    if (sceneKey) storeEdit({scene:sceneKey,order:[],hidden:[],...edit,drawings})
  }
  function openSend(only?:string) {
    if (!scene) return
    setPlaying(false)
    const scope=shots.filter(s=>s.kind !== 'file' && (!only || s.id===only))
    setDelivery({scene:scene.name,shots:scope,drawings:(edit?.drawings ?? []).filter(m=>scope.some(s=>s.id===m.shot))})
  }
  async function exportScene(kind: ExportKind) {
    if (!scene || !shots.length || exportId.current) return
    const id = crypto.randomUUID()
    exportId.current = id
    setPlaying(false); setExporting(true); setExportStatus('Выберите файл…')
    try {
      const exportShots = await Promise.all(shots.map(async shot => shot.imageData ?
        { ...shot, path: await window.electronAPI!.projectAPI.montageImagePath(shot.imageData), imageData: undefined } : shot))
      const path = await window.electronAPI!.projectAPI.exportScene(kind, {
        scene: scene.name, shots: exportShots, drawings: showInk ? edit?.drawings ?? [] : []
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
    storeEdit(next)
  }
  function move(id: string, before?: string) {
    if (!shots.some(s => s.id === id) || id === before) return
    const order = shots.map(s => s.id).filter(value => value !== id)
    const at = before ? order.indexOf(before) : -1
    order.splice(at < 0 ? order.length : at, 0, id)
    if (order.some((value, i) => value !== shots[i].id)) changeOrder(order, [...hidden])
  }
  function addShots(incoming: SceneShot[], before?: string) {
    const current = useCanvasStore.getState().sceneEdits.find(e => e.scene === sceneKey)
    if (!mounted.current || !current?.assembly || !incoming.length) return
    const order = orderedShots(current.assembly.shots, current).map(s => s.id)
    const at = before ? order.indexOf(before) : -1
    order.splice(at < 0 ? order.length : at, 0, ...incoming.map(s => s.id))
    storeEdit({ ...current, order, assembly: {...current.assembly, shots: [...current.assembly.shots, ...incoming]} })
    setActiveId(incoming[0].id); setPlaying(false); setSelectedMark(undefined); setFrame(1)
  }
  function addFiles(paths: string[], before?: string) {
    const media = paths.filter(isMediaFilePath)
    if (media.length) addShots(media.map(fileShot), before)
    if (paths.length !== media.length) setMessage('Добавлены только поддерживаемые видео и изображения.')
  }
  async function addCanvas(ids: string[], before?: string) {
    try {
      const items = useCanvasStore.getState().items
      const incoming = await Promise.all(ids.map(async id => {
        const item = items.find(i => i.id === id)
        return item ? boardShot(item) : null
      }))
      addShots(incoming.filter((s): s is SceneShot => !!s), before)
      if (mounted.current) setPicking(false)
    } catch (err) { setMessage(String(err)); setPicking(false) }
  }
  useEffect(() => {
    function command(action: string) {
      if (!edit || delivery || picking || busyRef.current) return
      if (action === 'delete' && active) {
        setPlaying(false); setSelectedMark(undefined)
        setActiveId(shots[index + 1]?.id ?? shots[index - 1]?.id ?? '')
        changeOrder(shots.filter(s => s.id !== active.id).map(s => s.id), [...hidden, active.id])
      }
      if (action === 'undo' || action === 'redo') {
        const {past, future} = history.current
        const next = (action === 'undo' ? past : future).pop()
        if (next) { (action === 'undo' ? future : past).push(edit); saveEdit(next); setPlaying(false) }
      }
    }
    function keys(e: KeyboardEvent) {
      if (isTypingTarget(e) || e.altKey || delivery || picking) return
      const mod = e.ctrlKey || e.metaKey
      const action = mod && e.code === 'KeyZ' ? (e.shiftKey ? 'redo' : 'undo') :
        !mod && !e.shiftKey && e.code === 'Delete' ? 'delete' : ''
      if (action) { e.preventDefault(); e.stopImmediatePropagation(); if (!e.repeat) command(action) }
      if (mod && !e.shiftKey && e.code === 'KeyS') {
        e.preventDefault(); e.stopImmediatePropagation()
        window.dispatchEvent(new CustomEvent('project-menu-action', {detail:{action:'save'}}))
      }
    }
    function menu(e: Event) {
      const action = (e as CustomEvent).detail.command
      e.stopImmediatePropagation()
      const field = document.activeElement as HTMLElement | null
      if (field?.matches('input, textarea, [contenteditable=true]')) {
        document.execCommand(action === 'select-all' ? 'selectAll' : action)
      } else command(action)
    }
    window.addEventListener('keydown', keys, true)
    window.addEventListener('app-edit-command', menu, true)
    return () => { window.removeEventListener('keydown', keys, true); window.removeEventListener('app-edit-command', menu, true) }
  })
  return <>
    <div className="review-scene-summary">
      <strong>{scene?.name}</strong>{scene && <span>{shots.length} шот.</span>}
      <span className="review-scan-state" role="status">{busy ? 'Проверяю папки сцены…' : message}</span>
      <button type="button" disabled={busy} onClick={() => void refresh()}>Обновить · F5</button>
    </div>
    {picking && <MontageCanvasImport add={(ids,before) => void addCanvas(ids,before)} cancel={() => setPicking(false)}/>}
    {active && !picking && <>
      <div className="review-current"><strong>{active.name}</strong><span title={active.path}>{diskSource(active.path).name}</span></div>
      <ReviewPlayer key={active.id + active.path} a={active.imageData ? {type:"image", name:active.name, url:active.imageData} : diskSource(active.path)} ink={{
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
        initialView={edit?.view} onView={(zoom,scroll) => {timelineView.current={zoom,scroll}}}
        videoFirst={!!edit?.videoFirst} flipTracks={() => { if (edit) storeEdit({...edit, videoFirst:!edit.videoFirst}) }}
        addFiles={addFiles} pickDisk={async () => { try { addFiles(await window.electronAPI!.projectAPI.pickMontageFiles()) } catch (err) { setMessage(String(err)) } }}
        pickBoard={() => {setPlaying(false);setPicking(true)}} picking={picking} busy={busy}
        toggle={()=>setShowInk(v=>!v)} move={move} send={s=>openSend(s.id)}
        selected={edit?.drawings?.find(m=>m.shot===selectedMark?.shot && m.frame===selectedMark?.frame)}
        jump={(shot,at,mark)=>{setActiveId(shot);setFrame(at);setPlaying(false);setJump({shot,frame:at});setSelectedMark(mark);if(mark)setShowInk(true)}}
        change={(old,next)=>updateDrawings((edit?.drawings ?? []).flatMap(m=>m===old?(next?[next]:[]):[m]))}/>
      {delivery && <SendReview directory={scene.directory} scene={delivery} close={()=>setDelivery(undefined)}/>}

      <div className="review-export-tools">
        <button data-export="pdf" disabled={busy || exporting || !shots.length} onClick={() => void exportScene('pdf')}>Раскадровка PDF…</button>
        <button data-export="mirada" disabled={busy || exporting || !shots.length} onClick={() => void exportScene('mirada')}>Открыть в Mirada…</button>
        <button data-export="movie" disabled={busy || exporting || !shots.length} onClick={()=>void exportScene('movie')}>MP4…</button>
        <button data-send-all disabled={busy || exporting || !scene.directory || !shots.some(s=>s.kind !== 'file' && edit?.drawings?.some(m=>m.shot===s.id))} onClick={()=>openSend()}>Отправить все комментарии…</button>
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

type Session = { mode: 'scene'; path: string; savedKey?: string } | { mode: 'compare'; sources: ReviewSource[] } | { mode: 'message'; text: string }
export function SceneReview({ blocked }: { blocked: boolean }) {
  const [session, setSession] = useState<Session | null>(null)
  const dialog = useRef<HTMLDialogElement>(null)
  const [picking,setPicking] = useState(false)
  const close = useCallback(() => {setPicking(false);setSession(null)}, [])
  useLayoutEffect(() => {
    const el = dialog.current
    if (!session || !el) return
    if (el.open) el.close()
    if (picking) el.show()
    else el.showModal()
  }, [session,picking])
  useEffect(() => {
    const open = (mode: string, anchor?: string) => {
      const state = useCanvasStore.getState()
      if (blocked || session || state.imageEditModeId || usePreloadStore.getState().open ||
        document.querySelector('[aria-modal="true"], [data-previewv-modal="true"], dialog[open]')) return
      if (mode === 'saved' || mode === 'new') {
        const saved = state.sceneEdits.find(e => e.scene === (anchor || 'project-montage'))
        setSession({mode:'scene',path:saved?.anchor || '',savedKey:saved?.scene}); return
      }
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
    className={'scene-review' + (picking ? ' picking-board' : '')} onCancel={e => { if(e.target===e.currentTarget){e.preventDefault();close()} }}>
    <header><h2>{title}</h2><button aria-label="Закрыть" type="button" autoFocus onClick={close}>Закрыть · Esc</button></header>
    {session.mode === 'scene' ? <MontagePanel source={session.path} savedKey={session.savedKey} picking={picking} setPicking={setPicking} /> : session.mode === 'compare'
      ? <ComparePanel sources={session.sources} /> : <p role="status" className="review-status">{session.text}</p>}
  </dialog>
}
