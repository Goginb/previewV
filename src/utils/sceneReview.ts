import { validDrawing, type FrameDrawing } from './sceneDrawings'

export interface SceneShot {
  id: string
  name: string
  path: string
  kind: 'daily' | 'prm' | 'file'
  /** Self-contained copy for a generated image imported from the board. */
  imageData?: string
  /** Source PRM with an audio stream. null means the scene was checked. */
  prmAudio?: string | null
}

export interface SceneAssembly {
  directory: string
  name: string
  shots: SceneShot[]
}

export interface MontageView { shot: string; frame: number; zoom: number; scroll: number }

export interface SceneEdit {
  view?: MontageView
  scene: string
  order: string[]
  hidden: string[]
  videoFirst?: boolean
  anchor?: string
  assembly?: SceneAssembly
  drawings?: FrameDrawing[]
}

export function readSceneEdits(raw: unknown): SceneEdit[] {
  if (!Array.isArray(raw)) return []
  const strings = (value: unknown): value is string[] => Array.isArray(value) && value.every(v => typeof v === 'string')
  return raw.filter((edit): edit is SceneEdit => !!edit && typeof edit.scene === 'string' &&
    strings(edit.order) && strings(edit.hidden)).map(edit => ({ scene: edit.scene, order: edit.order, hidden: edit.hidden,
      ...(edit.view && typeof edit.view.shot === 'string' && Number.isSafeInteger(edit.view.frame) && edit.view.frame > 0 &&
        Number.isFinite(edit.view.zoom) && Number.isFinite(edit.view.scroll) ? {view: {
          shot: edit.view.shot, frame: edit.view.frame, zoom: Math.max(10, Math.min(350, edit.view.zoom)), scroll: Math.max(0, edit.view.scroll)
        }} : {}),
      ...(edit.videoFirst === true ? { videoFirst: true } : {}),
      ...(typeof edit.anchor === 'string' ? { anchor: edit.anchor } : {}),
      ...(edit.assembly && typeof edit.assembly.name === 'string' && typeof edit.assembly.directory === 'string' &&
        Array.isArray(edit.assembly.shots) ? { assembly: { name: edit.assembly.name, directory: edit.assembly.directory,
          shots: edit.assembly.shots.filter((shot: SceneShot) => shot && typeof shot.id === 'string' && typeof shot.name === 'string' &&
            typeof shot.path === 'string' && ['file','daily','prm'].includes(shot.kind) &&
            (shot.prmAudio == null || typeof shot.prmAudio === 'string') &&
            (shot.imageData === undefined || (typeof shot.imageData === 'string' && shot.imageData.startsWith('data:image/')))) } } : {}),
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
/** Prefer the studio scene directory, then a shot prefix, then the media folder. */
export function importedSceneName(path: string): string {
  const parts = path.split(/[/\\]/).filter(Boolean)
  const media = parts.findIndex(p => /^_(?:dailies|prm)$/i.test(p))
  if (media > 0) return parts[media-1]
  const stem = (parts.at(-1) || '').replace(/\.[^.]+$/, '')
  return stem.match(/^(.+?)[_-]\d{3,}[a-z]?(?:[_ .-]|$)/i)?.[1] || parts.at(-2) || stem || 'Монтаж'
}

export function distinctMontageName(name: string, edits: SceneEdit[], ownKey: string): string {
  const names = new Set(edits.filter(e => e.scene !== ownKey).map(e => e.assembly?.name.toLowerCase()))
  let result = name
  for (let n = 2; names.has(result.toLowerCase()); n++) result = name + ' (' + n + ')'
  return result
}
