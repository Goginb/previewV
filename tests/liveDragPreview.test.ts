import test from 'node:test'
import assert from 'node:assert/strict'
import { useCanvasStore } from '../src/store/canvasStore'
import { createLiveDragPreview, trackDragPointer } from '../src/utils/liveDragPreview'

function environment() {
  const originals = { window: globalThis.window, request: globalThis.requestAnimationFrame, cancel: globalThis.cancelAnimationFrame }
  const frames = new Map<number, FrameRequestCallback>()
  let serial = 0
  Object.assign(globalThis, {
    window: { innerWidth: 1000, innerHeight: 800 },
    requestAnimationFrame: (callback: FrameRequestCallback) => { frames.set(++serial, callback); return serial },
    cancelAnimationFrame: (id: number) => frames.delete(id),
  })
  return { frames, flush() { const pending = [...frames]; frames.clear(); pending.forEach(([,callback]) => callback(0)) },
    restore() { Object.assign(globalThis, { window: originals.window, requestAnimationFrame: originals.request, cancelAnimationFrame: originals.cancel }) } }
}
function element(id: string) { return { dataset: { itemId: id }, style: { transform: '' } } as unknown as HTMLElement }

test('large group preview updates visible peers once per frame, including entering and exiting tiles', () => {
  const env = environment(), previous = useCanvasStore.getState()
  try {
    const items = Array.from({ length: 756 }, (_, i) => ({ type: 'note' as const, id: String(i), text: '', x: i * 10000, y: 10, width: 100, height: 100 }))
    useCanvasStore.setState({ items, viewport: { x: 0, y: 0, scale: 1 } })
    const elements = items.map(item => element(item.id))
    const preview = createLiveDragPreview(elements)
    preview.move(-2000, 0); preview.move(-10000, 0)
    assert.equal(env.frames.size, 1, 'multiple mouse movements share one paint')
    env.flush()
    assert.equal(elements[0].style.transform, 'translate(-10000px, 0px)', 'initially visible peer moves out instead of lingering')
    assert.equal(elements[1].style.transform, 'translate(-10000px, 0px)', 'entering peer appears at its moved position')
    assert.equal(elements.filter(el => el.style.transform).length, 2, 'off-screen peers do not cause hundreds of style changes')
    preview.move(0, 0); env.flush()
    assert.equal(elements[0].style.transform, 'translate(0px, 0px)', 'reversing drag brings the peer back')
    preview.move(100, 20); preview.clear()
    assert.equal(env.frames.size, 0, 'ending drag cancels pending preview work')
    assert.ok(elements.every(el => el.style.transform === ''))
  } finally { useCanvasStore.setState(previous); env.restore() }
})

test('drag coordinates use absolute pointer displacement at zoom and preserve the final position', () => {
  const env = environment()
  try {
    const el = element('leader')
    const drag = trackDragPointer({ clientX: 100, clientY: 200 }, { x: 20, y: 30 }, 0.5, el)
    assert.deepEqual(drag.update({ clientX: 150, clientY: 220 }, { x: 100, y: 60 }), { x: 120, y: 70 })
    assert.equal(el.style.transform, 'translate(20px, 10px)', 'leader compensates for coalesced library deltas')
    assert.deepEqual(drag.finish({ clientX: 200, clientY: 250 }, { x: 170, y: 100 }), { x: 220, y: 130 })
    env.flush(); assert.equal(el.style.transform, '')
    const touch = trackDragPointer({ touches: [{ clientX: 5, clientY: 10 }] }, { x: 0, y: 0 }, 1, null)
    assert.deepEqual(touch.finish({ changedTouches: [{ clientX: 15, clientY: 30 }] }, { x: 0, y: 0 }), { x: 10, y: 20 })
  } finally { env.restore() }
})
