import { promises as fs } from 'node:fs'
import path from 'node:path'
import { STUDIO_PROJECTS_ROOT, studioImportSegments, type StudioImportKind, type StudioImportLayout, type StudioImportLocation } from '../../src/utils/studioImportPath'

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })
function checkPart(value: unknown): asserts value is string {
  if (typeof value !== 'string' || !value.trim() || value === '.' || value === '..' || /[\\/:\0]/.test(value)) {
    throw new Error('Некорректный путь импорта: проверьте проект, серию и сцену.')
  }
}
function projectDirectory(year: string, project: string, root: string): string {
  checkPart(year); checkPart(project)
  if (!/^\d{4}$/.test(year)) throw new Error('Укажите год проекта из четырёх цифр.')
  return path.join(root, year, project, 'episodes')
}
async function subDirs(directory: string): Promise<string[]> {
  try {
    const entries = await fs.readdir(directory, { withFileTypes: true })
    const directories = await Promise.all(entries.map(async entry => {
      if (entry.isDirectory()) return entry.name
      if (!entry.isSymbolicLink()) return null
      try { return (await fs.stat(path.join(directory, entry.name))).isDirectory() ? entry.name : null }
      catch { return null } // A broken or unavailable junction must not hide the other projects.
    }))
    return directories.filter((name): name is string => name !== null).sort(collator.compare)
  } catch (error: any) {
    if (error?.code === 'ENOENT') return []
    throw error
  }
}
export async function getStudioYears(root = STUDIO_PROJECTS_ROOT): Promise<string[]> {
  return (await subDirs(root)).filter(y => /^\d{4}$/.test(y)).reverse()
}
export async function getStudioProjects(year: string, root = STUDIO_PROJECTS_ROOT): Promise<string[]> {
  if (!year) return []
  checkPart(year)
  return subDirs(path.join(root, year))
}
function isScene(children: string[], kind?: StudioImportKind): boolean {
  return children.some(name => kind ? name.toLowerCase() === '_' + kind : /^_(dailies|prm)$/i.test(name))
}

async function readableChildDirs(directory: string): Promise<string[]> {
  try { return await subDirs(directory) }
  catch (error: any) {
    if (['EACCES', 'EPERM', 'ENOTDIR'].includes(error?.code)) return []
    throw error
  }
}
/** Detect directory structure from real import folders, never from a project name. */
export async function getStudioImportLayout(year: string, project: string, root = STUDIO_PROJECTS_ROOT, kind?: StudioImportKind): Promise<StudioImportLayout> {
  if (!year || !project) return { scenes: [], episodes: [] }
  const directory = projectDirectory(year, project, root)
  const names = (await subDirs(directory)).filter(n => !n.startsWith('_') && !n.startsWith('.'))
  const found = await Promise.all(names.map(async name => {
    const children = await readableChildDirs(path.join(directory, name))
    if (isScene(children, kind)) return { scene: name }
    const nested = await Promise.all(children.filter(n => !n.startsWith('_') && !n.startsWith('.')).map(async scene =>
      isScene(await readableChildDirs(path.join(directory, name, scene)), kind) ? scene : null))
    const scenes = nested.filter((n): n is string => n !== null)
    return scenes.length ? { episode: { name, scenes } } : {}
  }))
  return {
    scenes: found.flatMap(entry => entry.scene ? [entry.scene] : []),
    episodes: found.flatMap(entry => entry.episode ? [entry.episode] : []),
  }
}
export async function getStudioScenes(year: string, project: string, episode?: string, root = STUDIO_PROJECTS_ROOT): Promise<string[]> {
  const layout = await getStudioImportLayout(year, project, root)
  return episode ? layout.episodes.find(e => e.name === episode)?.scenes ?? [] : layout.scenes
}
export function studioMediaDirectory(location: StudioImportLocation, kind: StudioImportKind, root = STUDIO_PROJECTS_ROOT): string {
  projectDirectory(location.year, location.project, root)
  checkPart(location.scene)
  if (location.episode) checkPart(location.episode)
  return path.join(root, ...studioImportSegments(location), '_' + kind)
}

async function directoryExists(directory: string): Promise<boolean> {
  try { return (await fs.stat(directory)).isDirectory() } catch (error: any) {
    if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') return false
    throw error
  }
}
/** Try the ordinary scene first, then scene folders within the selected episode. */
export async function resolveStudioMediaDirectories(location: StudioImportLocation, kind: StudioImportKind, root = STUDIO_PROJECTS_ROOT): Promise<string[]> {
  const direct = studioMediaDirectory(location, kind, root)
  if (await directoryExists(direct)) return [direct]
  const scope = path.dirname(direct)
  const children = (await subDirs(scope)).filter(name => !name.startsWith('_') && !name.startsWith('.'))
  const nested = await Promise.all(children.map(async scene => {
    const candidate = path.join(scope, scene, '_' + kind)
    return await directoryExists(candidate) ? candidate : null
  }))
  const found = nested.filter((value): value is string => value !== null)
  if (found.length) return found
  throw new Error('Папка импорта не найдена: ' + direct + '\nВложенные папки выбранной серии или сцены также проверены.')
}
