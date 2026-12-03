import { promises as fs, type Dirent } from 'node:fs'
import path from 'node:path'
import { isMediaFilePath } from '../../src/utils/mediaFileExtensions'
import { compareVersions, identifyVersion, versionedStem } from '../../src/utils/prmVersions'
import { mapConcurrent } from '../../src/utils/mapConcurrent'
import type { MediaVersionScan, MediaVersionUpdate } from '../../src/utils/mediaVersionTypes'

/** Studio PRM batches may carry the version in their containing folder. */
function directoryVersion(name: string) {
  const batch = /^(temp_prm)_(\d{8})_(\d+)$/i.exec(name)
  if (batch) return { key: batch[1].toLowerCase(), versions: [Number(batch[2]), Number(batch[3])] }
  const folder = versionedStem(name)
  return folder.versions.length ? folder : null
}

type RankedFile = { path: string; directoryRank: number[]; fileRank: number[] }

function compare(a: RankedFile, b: RankedFile): number {
  return compareVersions(a.directoryRank, b.directoryRank) || compareVersions(a.fileRank, b.fileRank)
}

export async function scanMediaVersions(sources: string[]): Promise<MediaVersionScan> {
  type Scope = {
    directory: string
    directoryFamily?: string
    files: Map<string, RankedFile[]>
  }
  const scopes = new Map<string, Scope>()
  for (const source of new Set(sources)) {
    if (typeof source !== 'string' || !path.isAbsolute(source) || !isMediaFilePath(source)) continue
    const directory = path.dirname(source)
    const folder = directoryVersion(path.basename(directory))
    const key = JSON.stringify([folder ? path.dirname(directory).toLowerCase() : directory.toLowerCase(), folder?.key])
    const scope: Scope = scopes.get(key) ?? { directory, directoryFamily: folder?.key, files: new Map() }
    scopes.set(key, scope)
    const file = identifyVersion(path.basename(source))
    const ranked = { path: source, directoryRank: folder?.versions ?? [], fileRank: file.versions }
    const current = scope.files.get(file.key)
    const order = current ? compare(ranked, current[0]) : 1
    if (order > 0) scope.files.set(file.key, [ranked])
    else if (order === 0) current!.push(ranked)
  }

  const unreadable = new Set<string>()
  const listings = new Map<string, Promise<Dirent[]>>()
  function entries(directory: string) {
    const key = directory.toLowerCase()
    let pending = listings.get(key)
    if (!pending) {
      pending = fs.readdir(directory, { withFileTypes: true }).catch(() => {
        unreadable.add(key)
        return []
      })
      listings.set(key, pending)
    }
    return pending
  }

  const results = await mapConcurrent([...scopes.values()], 6, async scope => {
    const directories = [{ path: scope.directory, rank: [] as number[] }]
    if (scope.directoryFamily !== undefined) {
      directories.length = 0
      const parent = path.dirname(scope.directory)
      for (const entry of await entries(parent)) {
        if (!entry.isDirectory()) continue
        const folder = directoryVersion(entry.name)
        if (folder?.key === scope.directoryFamily) directories.push({ path: path.join(parent, entry.name), rank: folder.versions })
      }
    }
    const latest = new Map<string, RankedFile>()
    for (const dir of directories) {
      for (const entry of await entries(dir.path)) {
        if (!entry.isFile() || !isMediaFilePath(entry.name)) continue
        const file = identifyVersion(entry.name)
        const board = scope.files.get(file.key)
        if (!board) continue
        const candidate = { path: path.join(dir.path, entry.name), directoryRank: dir.rank, fileRank: file.versions }
        if (compare(candidate, latest.get(file.key) ?? board[0]) > 0) latest.set(file.key, candidate)
      }
    }
    const updates: MediaVersionUpdate[] = []
    for (const [key, file] of latest) {
      updates.push({ sourcePaths: scope.files.get(key)!.map(item => item.path), latestPath: file.path })
    }
    return updates
  })
  return { updates: results.flat(), unavailableDirectories: unreadable.size }
}
