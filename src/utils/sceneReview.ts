import { validDrawing, type FrameDrawing } from './sceneDrawings'

export interface SceneShot {
  id: string
  name: string
  path: string
  kind: 'daily' | 'prm'
}

export interface SceneAssembly {
  directory: string
  name: string
  shots: SceneShot[]
}

export interface SceneEdit {
  scene: string
  order: string[]
  hidden: string[]
  drawings?: FrameDrawing[]
}

export function readSceneEdits(raw: unknown): SceneEdit[] {
  if (!Array.isArray(raw)) return []
  const strings = (value: unknown): value is string[] => Array.isArray(value) && value.every(v => typeof v === 'string')
  return raw.filter((edit): edit is SceneEdit => !!edit && typeof edit.scene === 'string' &&
    strings(edit.order) && strings(edit.hidden)).map(edit => ({ scene: edit.scene, order: edit.order, hidden: edit.hidden,
      ...(Array.isArray(edit.drawings) ? { drawings: edit.drawings.filter(validDrawing) } : {}) }))
}

export function orderedShots(shots: SceneShot[], edit?: SceneEdit): SceneShot[] {
  if (!edit) return shots
  const hidden = new Set(edit.hidden)
  const remaining = new Map(shots.filter(s => !hidden.has(s.id)).map(s => [s.id, s]))
  const result: SceneShot[] = []
  for (const id of edit.order) {
    const shot = remaining.get(id)
    if (shot) { result.push(shot); remaining.delete(id) }
  }
  return [...result, ...remaining.values()]
}
