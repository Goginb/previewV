export type StudioImportKind = 'dailies' | 'prm'
export const STUDIO_PROJECTS_ROOT = 'Z:\\_Projects'

export interface StudioProjectLocation {
  year: string
  project: string
}
export interface StudioImportLocation extends StudioProjectLocation {
  episode?: string
  scene: string
}
export interface StudioImportLayout {
  /** Film scenes live directly below episodes/. */
  scenes: string[]
  /** Series have an extra episode directory before the scene. */
  episodes: Array<{ name: string; scenes: string[] }>
}
export interface PrmProjectScanOptions extends StudioProjectLocation { lastVersionOnly?: boolean }
export interface PrmSceneFiles { episode?: string; scene: string; paths: string[] }

export function studioProjectSegments(location: StudioProjectLocation): string[] {
  return [location.year, location.project, 'episodes']
}
export function studioImportSegments(location: StudioImportLocation): string[] {
  return [...studioProjectSegments(location), ...(location.episode ? [location.episode] : []), location.scene]
}
export function formatStudioProjectPath(location: StudioProjectLocation): string {
  return [STUDIO_PROJECTS_ROOT, ...studioProjectSegments(location)].join('\\')
}
export function formatStudioImportPath(location: StudioImportLocation, kind: StudioImportKind): string {
  return [STUDIO_PROJECTS_ROOT, ...studioImportSegments(location), '_' + kind].join('\\')
}

export interface PrmStudioPath {
  year: string
  project: string
  folders: string[]
  endsAtPrm: boolean
}

/** Accept a drive path pasted from Explorer, scoped to the studio projects root. */
export function parsePrmStudioPath(input: string): PrmStudioPath | null {
  const parts = input.trim().replace(/^"|"$/g, '').split(/[/\\]+/).filter(Boolean)
  const [drive, root, year, project, ...folders] = parts
  if (drive?.toLowerCase() !== 'z:' || root?.toLowerCase() !== '_projects' ||
      !/^\d{4}$/.test(year ?? '') || !project ||
      [project, ...folders].some(part => !part.trim() || part === '.' || part === '..' || /[:\x00-\x1f]/.test(part))) return null
  const endsAtPrm = folders.at(-1)?.toLowerCase() === '_prm'
  if (endsAtPrm) folders.pop()
  if (folders.length === 0 && !endsAtPrm) return { year, project, folders, endsAtPrm }
  if (folders.shift()?.toLowerCase() !== 'episodes' || folders.length > 2 || (endsAtPrm && !folders.length)) return null
  return { year, project, folders, endsAtPrm }
}

/** At one level the saved structure determines whether it is a scene or an episode. */
export function selectPrmStudioPath(path: PrmStudioPath, layout: StudioImportLayout): { episode: string; scene: string } | null {
  const [first, second] = path.folders
  const find = (names: string[], name: string) => names.find(value => value.toLowerCase() === name.toLowerCase())
  if (!first) {
    if (layout.scenes.length) return { episode: '', scene: layout.scenes[0] }
    const episode = layout.episodes[0]
    return episode ? { episode: episode.name, scene: episode.scenes[0] } : null
  }
  const episode = layout.episodes.find(e => e.name.toLowerCase() === first.toLowerCase())
  const scene = !second ? find(layout.scenes, first) : null
  if (scene) return { episode: '', scene }
  if (!episode || (!second && path.endsAtPrm)) return null
  const nested = second ? find(episode.scenes, second) : episode.scenes[0]
  return nested ? { episode: episode.name, scene: nested } : null
}
