import React, { useEffect, useRef } from 'react'
import type { FrameDrawing } from '../utils/sceneDrawings'
import type { SceneShot } from '../utils/sceneReview'
import { useVideoFrameInfo } from '../hooks/useVideoFrameInfo'
import { localPathToMediaUrl } from '../utils/projectSerializer'
import { isVideoFilePath } from '../utils/mediaFileExtensions'

export interface MontageComment { shot: SceneShot; mark: FrameDrawing }

export type MarkEditor = {shot:string; frame:number; part:'new'|'text'|'ink'}

export function MontageComments({ entries, selected, editor, select, edit, finish, change }: {
  entries: MontageComment[]; selected?: FrameDrawing; editor?: MarkEditor
  select(mark: FrameDrawing): void
  edit(mark: FrameDrawing, part:'text'|'ink'): void
  finish():void
  change(mark: FrameDrawing, next: FrameDrawing | null): void
}) {
  const row = useRef<HTMLDivElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const path = entries.find(entry => entry.mark === selected)?.shot.path
  const info = useVideoFrameInfo(path ? localPathToMediaUrl(path) : '', !!path && isVideoFilePath(path))
  useEffect(() => {
    if (!row.current || !list.current) return
    const box = list.current.getBoundingClientRect(), item = row.current.getBoundingClientRect()
    if (item.top < box.top) list.current.scrollTop += item.top - box.top
    else if (item.bottom > box.bottom) list.current.scrollTop += item.bottom - box.bottom
  }, [selected?.shot, selected?.frame, editor?.part])
  return <aside className="montage-comments" aria-label="Комментарии монтажа">
    <h3>Комментарии <span>{entries.length}</span></h3>
    <div className="montage-comment-list" ref={list}>
      {!entries.length && <p>Пока нет пометок</p>}
      {entries.map(({shot,mark}) => {
        const current = selected === mark
        const part = current && editor?.shot===shot.id && editor.frame===mark.frame ? editor.part : undefined
        const writing = part==='new' || part==='text'
        return <div className="montage-comment-card" key={shot.id+'/'+mark.frame} ref={current ? row : undefined}>
          <button type="button" className="comment-jump" aria-pressed={current} data-comment-shot={shot.id} data-comment-frame={mark.frame} onClick={() => select(mark)}>
            <small>{shot.name} · кадр {mark.frame}{(mark.endFrame ?? mark.frame) > mark.frame ? '–'+mark.endFrame : ''}</small>
            {!writing && <span>{mark.comment?.trim() || 'Рисунок без текста'}</span>}
          </button>
          {writing && <textarea rows={3} aria-label="Комментарий к пометке" placeholder="Комментарий к пометке…"
            autoFocus={part==='text'} value={mark.comment ?? ''}
            onBlur={e=>{if (!mark.strokes.length && !e.currentTarget.value.trim()) change(mark,null)}} onChange={e=>change(mark,{...mark,comment:e.target.value})}
            onKeyDown={e=>{
              if (e.key==='Enter' && !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey && !e.nativeEvent.isComposing) {
                e.preventDefault(); e.stopPropagation(); finish()
              }
            }}/>}
          <div className="comment-actions">
            {part ? <button type="button" onClick={finish} title="Сохранить · Enter" aria-label="Сохранить пометку">✓ Готово</button> : <>
              <button type="button" aria-label="Редактировать текст" title="Редактировать текст" onClick={()=>edit(mark,'text')}>Текст</button>
              <button type="button" aria-label="Редактировать рисунок" title="Редактировать рисунок" onClick={()=>edit(mark,'ink')}>Рисунок</button>
            </>}
          </div>
        </div>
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
    </div>}
  </aside>
}
