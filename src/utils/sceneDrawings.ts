import type { SceneShot } from './sceneReview'

export type InkPoint = [number, number]
export interface InkStroke { color: string; points: InkPoint[] }
export interface FrameDrawing { shot: string; frame: number; uid?: string; endFrame?: number; comment?: string; sourcePath?: string; strokes: InkStroke[] }
export interface SceneExport { scene: string; shots: SceneShot[]; drawings: FrameDrawing[] }
export type ExportKind = 'pdf' | 'mirada' | 'movie'

export const inkWidth = (width: number, height: number) => Math.min(width, height) * 0.009

export function validDrawing(value: unknown): value is FrameDrawing {
  const mark = value as Partial<FrameDrawing> | null
  return !!mark && typeof mark.shot === 'string' && Number.isSafeInteger(mark.frame) && mark.frame! >= 1 &&
    (mark.uid === undefined || typeof mark.uid === 'string') &&
    (mark.endFrame === undefined || (Number.isSafeInteger(mark.endFrame) && mark.endFrame >= mark.frame!)) &&
    (mark.comment === undefined || typeof mark.comment === 'string') && (mark.sourcePath === undefined || typeof mark.sourcePath === 'string') &&
    Array.isArray(mark.strokes) && (mark.strokes.length > 0 || !!mark.comment?.trim()) && mark.strokes.every(stroke =>
      stroke && /^#[a-f0-9]{6}$/i.test(stroke.color) && Array.isArray(stroke.points) && stroke.points.length &&
      stroke.points.every(p => Array.isArray(p) && p.length === 2 && p.every(n => Number.isFinite(n) && n >= 0 && n <= 1)))
}

export function replaceDrawing(drawings: FrameDrawing[], shot: string, frame: number, strokes: InkStroke[], sourcePath?: string) {
  const previous = drawings.find(mark => mark.shot === shot && mark.frame === frame)
  const rest = drawings.filter(mark => mark.shot !== shot || mark.frame !== frame)
  return strokes.length || previous?.comment?.trim() ? [...rest, { sourcePath, ...(previous ? previous : {uid:crypto.randomUUID()}), shot, frame, strokes }] : rest
}
