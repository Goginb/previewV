import { useCanvasStore } from '../store/canvasStore'

interface Target { element: HTMLElement; bounds: { x: number; y: number; width: number; height: number }; visible: boolean }

/** One visual update per frame, limited to peers which can actually be seen. */
export function createLiveDragPreview(elements: HTMLElement[]) {
  const state = useCanvasStore.getState()
  const items = new Map(state.items.map(item => [item.id, item]))
  const targets: Target[] = elements.flatMap(element => {
    const id = element.dataset.liveDragItemId || element.dataset.itemId || element.closest('[data-item-id]')?.getAttribute('data-item-id')
    const bounds = id ? items.get(id) : undefined
    return bounds ? [{ element, bounds, visible: false }] : []
  })
  const intersects = (bounds: Target['bounds'], dx: number, dy: number) => {
    const viewport = useCanvasStore.getState().viewport
    const buffer = 160
    const left = (bounds.x + dx) * viewport.scale + viewport.x
    const top = (bounds.y + dy) * viewport.scale + viewport.y
    return left <= window.innerWidth + buffer && top <= window.innerHeight + buffer &&
      left + bounds.width * viewport.scale >= -buffer && top + bounds.height * viewport.scale >= -buffer
  }
  for (const target of targets) target.visible = intersects(target.bounds, 0, 0)
  const originals = new Map<HTMLElement, string>()
  let frame = 0
  let dx = 0, dy = 0
  const apply = () => {
    frame = 0
    const transform = `translate(${dx}px, ${dy}px)`
    for (const target of targets) {
      const { element, bounds } = target
      const visible = intersects(bounds, dx, dy)
      // Move an exiting tile once so it cannot linger at the edge of the screen.
      if (visible || target.visible) {
        if (!originals.has(element)) originals.set(element, element.style.transform)
        element.style.transform = transform
      }
      target.visible = visible
    }
  }
  return {
    move(nextX: number, nextY: number) {
      dx = nextX; dy = nextY
      if (!frame) frame = requestAnimationFrame(apply)
    },
    clear() {
      cancelAnimationFrame(frame); frame = 0
      for (const [element, transform] of originals) element.style.transform = transform
      originals.clear()
    },
  }
}

/** Absolute pointer positions avoid accumulating dropped/coalesced mouse deltas. */
export function trackDragPointer(event: unknown, origin: { x: number; y: number }, scale: number, element: HTMLElement | null) {
  const point = (value: unknown) => {
    const e = value as MouseEvent & TouchEvent
    const source = e.touches?.[0] || e.changedTouches?.[0] || e
    return Number.isFinite(source.clientX) && Number.isFinite(source.clientY) ? { x: source.clientX, y: source.clientY } : null
  }
  const start = point(event)
  const originalTransform = element?.style.transform || ''
  const position = (event: unknown, fallback: { x: number; y: number }) => {
    const current = point(event)
    return start && current ? { x: origin.x + (current.x - start.x) / scale, y: origin.y + (current.y - start.y) / scale } : fallback
  }
  return {
    update(event: unknown, rendered: { x: number; y: number }) {
      const next = position(event, rendered)
      if (element) element.style.transform = `translate(${next.x - rendered.x}px, ${next.y - rendered.y}px)`
      return next
    },
    finish(event: unknown, fallback: { x: number; y: number }) {
      const next = position(event, fallback)
      requestAnimationFrame(() => { if (element) element.style.transform = originalTransform })
      return next
    },
    clear() { if (element) element.style.transform = originalTransform },
  }
}
