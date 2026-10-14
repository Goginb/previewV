import React, { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useCanvasStore } from '../store/canvasStore'
import { briefDisplayText, cerebroBriefUrl, type CerebroBrief } from '../utils/cerebroBrief'
import { isTypingTarget } from '../utils/keyboard'

interface HoverBrief { id: string; brief: CerebroBrief; x: number; y: number }
/** One set of listeners for the entire board; hovering never calls Cerebro. */
export const PrmBriefPopup: React.FC = () => {
  const items = useCanvasStore(s => s.items)
  const briefMap = useMemo(() => new Map(items.flatMap(item =>
    (item.type === 'video' || item.type === 'image') && item.cerebroBrief ? [[item.id, item.cerebroBrief] as const] : [])), [items])
  const mapRef = useRef(briefMap)
  mapRef.current = briefMap
  const [hover, setHover] = useState<HoverBrief | null>(null)
  const popupRef = useRef<HTMLDivElement>(null)
  const [position, setPosition] = useState({ left: 0, top: 0 })

  useEffect(() => {
    let pointer = { x: -1, y: -1 }
    let buttons = 0
    let leaveTimer: ReturnType<typeof setTimeout> | undefined
    const cancelLeave = () => { if (leaveTimer) clearTimeout(leaveTimer); leaveTimer = undefined }
    const hide = () => { cancelLeave(); setHover(null) }
    const show = (target: EventTarget | null, shift: boolean) => {
      if (!shift) { hide(); return }
      const el = target instanceof Element ? target : null
      if (el?.closest('[data-prm-brief-popup]')) { cancelLeave(); return }
      if (buttons || document.querySelector('[aria-modal="true"]')) { hide(); return }
      const id = el?.closest('[data-item-id]')?.getAttribute('data-item-id')
      const brief = id ? mapRef.current.get(id) : undefined
      if (!id || !brief) {
        if (!leaveTimer) leaveTimer = setTimeout(hide, 180)
        return
      }
      cancelLeave()
      setHover(previous => previous?.id === id && previous.brief === brief ? previous : { id, brief, ...pointer })
    }
    const move = (event: PointerEvent) => {
      pointer = { x: event.clientX, y: event.clientY }; buttons = event.buttons
      show(event.target, event.shiftKey)
    }
    const keyDown = (event: KeyboardEvent) => {
      if (event.key === 'Shift' && !isTypingTarget(event)) show(document.elementFromPoint(pointer.x, pointer.y), true)
    }
    const keyUp = (event: KeyboardEvent) => { if (!event.shiftKey || event.key === 'Shift') hide() }
    const down = (event: PointerEvent) => {
      if ((event.target as Element)?.closest?.('[data-prm-brief-popup]')) return
      buttons = event.buttons; hide()
    }
    const up = (event: PointerEvent) => { buttons = event.buttons }
    const leave = (event: PointerEvent) => { if (!event.relatedTarget) { pointer = { x: -1, y: -1 }; hide() } }
    const blur = () => { buttons = 0; pointer = { x: -1, y: -1 }; hide() }
    window.addEventListener('pointermove', move, true)
    window.addEventListener('keydown', keyDown, true)
    window.addEventListener('keyup', keyUp, true)
    window.addEventListener('pointerdown', down, true)
    window.addEventListener('pointerup', up, true)
    window.addEventListener('pointerout', leave, true)
    window.addEventListener('blur', blur)
    window.addEventListener('resize', hide)
    return () => {
      cancelLeave()
      window.removeEventListener('pointermove', move, true)
      window.removeEventListener('keydown', keyDown, true)
      window.removeEventListener('keyup', keyUp, true)
      window.removeEventListener('pointerdown', down, true)
      window.removeEventListener('pointerup', up, true)
      window.removeEventListener('pointerout', leave, true)
      window.removeEventListener('blur', blur)
      window.removeEventListener('resize', hide)
    }
  }, [])
  useEffect(() => {
    if (hover && !briefMap.has(hover.id)) setHover(null)
  }, [briefMap, hover])
  useEffect(() => {
    if (!hover || !popupRef.current) return
    const r = popupRef.current.getBoundingClientRect()
    const left = hover.x + 18 + r.width <= window.innerWidth - 12 ? hover.x + 18 : hover.x - r.width - 18
    const top = hover.y + 18 + r.height <= window.innerHeight - 12 ? hover.y + 18 : hover.y - r.height - 18
    setPosition({ left: Math.max(12, Math.min(left, window.innerWidth - r.width - 12)), top: Math.max(12, Math.min(top, window.innerHeight - r.height - 12)) })
  }, [hover])
  if (!hover) return null
  const url = cerebroBriefUrl(hover.brief)
  return createPortal(
    <div ref={popupRef} data-prm-brief-popup role="dialog" aria-label={'ТЗ: ' + hover.brief.shot}
      className="fixed z-[6500] rounded-xl border shadow-2xl text-themeText-100"
      style={{ ...position, width: 'min(460px, calc(100vw - 24px))', maxHeight: 'min(480px, calc(100vh - 24px))', background: 'var(--menu-bg)', borderColor: 'var(--menu-border)', display: 'flex', flexDirection: 'column' }}
      onPointerDown={e => e.stopPropagation()} onMouseDown={e => e.stopPropagation()} onDoubleClick={e => e.stopPropagation()}
      onWheel={e => e.stopPropagation()} onContextMenu={e => e.stopPropagation()}>
      <div className="px-4 pt-3 pb-2 border-b border-[var(--theme-divider)]">
        <div className="text-sm font-semibold">ТЗ · {hover.brief.shot}</div>
        <div className="text-[11px] text-themeText-400">Из Cerebro · загружено при импорте ПРМ</div>
      </div>
      <div data-prm-brief-text className="px-4 py-3 text-sm overflow-y-auto select-text" style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', lineHeight: 1.5 }}>{briefDisplayText(hover.brief)}</div>
      {url && <button className="self-start mx-4 mb-3 text-xs underline text-teal-400 hover:text-teal-300" type="button"
        onClick={() => { void window.electronAPI?.windowAPI?.openExternalLink(url) }}>Открыть задачу в Cerebro</button>}
    </div>, document.body,
  )
}
