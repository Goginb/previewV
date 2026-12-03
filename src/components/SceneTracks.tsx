import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { FrameDrawing } from '../utils/sceneDrawings'
import type { MontageView, SceneShot } from '../utils/sceneReview'
import { isVideoFilePath } from '../utils/mediaFileExtensions'
import { mapConcurrent } from '../utils/mapConcurrent'

interface Props {
  shots: SceneShot[]; marks: FrameDrawing[]; active?: SceneShot; frame: number
  selected?: FrameDrawing; visible: boolean; toggle():void
  addFiles(paths: string[], before?: string): void; pickDisk(): void; pickBoard(): void; picking: boolean; busy: boolean
  initialView?: MontageView; onView(zoom:number,scroll:number):void
  videoFirst: boolean; flipTracks(): void
  jump(shot:string,frame:number,mark?:FrameDrawing):void; move(id:string,to?:string):void
  change(mark:FrameDrawing,next:FrameDrawing|null):void; send(shot:SceneShot):void
}
function stamp(seconds:number) {
  return Math.floor(seconds/60)+':'+String(Math.floor(seconds)%60).padStart(2,'0')
}
export function SceneTracks({shots,marks,active,frame,selected,visible,toggle,jump,move,change,send,addFiles,pickDisk,pickBoard,picking,busy,videoFirst,flipTracks,initialView,onView}:Props) {
  const [media,setMedia]=useState<Record<string,{count:number;duration:number}>>({})
  const [zoom,setZoom]=useState(initialView?.zoom ?? 65)
  const viewport = useRef<HTMLDivElement>(null)
  const initialScroll = useRef(initialView?.scroll ?? 0)
  useLayoutEffect(() => { if (viewport.current) viewport.current.scrollLeft = initialScroll.current }, [])
  const gesture = useRef<{pointer: number; mode: 'seek' | 'pan'; x: number; left: number}>()
  const zoomAnchor = useRef<{x: number; old: number; left: number}>()
  const [dropAt, setDropAt] = useState<string>()
  useEffect(() => {
    const el = viewport.current
    if (!el) return
    function wheel(e: WheelEvent) {
      if (!e.ctrlKey || !e.altKey || !e.deltaY || !el) return
      e.preventDefault(); e.stopPropagation()
      const x = e.clientX - el.getBoundingClientRect().left - (el.querySelector('.cut-labels')?.clientWidth ?? 0)
      zoomAnchor.current = {x, old: zoom, left: el.scrollLeft}
      setZoom(Math.max(10, Math.min(350, Math.round(zoom * (e.deltaY < 0 ? 1.2 : 1/1.2)))))
    }
    el.addEventListener('wheel', wheel, {passive:false})
    return () => el.removeEventListener('wheel', wheel)
  }, [zoom])
  useLayoutEffect(() => {
    const anchor = zoomAnchor.current
    if (anchor && viewport.current) viewport.current.scrollLeft = (anchor.left + anchor.x) * zoom / anchor.old - anchor.x
    zoomAnchor.current = undefined
    if (viewport.current) onView(zoom,viewport.current.scrollLeft)
  }, [zoom])
  function seekAt(clientX: number) {
    const columns = viewport.current?.querySelectorAll<HTMLElement>('[data-column]')
    if (!columns?.length) return
    let lo = 0, hi = columns.length - 1
    while (lo < hi) {
      const mid = (lo + hi) >>> 1
      if (clientX < columns[mid].getBoundingClientRect().right) hi = mid
      else lo = mid + 1
    }
    const col = columns[lo], bounds = col.getBoundingClientRect()
    const shot = shots[lo], count = media[shot.path]?.count || 1
    const at = Math.max(1, Math.min(count, 1 + Math.floor((clientX - bounds.left) * count / bounds.width)))
    jump(shot.id, at)
  }
  function startGesture(e: React.PointerEvent<HTMLDivElement>) {
    const target = e.target as HTMLElement
    const pan = e.button === 1
    if (!pan && (e.button !== 0 || !target.closest('.cut-ruler,.cut-handle'))) return
    e.preventDefault()
    gesture.current = {pointer:e.pointerId, mode:pan?'pan':'seek', x:e.clientX, left:e.currentTarget.scrollLeft}
    e.currentTarget.setPointerCapture(e.pointerId)
    if (!pan) seekAt(e.clientX)
  }
  function dragGesture(e: React.PointerEvent<HTMLDivElement>) {
    const g = gesture.current
    if (!g || g.pointer !== e.pointerId) return
    const el = e.currentTarget
    if (g.mode === 'pan') el.scrollLeft = g.left - (e.clientX - g.x)
    else {
      const rect = el.getBoundingClientRect(), left = rect.left + (el.querySelector('.cut-labels')?.clientWidth ?? 0)
      if (e.clientX < left || e.clientX > rect.right) el.scrollLeft += e.clientX < left ? e.clientX-left : e.clientX-rect.right
      seekAt(Math.max(left, Math.min(rect.right, e.clientX)))
    }
  }
  function beforeAt(e: React.DragEvent): string | undefined {
    const column = (e.target as HTMLElement).closest<HTMLElement>('[data-column]')
    if (!column) return undefined
    const rect = column.getBoundingClientRect()
    return e.clientX < rect.left + rect.width/2 ? column.dataset.column : (column.nextElementSibling as HTMLElement | null)?.dataset.column
  }
  const [menu,setMenu]=useState<SceneShot>()
  const [preview,setPreview]=useState<{mark:FrameDrawing;end:number}>()
  const drag=useRef<{x:number;start:number;count:number;width:number;mark:FrameDrawing;end:number;id:number}>()
  const commit=useRef(change)
  commit.current=change
  useEffect(()=>{
    function update(e:PointerEvent) {
      const d=drag.current
      if(!d || d.id!==e.pointerId) return
      d.end=Math.max(d.mark.frame,Math.min(d.count,d.start+Math.round((e.clientX-d.x)/d.width*d.count)))
      setPreview({mark:d.mark,end:d.end})
    }
    function finish(e:PointerEvent) {
      const d=drag.current
      if (!d || d.id!==e.pointerId) return
      if (e.type==='pointerup') {
        update(e)
        if (d.end!==(d.mark.endFrame ?? d.mark.frame)) commit.current(d.mark,{...d.mark,endFrame:d.end})
      }
      drag.current=undefined;setPreview(undefined)
    }
    window.addEventListener('pointermove',update,true)
    window.addEventListener('pointerup',finish,true)
    window.addEventListener('pointercancel',finish,true)
    return ()=>{window.removeEventListener('pointermove',update,true);window.removeEventListener('pointerup',finish,true);window.removeEventListener('pointercancel',finish,true)}
  },[])
  const paths=JSON.stringify(shots.map(s=>s.path).sort())
  useEffect(()=>{
    let live=true
    void mapConcurrent([...new Set(JSON.parse(paths) as string[])],3,async path=>{
      if (!live) return
      const info=isVideoFilePath(path) ? await window.electronAPI?.projectAPI.getVideoFrameInfo(path).catch(()=>null) : {frameCount:1,duration:2}
      if (live && info) setMedia(old=>({...old,[path]:{count:info.frameCount,duration:info.duration}}))
    })
    return ()=>{live=false}
  },[paths])
  useEffect(()=>{setMenu(undefined)},[paths])
  let elapsed=0
  const selectedShot=shots.find(s=>s.id===selected?.shot)
  const maxFrame=selectedShot && media[selectedShot.path]?.count
  return <section className={'cut-timeline'+(videoFirst?' video-first':'')} aria-label="Монтажные дорожки">
    <div className="cut-tools"><h3>Монтаж</h3>
      <label className="review-drawing-track"><input type="checkbox" checked={visible} onChange={toggle}/> Рисунки</label>
      {!picking && <><button data-import-disk disabled={busy} onClick={pickDisk}>С диска…</button>
        <button data-import-board disabled={busy} onClick={pickBoard}>С холста…</button></>}
      <label title="Ctrl+Alt+колесо">Масштаб <input type="range" aria-label="Масштаб дорожек" min={10} max={350} value={zoom} onChange={e=>setZoom(+e.target.value)}/></label>
    </div>
    <div ref={viewport} className="cut-scroll" onScroll={e=>onView(zoom,e.currentTarget.scrollLeft)} onPointerDown={startGesture} onPointerMove={dragGesture}
      onLostPointerCapture={() => {gesture.current=undefined}}
      onPointerUp={e => { if (gesture.current?.pointer === e.pointerId) { dragGesture(e); gesture.current=undefined } }}
      onDragOver={e => {
        const types = e.dataTransfer.types
        if (busy || (!types.includes('Files') && !types.includes('text/previewv-shot'))) return
        e.preventDefault(); setDropAt(beforeAt(e) ?? 'end')
      }} onDragLeave={e => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setDropAt(undefined) }}
      onDragEnd={() => setDropAt(undefined)} onDrop={e => {
        e.preventDefault(); setDropAt(undefined)
        if (busy) return
        const before = beforeAt(e), id = e.dataTransfer.getData('text/previewv-shot')
        if (id) move(id, before)
        else addFiles(Array.from(e.dataTransfer.files, f => (f as File & {path?:string}).path || ''), before)
      }}>
      <div className={'cut-rows'+(dropAt==='end'?' drop-end':'')}>
      <div className="cut-labels"><small>Время</small>{['Рисунки','V1'].map((lane, i) =>
        <span key={lane} className={i?'video-label':'ink-label'} draggable title="Перетащить дорожку"
          onDragStart={e=>{e.dataTransfer.setData('text/previewv-lane',lane);e.dataTransfer.effectAllowed='move'}}
          onDragOver={e=>{if(e.dataTransfer.types.includes('text/previewv-lane'))e.preventDefault()}}
          onDrop={e=>{const from=e.dataTransfer.getData('text/previewv-lane');if(from){e.preventDefault();e.stopPropagation();if(from!==lane)flipTracks()}}}>{lane}</span>)}</div>
      {shots.map(shot=>{
        const meta=media[shot.path], duration=meta?.duration ?? 2, count=meta?.count ?? 1
        const start=elapsed;elapsed+=duration
        const focused=shot.id===active?.id
        return <div key={shot.id} data-column={shot.id} className={'cut-column'+(focused?' current':'')+(dropAt===shot.id?' drop-before':'')} style={{width:Math.max(4,duration*zoom)}}>
          <button className="cut-ruler" title="Перейти к кадру" onClick={e=>{if(e.detail===0)jump(shot.id,1)}}>{stamp(start)}</button>
          <div className="cut-notes">{marks.filter(m=>m.shot===shot.id).map(mark=>{
            const end=preview?.mark===mark ? preview.end : mark.endFrame ?? mark.frame
            const range=end>mark.frame
            return <button data-mark={shot.id} key={mark.frame} className={'cut-mark'+(range?' range':'')+(selected===mark?' selected':'')}
              title={'Кадр '+mark.frame+(range?'–'+end:'')+(mark.comment?' · '+mark.comment:'')+' · Потяните вправо, чтобы задать диапазон'}
              style={{left:((mark.frame-1)/count*100)+'%',width:range?((end-mark.frame+1)/count*100)+'%':undefined}}
              onClick={e=>{if(e.detail===0)jump(shot.id,mark.frame,mark)}}
              onPointerDown={e=>{
                if (e.button!==0 || !meta) return
                e.preventDefault();jump(shot.id,mark.frame,mark)
                drag.current={x:e.clientX,start:end,count,width:e.currentTarget.parentElement!.clientWidth,mark,end,id:e.pointerId}
              }}/>
          })}</div>
          <button className="cut-clip" data-shot={shot.id} aria-pressed={focused} title={shot.path} draggable
            onClick={()=>{setMenu(undefined);jump(shot.id,1)}}
            onContextMenu={e=>{e.preventDefault();setMenu(shot)}}
            onDragStart={e=>{e.dataTransfer.setData('text/previewv-shot',shot.id);e.dataTransfer.effectAllowed='move'}}
            >
            <b>{shot.name}</b><small>{shot.kind==='prm'?'ПРМ':shot.kind==='file'?'Импорт':'Дейлик'}</small></button>
          {focused && <i className="cut-head" style={{left:(Math.min(count,frame)-1)/count*100+'%'}}><span className="cut-handle" title="Перемотка монтажа"/></i>}
        </div>
      })}
    </div></div>
    {menu && <div className="cut-context" role="menu" aria-label={menu.name}><b>{menu.name}</b>
      <button role="menuitem" disabled={menu.kind==='file' || !marks.some(m=>m.shot===menu.id)} onClick={()=>{send(menu);setMenu(undefined)}}>Отправить комментарии в шот…</button>
      <button aria-label="Закрыть меню шота" onClick={()=>setMenu(undefined)}>×</button></div>}
    {selected && selectedShot && <div className="cut-inspector"><b>{selectedShot.name} · кадр {selected.frame}</b>
      <label>До кадра <input aria-label="Конец диапазона" type="number" key={selected.shot+'/'+selected.frame+'/'+(selected.endFrame ?? selected.frame)}
        min={selected.frame} max={maxFrame || undefined} defaultValue={selected.endFrame ?? selected.frame} onBlur={e=>{
          const value=Math.min(maxFrame || Infinity,Math.max(selected.frame,Math.round(+e.target.value)))
          if (Number.isSafeInteger(value)) {
            e.target.value=String(value)
            if (value !== (selected.endFrame ?? selected.frame)) change(selected,{...selected,endFrame:value})
          }
        }} onKeyDown={e=>{if(e.key==='Enter')e.currentTarget.blur()}}/></label>
      <button title="Удалить пометку" aria-label="Удалить пометку" onClick={()=>change(selected,null)}>×</button>
      <textarea rows={2} aria-label="Комментарий к пометке" placeholder="Комментарий к пометке…" value={selected.comment ?? ''}
        onChange={e=>change(selected,{...selected,comment:e.target.value})}/></div>}
  </section>
}
