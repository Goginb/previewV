import { promises as fs } from 'fs'
import path from 'path'
import { getStudioYears, getStudioProjects, getStudioScenes, resolveStudioMediaDirectories } from './studioImportPaths'

export interface ScanDailiesOpts {
  year: string
  project: string
  scene: string
  episode?: string
  priorities: string[]
  lastVersionOnly?: boolean
}

function parseKeywords(prioStr: string): string[] {
  return prioStr.split(',').map(s => s.trim().toLowerCase()).filter(Boolean)
}

export const getDailiesYears = getStudioYears
export const getDailiesProjects = getStudioProjects
export const getDailiesScenes = getStudioScenes

export async function scanDailiesFolder(opts: ScanDailiesOpts, projectsRoot?: string): Promise<string[]> {
  const roots = await resolveStudioMediaDirectories(opts, 'dailies', projectsRoot)
  const results = await Promise.all(roots.map(root => scanDailiesDirectory(root, opts)))
  return results.flat()
}

export async function scanDailiesDirectory(rootDir: string, opts: Pick<ScanDailiesOpts, 'priorities' | 'lastVersionOnly'>): Promise<string[]> {
  const resultPaths: string[] = []

  try {
    const entries = await fs.readdir(rootDir, { withFileTypes: true })
    const shotDirs = entries.filter(e => e.isDirectory())

    // Process all shot directories
    for (const shotDir of shotDirs) {
      const shotPath = path.join(rootDir, shotDir.name)
      let shotFiles: string[] = []
      try {
        const files = await fs.readdir(shotPath, { withFileTypes: true })
        shotFiles = files.filter(f => f.isFile()).map(f => f.name)
      } catch {
        continue
      }

      let bestPriorityIndex = Infinity

      // Natural sort (e.g. v001, v002, v010)
      const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })
      shotFiles.sort(collator.compare)

      const matchedByFile = new Map<string, number>()
      for (const fileName of shotFiles) {
        const lowerName = fileName.toLowerCase()
        const tokens = lowerName.split(/[^a-z0-9]/) // Split by _, ., -, etc.

        let matchedPriorityIndex = -1
        for (let i = 0; i < opts.priorities.length; i++) {
          const keywords = parseKeywords(opts.priorities[i])
          if (keywords.length === 0) continue

          // Check if any keyword exactly matches one of the alphanumeric tokens in the filename
          if (keywords.some(kw => tokens.includes(kw))) {
            matchedPriorityIndex = i
            break
          }
        }

        if (matchedPriorityIndex !== -1) {
          matchedByFile.set(fileName, matchedPriorityIndex)
          if (matchedPriorityIndex < bestPriorityIndex) {
            bestPriorityIndex = matchedPriorityIndex
          }
        }
      }

      if (bestPriorityIndex === Infinity) continue

      const bestTierFiles = shotFiles.filter((fileName) => matchedByFile.get(fileName) === bestPriorityIndex)
      if (bestTierFiles.length === 0) continue

      if (opts.lastVersionOnly) {
        // Last item in naturally sorted list is the newest version.
        resultPaths.push(path.join(shotPath, bestTierFiles[bestTierFiles.length - 1]!))
      } else {
        // Import all matched versions for the highest found priority tier.
        for (const fileName of bestTierFiles) {
          resultPaths.push(path.join(shotPath, fileName))
        }
      }
    }
  } catch (err: any) {
    console.error('Dailies scan error:', err)
    if (err.code === 'ENOENT') {
      throw new Error(`Directory not found: ${rootDir}`)
    }
    throw new Error(`Failed to scan dailies folder: ${err.message || String(err)}`)
  }

  return resultPaths
}
