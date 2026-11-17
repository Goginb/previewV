import { promises as fs } from 'fs'
import path from 'path'
import { getStudioYears, getStudioProjects, getStudioScenes, resolveStudioMediaDirectories, getStudioImportLayout, studioMediaDirectory } from './studioImportPaths'
import type { PrmProjectScanOptions, PrmSceneFiles } from '../../src/utils/studioImportPath'
import { mapConcurrent } from '../../src/utils/mapConcurrent'
import { selectLatestPrmVersions } from '../../src/utils/prmVersions'
import { isMediaFilePath } from '../../src/utils/mediaFileExtensions'

export interface ScanPrmOpts {
  year: string
  project: string
  scene: string
  episode?: string
  lastVersionOnly?: boolean
}

export const getPrmYears = getStudioYears
export const getPrmProjects = getStudioProjects
export const getPrmScenes = getStudioScenes

export async function scanPrmFolder(opts: ScanPrmOpts, projectsRoot?: string): Promise<string[]> {
  const roots = await resolveStudioMediaDirectories(opts, 'prm', projectsRoot)
  const results = await Promise.all(roots.map(root => scanPrmDirectory(root, opts.lastVersionOnly ?? false)))
  return results.flat()
}

export async function scanPrmProject(opts: PrmProjectScanOptions, projectsRoot?: string): Promise<PrmSceneFiles[]> {
  const { year, project } = opts
  const layout = await getStudioImportLayout(year, project, projectsRoot, 'prm')
  const scenes: Array<{ episode?: string; scene: string }> = [
    ...layout.scenes.map(scene => ({ scene })),
    ...layout.episodes.flatMap(episode => episode.scenes.map(scene => ({ episode: episode.name, scene }))),
  ]
  const scanned = await mapConcurrent(scenes, 4, async scope => {
    const folder = studioMediaDirectory({ year, project, ...scope }, 'prm', projectsRoot)
    return { ...scope, paths: await scanPrmDirectory(folder, opts.lastVersionOnly ?? false, true) }
  })
  return scanned.filter(scope => scope.paths.length > 0)
}

export async function scanPrmDirectory(rootDir: string, lastVersionOnly = false, includeNested = false): Promise<string[]> {
  const resultPaths: string[] = []

  try {
    const directories = [rootDir]
    for (let i = 0; i < directories.length; i++) {
      const directory = directories[i]
      const entries = await fs.readdir(directory, { withFileTypes: true }).catch(error => {
        if (i === 0) throw error
        return []
      })
      for (const entry of entries) {
        const filePath = path.join(directory, entry.name)
        if (entry.isFile() && isMediaFilePath(entry.name)) resultPaths.push(filePath)
        if (entry.isDirectory() && (i === 0 || includeNested)) directories.push(filePath)
      }
    }
  } catch (err: any) {
    console.error('PRM scan error:', err)
    if (err.code === 'ENOENT') {
      throw new Error(`Directory not found: ${rootDir}`)
    }
    throw new Error(`Failed to scan PRM folder: ${err.message || String(err)}`)
  }

  // Natural sort for consistent ordering
  const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })
  resultPaths.sort((a, b) => collator.compare(a, b))

  return lastVersionOnly ? selectLatestPrmVersions(resultPaths) : resultPaths
}
