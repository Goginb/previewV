import { promises as fs } from 'fs'
import path from 'path'
import { getStudioYears, getStudioProjects, getStudioScenes, resolveStudioMediaDirectories } from './studioImportPaths'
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

export async function scanPrmDirectory(rootDir: string, lastVersionOnly = false): Promise<string[]> {
  const resultPaths: string[] = []

  try {
    const entries = await fs.readdir(rootDir, { withFileTypes: true })

    // Collect files directly in _prm folder
    for (const entry of entries) {
      if (entry.isFile() && isMediaFilePath(entry.name)) {
        resultPaths.push(path.join(rootDir, entry.name))
      }
    }

    // Also collect files from subdirectories if any exist
    const shotDirs = entries.filter(e => e.isDirectory())
    for (const shotDir of shotDirs) {
      const shotPath = path.join(rootDir, shotDir.name)
      try {
        const files = await fs.readdir(shotPath, { withFileTypes: true })
        for (const f of files) {
          if (f.isFile() && isMediaFilePath(f.name)) {
            resultPaths.push(path.join(shotPath, f.name))
          }
        }
      } catch {
        continue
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
