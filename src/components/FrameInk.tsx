import React, { useRef, useState } from 'react'
import { inkWidth, type InkPoint, type InkStroke } from '../utils/sceneDrawings'

interface Props {
  width: number; height: number; strokes: InkStroke[]; color: string; editing: boolean
  onAdd: (stroke: InkStroke) => void
}

export function FrameInk({ width, height, strokes, color, editing, onAdd }: Props) {
  const [draft, setDraft] = useState<InkPoint[]>([])
  const gesture = useRef<{ id: number; points: InkPoint[] } | null>(null)
  const point = (e: React.PointerEvent<SVGSVGElement>) => {
    const matrix = e.currentTarget.getScreenCTM()
    if (!matrix) return null
    const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(matrix.inverse())
    return [p.x / width, p.y / height] as InkPoint
  }
  function extend(e: React.PointerEvent<SVGSVGElement>) {
    const line = gesture.current
    const p = point(e)
    if (!line || line.id !== e.pointerId || !p) return
    const normalized = p.map(v => Math.round(Math.min(1, Math.max(0, v)) * 10000) / 10000) as InkPoint
    const last = line.points[line.points.length - 1]
    if (!last || normalized[0] !== last[0] || normalized[1] !== last[1]) line.points.push(normalized)
    setDraft([...line.points])
  }
  return <svg data-frame-ink className="review-ink" viewBox={'0 0 ' + width + ' ' + height}
    style={{ pointerEvents: editing ? 'auto' : 'none', cursor: editing ? 'crosshair' : undefined }}
    onPointerDown={e => {
      const p = point(e)
      if (!editing || e.button !== 0 || gesture.current || !p || p.some(n => n < 0 || n > 1)) return
      e.preventDefault(); e.currentTarget.setPointerCapture(e.pointerId)
      gesture.current = { id: e.pointerId, points: [] }; extend(e)
    }}
    onPointerMove={extend}
    onPointerUp={e => {
      if (gesture.current?.id !== e.pointerId) return
      extend(e)
      const points = gesture.current.points
      gesture.current = null; setDraft([])
      if (points.length) onAdd({ color, points })
    }}
    onLostPointerCapture={() => { gesture.current = null; setDraft([]) }}>
    <svg width={width} height={height} overflow="hidden">
      {(draft.length ? [...strokes, { color, points: draft }] : strokes).map((line, i) =>
        line.points.length === 1 ? <circle key={i} cx={line.points[0][0] * width} cy={line.points[0][1] * height} r={inkWidth(width,height)/2} fill={line.color} /> :
          <polyline key={i} points={line.points.map(([x,y]) => (x*width) + ',' + (y*height)).join(' ')}
            fill="none" stroke={line.color} strokeWidth={inkWidth(width,height)} strokeLinecap="round" strokeLinejoin="round" />)}
    </svg>
  </svg>
}
