import React, { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Rnd } from 'react-rnd'
import { useCanvasStore } from '../store/canvasStore'
import { tileSelectionMode } from '../utils/tileSelection'
import { tileDomRegistry } from '../utils/tileDomRegistry'
import { collectLiveDragTargets } from '../utils/liveDragTargets'
import { createLiveDragPreview, trackDragPointer } from '../utils/liveDragPreview'
import { getNoteColor, getNoteFontFamilyCss, hexToRgba, mixHexTowardWhite } from '../utils/noteStyle'
import { splitNoteLinks } from '../utils/noteLinks'
import type { NoteItem } from '../types'

interface NoteTileProps {
  note: NoteItem
  scale: number
  isSelected: boolean
  isHidden?: boolean
  isFarZoomMode?: boolean
}

function areNoteTilePropsEqual(a: NoteTileProps, b: NoteTileProps): boolean {
  return (
    a.note === b.note &&
    a.scale === b.scale &&
    a.isSelected === b.isSelected &&
    (a.isHidden ?? false) === (b.isHidden ?? false) &&
    (a.isFarZoomMode ?? false) === (b.isFarZoomMode ?? false)
  )
}

const CLICK_SUPPRESS_AFTER_DRAG_MS = 180
export const NoteTile = memo(function NoteTile({ note, scale, isSelected, isHidden, isFarZoomMode }: NoteTileProps) {
  const updateItem = useCanvasStore((s) => s.updateItem)
  const updateItemsBatch = useCanvasStore((s) => s.updateItemsBatch)
  const selectOne    = useCanvasStore((s) => s.selectOne)
  const applySelection = useCanvasStore((s) => s.applySelection)
  const canvasLocked = useCanvasStore((s) => s.canvasLocked)
  const interactionLocked = canvasLocked || !!note.locked
  const [isEditing, setIsEditing] = useState(note.text === '' && !interactionLocked)
  const [linkError, setLinkError] = useState(false)
  const textParts = useMemo(() => splitNoteLinks(note.text), [note.text])
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const textViewRef = useRef<HTMLDivElement>(null)
  const bodyRef = useRef<HTMLDivElement>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  const dragOriginsRef = useRef<Map<string, { x: number; y: number }> | null>(null)
  const dragPreviewRef = useRef<ReturnType<typeof createLiveDragPreview> | null>(null)
  const dragPointerRef = useRef<ReturnType<typeof trackDragPointer> | null>(null)
  useEffect(() => () => { dragPreviewRef.current?.clear(); dragPointerRef.current?.clear() }, [])
  const suppressClickUntilRef = useRef(0)

  // Smooth resize: while dragging resize handles, update store throttled to rAF.
  const resizeRafRef = useRef<number>(0)
  const pendingResizeRef = useRef<null | { x: number; y: number; width: number; height: number }>(null)
  const resizeActiveRef = useRef(false)

  const scheduleResizeUpdate = useCallback(
    (next: { x: number; y: number; width: number; height: number }) => {
      if (!resizeActiveRef.current) return
      pendingResizeRef.current = next
      if (resizeRafRef.current) return
      resizeRafRef.current = requestAnimationFrame(() => {
        resizeRafRef.current = 0
        const p = pendingResizeRef.current
        pendingResizeRef.current = null
        if (!p) return
        updateItemsBatch(
          [{ id: note.id, updates: { x: p.x, y: p.y, width: p.width, height: p.height } }],
          { markDirty: false, recordHistory: false },
        )
      })
    },
    [note.id, updateItemsBatch],
  )

  const showNavigationPreview = !!isFarZoomMode
  const editing = isEditing && !showNavigationPreview
  const hasText = !!note.text.trim()

  // New empty notes and explicit editing both focus the plain-text editor.
  useEffect(() => {
    if (editing && !interactionLocked) {
      textareaRef.current?.focus()
    }
    if (interactionLocked) setIsEditing(false)
  }, [interactionLocked, editing])

  const noteColor = getNoteColor(note.color)
  const fontFamilyCss = getNoteFontFamilyCss(note.fontFamily)
  const noteTextColor = hexToRgba(mixHexTowardWhite(noteColor, 0.84), 0.95)
  const noteMutedTextColor = hexToRgba(mixHexTowardWhite(noteColor, 0.62), 0.82)
  const noteBorderColor = isSelected
    ? mixHexTowardWhite(noteColor, 0.38)
    : hexToRgba(noteColor, 0.6)
  const noteHeaderBackground = `linear-gradient(180deg, ${hexToRgba(noteColor, 0.58)} 0%, ${hexToRgba(noteColor, 0.34)} 100%)`
  const noteBackground = `linear-gradient(180deg, ${hexToRgba(noteColor, 0.18)} 0%, rgba(12, 12, 16, 0.92) 100%)`
  const noteShadow = isSelected
    ? `0 0 0 2px ${hexToRgba(noteColor, 0.44)}, 0 0 34px ${hexToRgba(noteColor, 0.28)}, 0 24px 48px rgba(0,0,0,0.4)`
    : '0 24px 48px rgba(0,0,0,0.32)'

  const fitText = useCallback(() => {
    const body = bodyRef.current
    const editor = textareaRef.current
    const text = editor ?? textViewRef.current
    if (!body || !text || isHidden || !body.clientWidth || !body.clientHeight) return
    const height = body.clientHeight

    // Measure the actual text box so Chromium accounts for font metrics, links and wrapping.
    // Client sizes are in canvas units and do not change when the canvas is zoomed.
    text.style.height = '0px'
    text.style.overflow = 'hidden'
    const fits = (quarterPixels: number) => {
      text.style.fontSize = `${quarterPixels / 4}px`
      return text.scrollHeight <= height && text.scrollWidth <= text.clientWidth
    }
    let low = 1
    // With line-height 1.25, even a single line cannot fit above this bound.
    let high = Math.max(low, Math.floor((height + 1) * 4 / 1.25))
    if (!hasText) high = Math.min(high, 14 * 4)
    while (low < high) {
      const middle = Math.ceil((low + high) / 2)
      if (fits(middle)) low = middle
      else high = middle - 1
    }
    const fitted = fits(low)
    text.style.height = `${Math.min(height, text.scrollHeight)}px`
    // Pathological amounts of text can exceed the browser's smallest measurable font.
    text.style.overflow = fitted ? 'hidden' : 'auto'
  }, [hasText, isHidden])

  useLayoutEffect(() => {
    fitText()
  }, [fitText, editing, note.text, fontFamilyCss])

  useLayoutEffect(() => {
    const body = bodyRef.current
    if (!body || isHidden) return
    const observer = new ResizeObserver(fitText)
    observer.observe(body)
    return () => observer.disconnect()
  }, [fitText, isHidden])

  useEffect(() => {
    const el = rootRef.current
    if (el) tileDomRegistry.set(note.id, el)
    return () => {
      tileDomRegistry.delete(note.id)
    }
  }, [note.id])

  const handleSelect = useCallback((e: Pick<MouseEvent, 'button' | 'shiftKey' | 'ctrlKey' | 'metaKey'>) => {
    if (e.button !== 0) return
    const mode = tileSelectionMode(e)
    if (mode !== 'replace') applySelection([note.id], mode)
    else if (!(isSelected && useCanvasStore.getState().selectedIds.length > 1)) selectOne(note.id)
  }, [isSelected, note.id, selectOne, applySelection])
  const handleClickSelection = useCallback((e: React.MouseEvent<HTMLElement>) => {
    if (tileSelectionMode(e) !== 'replace' || Date.now() < suppressClickUntilRef.current) return
    if (isSelected && useCanvasStore.getState().selectedIds.length > 1) {
      selectOne(note.id)
    }
  }, [isSelected, note.id, selectOne])
  const dragHandleClassName = 'note-root-drag-handle'
  const startEditing = useCallback(() => {
    if (interactionLocked) return
    selectOne(note.id)
    setLinkError(false)
    setIsEditing(true)
  }, [interactionLocked, note.id, selectOne])
  const openLink = async (url: string) => {
    setLinkError(false)
    try {
      const opened = await window.electronAPI?.windowAPI?.openExternalLink?.(url)
      if (!opened) setLinkError(true)
    } catch {
      setLinkError(true)
    }
  }
  const renderText = () => textParts.map((part, index) => part.url ? (
    <a
      key={index}
      href={part.url}
      className="note-no-drag underline cursor-pointer"
      style={{ textUnderlineOffset: '0.12em' }}
      draggable={false}
      onPointerDown={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.stopPropagation()}
      onTouchStart={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onClick={(e) => {
        e.preventDefault()
        e.stopPropagation()
        void openLink(part.url!)
      }}
    >
      {part.text}
    </a>
  ) : <React.Fragment key={index}>{part.text}</React.Fragment>)
  return (
    <Rnd
      position={{ x: note.x, y: note.y }}
      size={{ width: note.width, height: note.height }}
      scale={scale}
      minWidth={140}
      minHeight={80}
      cancel=".note-no-drag, textarea, button"
      disableDragging={interactionLocked}
      enableResizing={!interactionLocked}
      onDragStart={(e) => {
        if ('shiftKey' in e && tileSelectionMode(e) !== 'replace') return false
        window.dispatchEvent(new CustomEvent('canvas-history-action'))
        dragPointerRef.current = trackDragPointer(e, note, scale, rootRef.current)
        const state = useCanvasStore.getState()
        if (!isSelected || state.selectedIds.length <= 1) {
          dragOriginsRef.current = null
          return
        }
        const origins = new Map<string, { x: number; y: number }>()
        const selected = new Set(state.selectedIds)
        for (const item of state.items) {
          if (selected.has(item.id) && !item.locked) {
            origins.set(item.id, { x: item.x, y: item.y })
          }
        }
        dragOriginsRef.current = origins
        dragPreviewRef.current?.clear()
        dragPreviewRef.current = createLiveDragPreview(collectLiveDragTargets(origins.keys(), note.id))
      }}
      onDrag={(event, d) => {
        d = { ...d, ...dragPointerRef.current?.update(event, d) }
        const origins = dragOriginsRef.current
        if (!origins || origins.size <= 1) return
        const start = origins.get(note.id)
        if (!start) return
        const dx = d.x - start.x
        const dy = d.y - start.y
        dragPreviewRef.current?.move(dx, dy)
      }}
      onDragStop={(event, d) => {
        d = { ...d, ...dragPointerRef.current?.finish(event, d) }
        dragPointerRef.current = null
        suppressClickUntilRef.current = Date.now() + CLICK_SUPPRESS_AFTER_DRAG_MS
        const origins = dragOriginsRef.current
        if (!origins || origins.size <= 1) {
          updateItemsBatch([{ id: note.id, updates: { x: d.x, y: d.y } }], { recordHistory: true })
          return
        }
        const currentOrigin = origins.get(note.id)
        if (!currentOrigin) {
          updateItemsBatch([{ id: note.id, updates: { x: d.x, y: d.y } }], { recordHistory: true })
          return
        }
        const dx = d.x - currentOrigin.x
        const dy = d.y - currentOrigin.y
        updateItemsBatch(
          Array.from(origins.entries()).map(([id, pos]) => ({
            id,
            updates: { x: pos.x + dx, y: pos.y + dy },
          })),
          { recordHistory: true },
        )
        dragOriginsRef.current = null
        const preview = dragPreviewRef.current
        dragPreviewRef.current = null

        requestAnimationFrame(() => preview?.clear())
      }}
      onResize={(_, __, ref, ___, position) => {
        const w = parseInt(ref.style.width, 10)
        const h = parseInt(ref.style.height, 10)
        if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) return
        scheduleResizeUpdate({ x: position.x, y: position.y, width: w, height: h })
      }}
      onResizeStart={(e) => {
        if (interactionLocked) return false
        if ('button' in e && typeof e.button === 'number' && e.button !== 0) return false
        window.dispatchEvent(new CustomEvent('canvas-history-action'))
        resizeActiveRef.current = true
        updateItemsBatch([{ id: note.id, updates: {} }], { recordHistory: true })
      }}
      onResizeStop={(_, __, ref, ___, position) => {
        if (!resizeActiveRef.current) return
        resizeActiveRef.current = false
        updateItemsBatch(
          [{
            id: note.id,
            updates: {
              x: position.x,
              y: position.y,
              width: parseInt(ref.style.width, 10),
              height: parseInt(ref.style.height, 10),
            },
          }],
          { recordHistory: false },
        )
      }}
      style={{ 
        zIndex: 20, 
        pointerEvents: isHidden ? 'none' : 'auto',
        visibility: isHidden ? 'hidden' : 'visible'
      }}
      dragHandleClassName={dragHandleClassName}
      onMouseDown={handleSelect}
      onClick={handleClickSelection}
      onDoubleClick={(e: React.MouseEvent<HTMLElement>) => {
        e.stopPropagation()
        if (tileSelectionMode(e) !== 'replace') return
        const root = document.getElementById('previewv-canvas-root')
        if (root) {
          const rect = root.getBoundingClientRect()
          useCanvasStore.getState().frameItemInViewport(note.id, rect.width, rect.height)
        }
      }}
    >
      <div
        ref={rootRef}
        data-note-tile-root="true"
        data-item-id={note.id}
        data-tile-selected={isSelected}
        className={[
          dragHandleClassName,
          'relative w-full h-full flex flex-col rounded-lg overflow-hidden border',
        ].join(' ')}
        style={{
          background: noteBackground,
          borderColor: noteBorderColor,
          boxShadow: noteShadow,
        }}
        onMouseDown={handleSelect}
        onClick={handleClickSelection}
      >
        {note.locked && (
          <div className="pointer-events-none absolute right-1.5 top-1.5 z-50 rounded border border-amber-400/40 bg-black/75 px-1.5 py-0.5 text-[9px] font-bold tracking-wide text-amber-300">
            LOCK
          </div>
        )}
        {/* Drag handle */}
        <div
          className={[
            'flex items-center px-2 h-6 min-h-[24px] shrink-0',
            interactionLocked ? 'cursor-default' : 'cursor-grab active:cursor-grabbing',
          ].join(' ')}
          style={{ background: noteHeaderBackground }}
        >
          <svg
            className="w-3 h-3 mr-1.5 shrink-0"
            style={{ color: noteMutedTextColor }}
            fill="currentColor"
            viewBox="0 0 16 16"
          >
            <rect x="2" y="3" width="12" height="1.5" rx="0.75" />
            <rect x="2" y="7" width="12" height="1.5" rx="0.75" />
            <rect x="2" y="11" width="12" height="1.5" rx="0.75" />
          </svg>
          <span className="text-[10px] select-none leading-none" style={{ color: noteMutedTextColor }}>
            note
          </span>
          <div className="flex-1" />
          <button
            disabled={interactionLocked || showNavigationPreview}
            className="note-no-drag mr-1 h-5 w-5 flex items-center justify-center rounded hover:bg-white/10 disabled:opacity-40"
            title="Редактировать заметку"
            aria-label="Редактировать заметку"
            style={{ color: noteMutedTextColor }}
            onMouseDown={(e) => { e.preventDefault(); e.stopPropagation() }}
            onClick={(e) => { e.stopPropagation(); startEditing() }}
            onDoubleClick={(e) => e.stopPropagation()}
          >
            <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5">
              <path d="m10.5 2.5 3 3-8 8-3.5.5.5-3.5zM9 4l3 3" />
            </svg>
          </button>
        </div>

        <div className="flex min-h-0 w-full flex-1 flex-col px-2.5 pb-2.5">
          <div ref={bodyRef} className="flex min-h-0 flex-1 items-center justify-center overflow-hidden [contain:layout]">
            {!editing ? (
              <div
                ref={textViewRef}
                data-note-text-view="true"
                className={'w-full min-w-0 max-h-full shrink-0 whitespace-pre-wrap text-center leading-tight ' +
                  (showNavigationPreview ? 'select-none' : 'note-no-drag cursor-text')}
                style={{ fontFamily: fontFamilyCss, color: noteTextColor, overflowWrap: 'anywhere' }}
                onMouseDown={showNavigationPreview ? undefined : (e) => {
                  e.stopPropagation()
                  if (tileSelectionMode(e) !== 'replace') handleSelect(e)
                }}
                onDoubleClick={showNavigationPreview ? undefined : (e) => e.stopPropagation()}
                onClick={showNavigationPreview ? undefined : (e) => {
                  e.stopPropagation()
                  if (tileSelectionMode(e) === 'replace') startEditing()
                }}
              >
                {hasText ? renderText() : note.text || 'Type a note…'}
              </div>
            ) : (
              <textarea
                ref={textareaRef}
                readOnly={interactionLocked}
                className="note-no-drag w-full min-w-0 max-h-full shrink-0 resize-none bg-transparent p-0 text-center leading-tight outline-none"
                value={note.text}
                onChange={(e) => updateItem(note.id, { text: e.target.value })}
                onFocus={() => selectOne(note.id)}
                onBlur={() => setIsEditing(false)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    e.stopPropagation()
                    e.currentTarget.blur()
                  }
                }}
                onMouseDown={(e) => e.stopPropagation()}
                onDoubleClick={(e) => e.stopPropagation()}
                placeholder="Type a note…"
                style={{
                  fontFamily: fontFamilyCss,
                  color: noteTextColor,
                  caretColor: noteTextColor,
                  overflowWrap: 'anywhere',
                }}
                rows={1}
                spellCheck={false}
              />
            )}
          </div>
        </div>
        {linkError && <div role="alert" className="note-no-drag px-2 pb-1 text-center text-[11px] text-amber-300">
          Не удалось открыть ссылку через системный обработчик.
        </div>}
      </div>
    </Rnd>
  )
}, areNoteTilePropsEqual)
