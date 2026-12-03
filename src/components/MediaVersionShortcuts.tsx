import { useEffect, useRef, useState } from 'react'
import { isTypingTarget } from '../utils/keyboard'
import { refreshMediaVersions } from '../utils/refreshMediaVersions'
import { useCanvasStore } from '../store/canvasStore'
import { usePreloadStore } from '../store/preloadStore'

export function MediaVersionShortcuts({ blocked }: { blocked: boolean }) {
  const [message, setMessage] = useState('')
  const busy = useRef(false)
  const timer = useRef<ReturnType<typeof setTimeout>>()
  useEffect(() => () => clearTimeout(timer.current), [])
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (document.querySelector('[data-scene-review]')) return
      const step = event.altKey && (event.code === 'ArrowUp' || event.code === 'ArrowDown')
      if (!step && event.code !== 'F5' && event.code !== 'F6') return
      if (step && isTypingTarget(event)) return
      if (event.ctrlKey || (event.altKey && !step) || event.metaKey || event.shiftKey || event.defaultPrevented) return
      // Reserve plain F5 even in a dialog so Chromium cannot reload an unsaved board.
      event.preventDefault()
      const state = useCanvasStore.getState()
      if (event.repeat || busy.current || blocked || event.isComposing || isTypingTarget(event) ||
          state.imageEditModeId || usePreloadStore.getState().open ||
          document.querySelector('[aria-modal="true"], [data-previewv-modal="true"], dialog[open]')) return
      clearTimeout(timer.current)
      if (state.canvasLocked) {
        setMessage('Холст заблокирован · Ctrl+R')
        timer.current = setTimeout(() => setMessage(''), 4000)
        return
      }
      busy.current = true
      setMessage('Поиск новых версий…')
      void refreshMediaVersions(step ? (event.code === 'ArrowUp' ? 'up' : 'down') : event.code === 'F5' ? 'replace' : 'append', setMessage)
        .then(setMessage, error => setMessage('Ошибка проверки версий · ' + (error?.message || error)))
        .finally(() => {
          busy.current = false
          timer.current = setTimeout(() => setMessage(''), 5000)
        })
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [blocked])

  return message ? <div role="status" data-media-version-status
    className="pointer-events-none fixed bottom-5 left-1/2 z-[13000] max-w-[90vw] -translate-x-1/2 rounded-lg border border-teal-500/40 bg-zinc-950/95 px-4 py-2 text-center text-sm text-zinc-100 shadow-xl">{message}</div> : null
}
