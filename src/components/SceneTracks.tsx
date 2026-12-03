import React, { useEffect, useRef, useState } from 'react'
import type { FrameDrawing } from '../utils/sceneDrawings'
import type { SceneShot } from '../utils/sceneReview'
import { isVideoFilePath } from '../utils/mediaFileExtensions'
import { mapConcurrent } from '../utils/mapConcurrent'

interface Props {
  shots: SceneShot[]; marks: FrameDrawing[]; active?: SceneShot; frame: number
  selected?: FrameDrawing; visible: boolean; toggle():void
  jump(shot:string,frame:number,mark?:FrameDrawing):void; move(id:string,to:string):void
  change(mark:FrameDrawing,next:FrameDrawing|null):void; send(shot:SceneShot):void
}
function stamp(seconds:number) {
  return Math.floor(seconds/60)+':'+String(Math.floor(seconds)%60).padStart(2,'0')
}
export function SceneTracks({shots,marks,active,frame,selected,visible,toggle,jump,move,change,send}:Props) {
  const [media,setMedia]=useState<Record<string,{count:number;duration:number}>>({})
  const [zoom,setZoom]=useState(65)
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
    void mapConcurrent(JSON.parse(paths) as string[],3,async path=>{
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
  return <section className="cut-timeline" aria-label="Монтажные дорожки">
    <div className="cut-tools"><h3>Монтаж</h3>
      <label className="review-drawing-track"><input type="checkbox" checked={visible} onChange={toggle}/> Рисунки</label>
      <label>Масштаб <input type="range" aria-label="Масштаб дорожек" min={10} max={140} value={zoom} onChange={e=>setZoom(+e.target.value)}/></label>
    </div>
    <div className="cut-scroll"><div className="cut-rows">
      <div className="cut-labels"><small>Время</small><span>Рисунки</span><b>V1</b></div>
      {shots.map(shot=>{
        const meta=media[shot.path], duration=meta?.duration ?? 2, count=meta?.count ?? 1
        const start=elapsed;elapsed+=duration
        const focused=shot.id===active?.id
        const local=(e:React.MouseEvent<HTMLElement>)=>{
          const r=e.currentTarget.getBoundingClientRect()
          return e.detail===0 ? 1 : Math.max(1,Math.min(count,Math.floor((e.clientX-r.left)/r.width*count)+1))
        }
        return <div key={shot.id} className={'cut-column'+(focused?' current':'')} style={{width:Math.max(4,duration*zoom)}}>
          <button className="cut-ruler" title="Перейти к кадру" onClick={e=>jump(shot.id,local(e))}>{stamp(start)}</button>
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
            onDragOver={e=>e.preventDefault()} onDrop={e=>{e.preventDefault();move(e.dataTransfer.getData('text/previewv-shot'),shot.id)}}>
            <b>{shot.name}</b><small>{shot.kind==='prm'?'ПРМ':'Дейлик'}</small></button>
          {focused && <i className="cut-head" style={{left:(Math.min(count,frame)-1)/count*100+'%'}}/>}
        </div>
      })}
    </div></div>
    {menu && <div className="cut-context" role="menu" aria-label={menu.name}><b>{menu.name}</b>
      <button role="menuitem" disabled={!marks.some(m=>m.shot===menu.id)} onClick={()=>{send(menu);setMenu(undefined)}}>Отправить комментарии в шот…</button>
      <button aria-label="Закрыть меню шота" onClick={()=>setMenu(undefined)}>×</button></div>}
    {selected && selectedShot && <div className="cut-inspector"><b>{selectedShot.name} · кадр {selected.frame}</b>
      <label>До кадра <input aria-label="Конец диапазона" type="number" key={selected.shot+'/'+selected.frame+'/'+(selected.endFrame ?? selected.frame)}
        min={selected.frame} max={maxFrame || undefined} defaultValue={selected.endFrame ?? selected.frame} onBlur={e=>{
          const value=Math.min(maxFrame || Infinity,Math.max(selected.frame,Math.round(+e.target.value)))
          if (Number.isSafeInteger(value)) {e.target.value=String(value);change(selected,{...selected,endFrame:value})}
        }} onKeyDown={e=>{if(e.key==='Enter')e.currentTarget.blur()}}/></label>
      <button title="Удалить пометку" aria-label="Удалить пометку" onClick={()=>change(selected,null)}>×</button>
      <textarea rows={2} aria-label="Комментарий к пометке" placeholder="Комментарий к пометке…" value={selected.comment ?? ''}
        onChange={e=>change(selected,{...selected,comment:e.target.value})}/></div>}
  </section>
}
