import React, { useEffect, useState } from 'react'
import { useCanvasStore } from '../store/canvasStore'
import type { CanvasItem } from '../types'
import { mediaUrlToLocalPath } from '../utils/projectSerializer'
import type { SceneShot } from '../utils/sceneReview'

export function fileShot(path: string): SceneShot {
  return { id: crypto.randomUUID(), kind: 'file', name: path.split(/[/\\]/).pop() || path, path }
}

export async function boardShot(item: CanvasItem): Promise<SceneShot | null> {
  if (item.type !== 'video' && item.type !== 'image') return null
  if (item.type === 'image' && item.storage !== 'linked') {
    let data = item.srcUrl
    if (!data.startsWith('data:image/')) {
      const response = await fetch(data)
      if (!response.ok) throw Error('Не удалось прочитать изображение с холста.')
      let blob = await response.blob()
      if (!blob.type.startsWith('image/')) {
        // The local media protocol can return an untyped buffer for a saved frame.
        const bitmap = await createImageBitmap(blob)
        try {
          const canvas = new OffscreenCanvas(bitmap.width, bitmap.height)
          const context = canvas.getContext('2d')
          if (!context) throw Error('Не удалось подготовить кадр с холста.')
          context.drawImage(bitmap, 0, 0)
          blob = await canvas.convertToBlob({type:'image/png'})
        } finally { bitmap.close() }
      }
      data = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader()
        reader.onerror = () => reject(reader.error)
        reader.onload = () => resolve(String(reader.result))
        reader.readAsDataURL(blob)
      })
    }
    return { ...fileShot(item.fileName || 'Кадр.png'), name: item.fileName || 'Кадр', imageData: data }
  }
  const path = item.sourceFilePath || mediaUrlToLocalPath(item.srcUrl)
  if (!path) return null
  const shot = fileShot(path)
  return { ...shot, name: item.fileName || shot.name }
}

export function MontageCanvasImport({ add, cancel }: { add(ids: string[], before?: string): void; cancel(): void }) {
  const [picked, setPicked] = useState<string[]>([])
  useEffect(() => {
    let start: { id: string; x: number; y: number; pointer: number } | undefined
    function down(e: PointerEvent) {
      if (e.button !== 0) return
      const tile = (e.target as HTMLElement)?.closest<HTMLElement>('[data-item-id]')
      if (!tile) return
      const item = useCanvasStore.getState().items.find(i => i.id === tile.dataset.itemId)
      if (item?.type !== 'video' && item?.type !== 'image') return
      e.preventDefault(); e.stopImmediatePropagation()
      start = { id: item.id, x: e.clientX, y: e.clientY, pointer: e.pointerId }
    }
    function up(e: PointerEvent) {
      if (!start || e.pointerId !== start.pointer) return
      const tile = start; start = undefined
      e.preventDefault(); e.stopImmediatePropagation()
      const target = document.elementFromPoint(e.clientX, e.clientY)
      if (target?.closest('.cut-timeline')) {
        add(picked.includes(tile.id) ? picked : [tile.id], target.closest<HTMLElement>('[data-column]')?.dataset.column)
      } else if (Math.hypot(e.clientX - tile.x, e.clientY - tile.y) < 6) {
        setPicked(ids => ids.includes(tile.id) ? ids.filter(id => id !== tile.id) : [...ids, tile.id])
      }
    }
    function escape(e: KeyboardEvent) {
      if (e.code === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); cancel() }
    }
    function reset() { start = undefined }
    window.addEventListener('pointerdown', down, true)
    window.addEventListener('pointerup', up, true)
    window.addEventListener('pointercancel', reset)
    window.addEventListener('keydown', escape, true)
    return () => {
      window.removeEventListener('pointerdown', down, true); window.removeEventListener('pointerup', up, true)
      window.removeEventListener('pointercancel', reset); window.removeEventListener('keydown', escape, true)
    }
  }, [picked, add, cancel])
  useEffect(() => {
    const nodes = Array.from(document.querySelectorAll<HTMLElement>('[data-item-id]')).filter(el => picked.includes(el.dataset.itemId!))
    nodes.forEach(el => el.classList.add('cut-picked'))
    return () => nodes.forEach(el => el.classList.remove('cut-picked'))
  }, [picked])
  return <div className="cut-board-tools"><span>Перетащите плитку на дорожку или выберите плитки на холсте.</span>
    <button disabled={!picked.length} onClick={() => add(picked)}>Добавить ({picked.length})</button>
    <button onClick={cancel}>Отмена</button></div>
}
