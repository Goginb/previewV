export type StudioImportKind = 'dailies' | 'prm'
export const STUDIO_PROJECTS_ROOT = 'Z:\\_Projects'

export interface StudioImportLocation {
  year: string
  project: string
  episode?: string
  scene: string
}
export interface StudioImportLayout {
  /** Film scenes live directly below episodes/. */
  scenes: string[]
  /** Series have an extra episode directory before the scene. */
  episodes: Array<{ name: string; scenes: string[] }>
}
export function studioImportSegments(location: StudioImportLocation): string[] {
  return [location.year, location.project, 'episodes', ...(location.episode ? [location.episode] : []), location.scene]
}
export function formatStudioImportPath(location: StudioImportLocation, kind: StudioImportKind): string {
  return [STUDIO_PROJECTS_ROOT, ...studioImportSegments(location), '_' + kind].join('\\')
}
