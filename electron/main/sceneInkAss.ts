import { inkWidth, type FrameDrawing, type InkPoint, type InkStroke } from '../../src/utils/sceneDrawings'
import type { VideoFrameInfo } from '../../src/utils/videoFrames'

// A closed capsule per segment gives freehand lines round caps and joins, including single clicks.
function strokePath(stroke: InkStroke, width: number, height: number) {
  const radius = inkWidth(width, height) / 2
  const paths: string[] = []
  const coord = (p: InkPoint, angle: number) =>
    Math.round(8 * (p[0] * width + radius * Math.cos(angle))) + ' ' +
    Math.round(8 * (p[1] * height + radius * Math.sin(angle)))
  let start = stroke.points[0]
  for (const end of stroke.points.slice(stroke.points.length === 1 ? 0 : 1)) {
    const angle = Math.atan2((end[1]-start[1])*height, (end[0]-start[0])*width)
    const points: string[] = []
    for (let i = 0; i <= 8; i++) points.push(coord(end, angle - Math.PI/2 + i*Math.PI/8))
    for (let i = 0; i <= 8; i++) points.push(coord(start, angle + Math.PI/2 + i*Math.PI/8))
    paths.push('m ' + points[0] + ' l ' + points.slice(1).join(' '))
    start = end
  }
  return paths.join(' ')
}

// The filter stretches time tenfold while applying ASS. Its centiseconds then resolve milliseconds.
function stamp(seconds: number) {
  const ms = Math.max(0, Math.round(seconds * 1000))
  const pad = (n: number) => String(n).padStart(2, '0')
  return Math.floor(ms/360000) + ':' + pad(Math.floor(ms/6000)%60) + ':' + pad(Math.floor(ms/100)%60) + '.' + pad(ms%100)
}

export function sceneInkAss(marks: FrameDrawing[], width: number, height: number, info: VideoFrameInfo, still: boolean) {
  const lines = ['[Script Info]', 'ScriptType: v4.00+', 'PlayResX: '+width, 'PlayResY: '+height,
    '[V4+ Styles]', 'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    'Style: Default,Arial,20,&H00FFFFFF,&H00FFFFFF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,0,0,7,0,0,0,1',
    '[Events]', 'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text']
  const time = (idx: number) => info.timestamps?.[idx] ?? idx/info.fps
  for (const mark of marks) {
    const idx = mark.frame-1
    const start = idx === 0 ? 0 : (time(idx-1)+time(idx))/2
    const last = (mark.endFrame ?? mark.frame)-1
    const end = still || last === info.frameCount-1 ? info.duration + .001 : (time(last)+time(last+1))/2
    mark.strokes.forEach((stroke, layer) => {
      const c = stroke.color
      const bgr = c.slice(5,7)+c.slice(3,5)+c.slice(1,3)
      lines.push('Dialogue: '+layer+','+stamp(start)+','+stamp(end)+',Default,,0,0,0,,'+
        '{\\an7\\pos(0,0)\\bord0\\shad0\\p4\\1c&H'+bgr+'&}m 0 0 l 0 0 '+strokePath(stroke,width,height))
    })
  }
  return lines.join('\n')
}
