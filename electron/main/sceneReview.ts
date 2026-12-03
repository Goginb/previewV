import { promises as fs } from 'node:fs'
import path from 'node:path'
import { compareVersions, identifyVersion } from '../../src/utils/prmVersions'
import { isMediaFilePath, isVideoFilePath } from '../../src/utils/mediaFileExtensions'
import { mapConcurrent } from '../../src/utils/mapConcurrent'
import type { SceneAssembly, SceneShot } from '../../src/utils/sceneReview'
import { shotFromPrmFile } from './cerebroPrmBriefs'
import { listComparisonVersions } from './mediaVersionScanner'

const natural = new Intl.Collator('en', { numeric: true, sensitivity: 'base' })
const keyOf = (name: string) => name.toLowerCase().replace(/([_-])0+(\d+)(?=$|[_-])/g, '$1$2')
const missing = (error: unknown) => ['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code || '')

function sceneShotName(name: string, directory: string) {
  // e.g. ep_15/NRV uses NRV_0010 as the daily folder and 15_NRV_0010 in PRM filenames.
  const episode = path.basename(path.dirname(directory)).match(/^(?:ep(?:isode)?[_ -]?)?0*(\d+)$/i)
  const prefix = name.match(/^(?:ep[_ -]?)?0*(\d+)[_-](.+)$/i)
  return episode && prefix && Number(episode[1]) === Number(prefix[1]) &&
    prefix[2].toLowerCase().startsWith(path.basename(directory).toLowerCase() + '_') ? prefix[2] : name
}

async function list(directory: string) {
  try { return await fs.readdir(directory, { withFileTypes: true }) }
  catch (error) { if (missing(error)) return []; throw error }
}

function inferShot(file: string): string {
  const stem = path.parse(file).name
  return stem.match(/^(.+?[_-]\d+[a-z]?(?:_\d+)?)(?=[_. -]|$)/i)?.[1] || shotFromPrmFile(file)
}

async function sceneFor(source: string): Promise<string | null> {
  if (!path.isAbsolute(source)) return null
  const dir = path.dirname(path.normalize(source))
  const parts = dir.slice(path.parse(dir).root.length).split(path.sep)
  const prefix = (count: number) => path.join(path.parse(dir).root, ...parts.slice(0, count))
  const media = parts.map(part => /^_(dailies|prm)$/i.test(part)).lastIndexOf(true)
  if (media >= 0) return prefix(media)
  const episodes = parts.map(part => part.toLowerCase()).lastIndexOf('episodes')
  const hasMedia = async (directory: string) => (await list(directory)).some(e => /^_(dailies|prm)$/i.test(e.name))
  if (episodes >= 0) {
    for (const depth of [2, 1]) {
      if (parts.length < episodes + 1 + depth) continue
      const candidate = prefix(episodes + 1 + depth)
      if (await hasMedia(candidate)) return candidate
    }
  }
  // Project-wide PRM batches live outside episodes/. Match their scene code within this project only.
  const year = parts.map(part => /^\d{4}$/.test(part)).lastIndexOf(true)
  if (year < 0 || parts.length <= year + 1) return null
  const sceneName = inferShot(path.basename(source)).replace(/[_-]\d+[a-z]?(?:_\d+)?$/i, '')
  const root = path.join(prefix(year + 2), 'episodes')
  const direct = path.join(root, sceneName)
  if (await hasMedia(direct)) return direct
  const episodePrefix = sceneName.match(/^(?:ep[_ -]?)?0*(\d+)[_-](.+)$/i)
  const episodesOnDisk = (await list(root)).filter(e => e.isDirectory() && !e.name.startsWith('_'))
  const matches = (await mapConcurrent(episodesOnDisk, 6, async e => {
    const number = e.name.match(/^(?:ep(?:isode)?[_ -]?)?(\d+)$/i)
    if (episodePrefix && (!number || Number(number[1]) !== Number(episodePrefix[1]))) return null
    const candidate = path.join(root, e.name, episodePrefix?.[2] || sceneName)
    return await hasMedia(candidate) ? candidate : null
  })).filter((s): s is string => !!s)
  if (matches.length > 1) throw new Error('Сцена встречается в нескольких сериях. Выберите шот из папки нужной серии.')
  return matches[0] ?? null
}

async function filesUnder(directory: string): Promise<string[]> {
  const files: string[] = []
  const folders = [directory]
  for (const dir of folders) {
    for (const entry of await list(dir)) {
      const file = path.join(dir, entry.name)
      if (entry.isDirectory()) folders.push(file)
      else if (entry.isFile() && isMediaFilePath(entry.name)) files.push(file)
    }
  }
  return files
}

type Candidate = { path: string; priority: number; rank: number[] }

function candidate(file: string, root: string, priorities: string[][]): Candidate {
  const tokens = path.parse(file).name.toLowerCase().split(/[^a-z0-9]+/)
  const tier = priorities.findIndex(words => words.some(word => tokens.includes(word)))
  return { path: file, priority: tier < 0 ? priorities.length : tier,
    rank: [...identifyVersion(path.basename(file)).versions, ...identifyVersion(path.relative(root, path.dirname(file))).versions] }
}

function preferred(a: Candidate, b: Candidate) {
  if (a.priority !== b.priority) return a.priority < b.priority
  const version = compareVersions(a.rank, b.rank)
  if (version) return version > 0
  // Prefer the regular shot over a ViewInCut, promo or technical preview at the same version.
  const score = (file: string) => Number(/(?:^|[_. -])(?:viewincut|promo|proxy|rev\d+)(?=[_. -]|$)/i.test(path.basename(file))) * 2 + Number(!isVideoFilePath(file))
  return score(a.path) < score(b.path) || (score(a.path) === score(b.path) && natural.compare(a.path, b.path) < 0)
}

async function prmShots(directory: string) {
  const root = path.join(directory, '_prm')
  const best = new Map<string, { name: string; file: Candidate }>()
  for (const file of await filesUnder(root)) {
    const stem = /[_ .-]prm(?:[_ .-]|$)/i.test(path.basename(file)) ? shotFromPrmFile(file) : inferShot(file)
    const name = sceneShotName(stem.replace(/[_ .-](?:v|ver|version)\d+$/i, ''), directory)
    const id = keyOf(name)
    const next = candidate(file, root, [])
    const prior = best.get(id)
    if (!prior || preferred(next, prior.file)) best.set(id, { name, file: next })
  }
  return best
}

export async function assembleScene(source: string, priorities: string[], hasAudio?: (file: string) => Promise<boolean>): Promise<SceneAssembly> {
  const directory = await sceneFor(source)
  if (!directory) throw new Error('Не удалось определить сцену. Выберите дейлик или ПРМ из студийного проекта.')
  const root = path.join(directory, '_dailies')
  const tiers = priorities.map(t => t.toLowerCase().split(',').map(w => w.trim()).filter(Boolean)).filter(t => t.length)
  const [folders, prm] = await Promise.all([list(root), prmShots(directory)])
  const shots = new Map<string, SceneShot>()
  for (const [id, { name, file }] of prm) shots.set(id, { id, name, path: file.path, kind: 'prm' })
  const dailies = new Map<string, Candidate>()
  const consider = (name: string, files: string[]) => {
    name = sceneShotName(name, directory)
    const id = keyOf(name)
    let best = dailies.get(id)
    for (const file of files) {
      const next = candidate(file, root, tiers)
      if (!best || preferred(next, best)) best = next
    }
    if (best) {
      dailies.set(id, best)
      shots.set(id, { id, name, path: best.path, kind: 'daily' })
    }
  }
  const loose = new Map<string, string[]>()
  for (const entry of folders) {
    if (!entry.isFile() || !isMediaFilePath(entry.name)) continue
    const name = inferShot(entry.name)
    const files = loose.get(name) ?? []
    files.push(path.join(root, entry.name))
    loose.set(name, files)
  }
  for (const [name, files] of loose) consider(name, files)
  await mapConcurrent(folders.filter(entry => entry.isDirectory()), 6, async entry => {
    consider(entry.name, await filesUnder(path.join(root, entry.name)))
  })
  if (hasAudio) await mapConcurrent([...shots.values()], 4, async shot => {
    const file = prm.get(shot.id)?.file.path
    shot.prmAudio = file && isVideoFilePath(file) && await hasAudio(file).catch(() => false) ? file : null
  })
  if (!shots.size) throw new Error('В папках сцены нет дейликов и ПРМ.')
  return { directory, name: path.basename(directory), shots: [...shots.values()].sort((a, b) => natural.compare(a.name, b.name)) }
}

export async function comparisonSources(source: string) {
  const versions = await listComparisonVersions(source)
  if (versions.previous) return { paths: versions.paths, initial: versions.previous, prm: false }
  const scene = await sceneFor(source)
  if (scene) {
    const parts = path.relative(path.join(scene, '_dailies'), source).split(path.sep)
    const shot = !parts[0].startsWith('..') && parts.length > 1 ? parts[0] : inferShot(path.basename(source))
    const fallback = (await prmShots(scene)).get(keyOf(sceneShotName(shot, scene)))?.file.path
    if (fallback && path.normalize(fallback).toLowerCase() !== path.normalize(source).toLowerCase()) {
      return { paths: [...new Set([fallback, ...versions.paths])], initial: fallback, prm: true }
    }
  }
  return { paths: versions.paths, initial: null, prm: false }
}
