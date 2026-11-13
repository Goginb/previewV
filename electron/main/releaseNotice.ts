import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { compareReleaseVersions, parseReleaseVersion } from '../../src/utils/releaseNotes'

const FILE_NAME = 'last-seen-version'

export async function readLastSeenVersion(userData: string): Promise<string | null> {
  try {
    const version = (await fs.readFile(join(userData, FILE_NAME), 'utf8')).trim()
    return parseReleaseVersion(version) ? version : null
  } catch {
    // Previous releases did not record this value.
    return null
  }
}

export async function acknowledgeReleaseVersion(userData: string, version: string): Promise<void> {
  if (!parseReleaseVersion(version)) return
  const lastSeen = await readLastSeenVersion(userData)
  if (lastSeen && compareReleaseVersions(version, lastSeen) <= 0) return
  await fs.mkdir(userData, { recursive: true })
  await fs.writeFile(join(userData, FILE_NAME), version + '\n', 'utf8')
}
