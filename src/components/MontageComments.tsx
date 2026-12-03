import React, { useEffect, useRef } from 'react'
import type { FrameDrawing } from '../utils/sceneDrawings'
import type { SceneShot } from '../utils/sceneReview'
import { useVideoFrameInfo } from '../hooks/useVideoFrameInfo'
import { localPathToMediaUrl } from '../utils/projectSerializer'
import { isVideoFilePath } from '../utils/mediaFileExtensions'

export interface MontageComment { shot: SceneShot; mark: FrameDrawing }

export function MontageComments({ entries, selected, select, change }: {
  entries: MontageComment[]; selected?: FrameDrawing
  select(mark: FrameDrawing): void
  change(mark: FrameDrawing, next: FrameDrawing | null): void
}) {
  const row = useRef<HTMLButtonElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const path = entries.find(entry => entry.mark === selected)?.shot.path
  const info = useVideoFrameInfo(path ? localPathToMediaUrl(path) : '', !!path && isVideoFilePath(path))
  useEffect(() => {
    if (!row.current || !list.current) return
    const box = list.current.getBoundingClientRect(), item = row.current.getBoundingClientRect()
    if (item.top < box.top) list.current.scrollTop += item.top - box.top
    else if (item.bottom > box.bottom) list.current.scrollTop += item.bottom - box.bottom
  }, [selected?.shot, selected?.frame])
  return <aside className="montage-comments" aria-label="Комментарии монтажа">
    <h3>Комментарии <span>{entries.length}</span></h3>
    <div className="montage-comment-list" ref={list}>
      {!entries.length && <p>Пока нет пометок</p>}
      {entries.map(({shot,mark}) => {
        const current = selected === mark
        return <button type="button" key={shot.id+'/'+mark.frame} ref={current ? row : undefined}
          aria-pressed={current} data-comment-shot={shot.id} data-comment-frame={mark.frame} onClick={() => select(mark)}>
          <small>{shot.name} · кадр {mark.frame}{(mark.endFrame ?? mark.frame) > mark.frame ? '–'+mark.endFrame : ''}</small>
          <span>{mark.comment?.trim() || 'Рисунок без текста'}</span>
        </button>
      })}
    </div>
    {selected && <div className="cut-inspector">
      <label>До кадра <input aria-label="Конец диапазона" type="number" key={selected.shot+'/'+selected.frame+'/'+selected.endFrame}
        min={selected.frame} max={info?.frameCount ?? (path && !isVideoFilePath(path) ? 1 : undefined)}
        defaultValue={selected.endFrame ?? selected.frame} onBlur={e=>{
          const upper = e.currentTarget.max ? Number(e.currentTarget.max) : Infinity
          const end = Math.max(selected.frame, Math.min(upper, Math.round(e.currentTarget.valueAsNumber)))
          if (!Number.isFinite(end)) {e.currentTarget.value=String(selected.endFrame ?? selected.frame); return}
          e.currentTarget.value=String(end)
          if (end !== (selected.endFrame ?? selected.frame)) change(selected,{...selected,endFrame:end})
        }} onKeyDown={e=>{if(e.key==='Enter')e.currentTarget.blur()}}/></label>
      <button title="Удалить пометку" aria-label="Удалить пометку" onClick={()=>change(selected,null)}>×</button>
      <textarea rows={3} aria-label="Комментарий к пометке" placeholder="Комментарий к пометке…" value={selected.comment ?? ''}
        onChange={e=>change(selected,{...selected,comment:e.target.value})}/>
    </div>}
  </aside>
}
