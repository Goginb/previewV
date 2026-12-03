import React, { useRef, useState } from 'react'
import { inkWidth, type InkPoint, type InkStroke } from '../utils/sceneDrawings'

interface Props {
  width: number; height: number; strokes: InkStroke[]; editableStrokes: InkStroke[]; canDraw: boolean; color: string
  onPause: () => void; onAdd: (stroke: InkStroke) => void
  onErase: (strokes: Set<InkStroke>) => void; onScrub: (frames: number) => void
}
type Gesture = { id: number; button: number; points: InkPoint[]; erased: Set<InkStroke>; x: number }

function nearStroke(p: InkPoint, stroke: InkStroke, w:number, h:number, radius:number) {
  return stroke.points.some((b,i) => {
    const a=stroke.points[Math.max(0,i-1)], dx=(b[0]-a[0])*w, dy=(b[1]-a[1])*h
    const x=(p[0]-a[0])*w, y=(p[1]-a[1])*h
    const t=Math.max(0,Math.min(1,(x*dx+y*dy)/(dx*dx+dy*dy || 1)))
    return Math.hypot(x-dx*t,y-dy*t)<=radius
  })
}
export function FrameInk({ width, height, strokes, editableStrokes, canDraw, color, onPause, onAdd, onErase, onScrub }: Props) {
  const gesture=useRef<Gesture | null>(null)
  const [, redraw]=useState(0)
  function point(e:React.PointerEvent<SVGSVGElement>): InkPoint | null {
    const matrix=e.currentTarget.getScreenCTM()
    if (!matrix) return null
    const p=new DOMPoint(e.clientX,e.clientY).matrixTransform(matrix.inverse())
    return [p.x/width,p.y/height]
  }
  function move(e:React.PointerEvent<SVGSVGElement>) {
    const g=gesture.current
    if (!g || g.id!==e.pointerId) return
    if (g.button===1) { onScrub(Math.round((e.clientX-g.x)/4)); return }
    const p=point(e)
    if (!p) return
    const pos=p.map(v=>Math.round(Math.min(1,Math.max(0,v))*10000)/10000) as InkPoint
    if (g.button===2) {
      const radius=Math.max(inkWidth(width,height),6/(e.currentTarget.getScreenCTM()?.a || 1))
      const last=g.points.at(-1) ?? pos
      const steps=Math.max(1,Math.ceil(Math.hypot((last[0]-pos[0])*width,(last[1]-pos[1])*height)/radius))
      for(let i=1;i<=steps;i++) {
        const sample:InkPoint=[last[0]+(pos[0]-last[0])*i/steps,last[1]+(pos[1]-last[1])*i/steps]
        for (const stroke of editableStrokes) if (!g.erased.has(stroke) && nearStroke(sample,stroke,width,height,radius)) g.erased.add(stroke)
      }
    }
    if (!g.points.length || g.points.at(-1)![0]!==pos[0] || g.points.at(-1)![1]!==pos[1]) g.points.push(pos)
    redraw(v=>v+1)
  }
  const g=gesture.current
  const visible=strokes.filter(s=>!g?.erased.has(s))
  if (g?.button===0 && g.points.length) visible.push({color,points:g.points})
  return <svg data-frame-ink tabIndex={-1} className="review-ink" style={{cursor:canDraw ? undefined : 'default'}} viewBox={'0 0 '+width+' '+height}
    onContextMenu={e=>e.preventDefault()} onPointerDown={e=>{
      const p=point(e)
      if ((e.button!==1 && !canDraw) || gesture.current || e.button>2 || !p || p.some(v=>v<0 || v>1)) return
      e.preventDefault();e.currentTarget.focus({preventScroll:true});onPause();e.currentTarget.setPointerCapture(e.pointerId)
      gesture.current={id:e.pointerId,button:e.button,points:[],erased:new Set(),x:e.clientX}
      move(e)
    }} onPointerMove={move} onPointerUp={e=>{
      const g=gesture.current
      if (!g || g.id!==e.pointerId) return
      move(e);gesture.current=null
      if (canDraw && g.button===0 && g.points.length) onAdd({color,points:g.points})
      if (canDraw && g.button===2 && g.erased.size) onErase(g.erased)
      redraw(v=>v+1)
    }} onLostPointerCapture={e=>{
      // Capture can transfer from the nested SVG to the interactive outer SVG.
      if (e.target !== e.currentTarget || e.currentTarget.hasPointerCapture(e.pointerId)) return
      if (gesture.current?.id === e.pointerId) {gesture.current=null;redraw(v=>v+1)}
    }}>
    <svg width={width} height={height} overflow="hidden">{visible.map((s,i)=>s.points.length===1
      ? <circle key={i} cx={s.points[0][0]*width} cy={s.points[0][1]*height} r={inkWidth(width,height)/2} fill={s.color}/>
      : <polyline key={i} points={s.points.map(([x,y])=>(x*width)+','+(y*height)).join(' ')} fill="none" stroke={s.color}
          strokeWidth={inkWidth(width,height)} strokeLinecap="round" strokeLinejoin="round"/>)}</svg>
  </svg>
}
