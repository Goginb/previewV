import type { CanvasItem, ImageItem, ItemUpdate, VideoItem } from '../types'
import type { ElectronProjectAPI } from '../electron-api'
import { useCanvasStore } from '../store/canvasStore'
import { imageExportRegistry } from './imageExportRegistry'
import { isVideoFilePath } from './mediaFileExtensions'
import { mapConcurrent } from './mapConcurrent'
import { shouldGenerateProxiesForImport } from './proresImportPrompt'
import { mediaUrlToLocalPath } from './projectSerializer'
import { normalizePathKey } from './sourcePaths'
import { backdropHeaderHeight } from './backdrops'

type Media = VideoItem | ImageItem
type Mode = 'replace' | 'append' | 'up' | 'down'
type Rect = Pick<CanvasItem, 'x' | 'y' | 'width' | 'height'>

function mediaBySource(items: CanvasItem[]) {
  const result = new Map<string, { path: string; tiles: Media[] }>()
  for (const tile of items) {
    if (tile.type !== 'video' && !(tile.type === 'image' && tile.storage === 'linked')) continue
    const path = tile.sourceFilePath || mediaUrlToLocalPath(tile.srcUrl)
    if (!path) continue
    const key = normalizePathKey(path)
    const entry = result.get(key)
    if (entry) entry.tiles.push(tile)
    else result.set(key, { path, tiles: [tile] })
  }
  return result
}

/** Prefer right, then below. In a packed grid, use the closest available gap along either axis. */
function adjacentPosition(tile: Rect, occupied: Rect[]) {
  const gap = 16
  const directions = [[1, 0], [0, 1], [-1, 0], [0, -1]]
  let best = { x: 0, y: 0, extra: Infinity }
  for (const [dx, dy] of directions) {
    const horizontal = dx !== 0
    const size = horizontal ? tile.width : tile.height
    const sign = dx || dy
    const aligned = occupied.filter(o => horizontal
      ? o.y < tile.y + tile.height && tile.y < o.y + o.height
      : o.x < tile.x + tile.width && tile.x < o.x + o.width)
    const intervals = aligned.map(o => {
      const start = horizontal ? o.x : o.y
      const length = horizontal ? o.width : o.height
      return sign > 0 ? [start, start + length] : [-start - length, -start]
    }).sort((a, b) => a[0] - b[0])
    const origin = horizontal ? tile.x : tile.y
    const first = (sign > 0 ? origin + size : -origin) + gap
    let start = first
    for (const [left, right] of intervals) {
      if (left >= start + size + gap) break
      if (right + gap > start) start = right + gap
    }
    const position = sign > 0 ? start : -start - size
    const extra = start - first
    if (extra < best.extra) best = { x: horizontal ? position : tile.x, y: horizontal ? tile.y : position, extra }
    if (!extra) break
  }
  return { x: best.x, y: best.y }
}

async function loadVersion(api: ElectronProjectAPI, path: string, projectPath: string | null, generateProxy: boolean): Promise<ItemUpdate> {
  const fileName = path.split(/[/\\]/).pop()
  if (isVideoFilePath(path)) {
    const video = await api.resolveVideoSource(path, { projectPath, generateProxy })
    return { fileName, sourceFilePath: video.sourceFilePath, srcUrl: video.srcUrl,
      proxyFilePath: video.proxyFilePath, proxyForSourcePath: video.proxyForSourcePath }
  }
  const image = await api.resolveImageSource(path)
  return { fileName, sourceFilePath: image.sourceFilePath || path, srcUrl: image.srcUrl, storage: image.storage,
    projectAssetPath: image.projectAssetPath, naturalHeight: image.naturalHeight, naturalWidth: image.naturalWidth }
}

export async function refreshMediaVersions(mode: Mode, notify: (text: string) => void): Promise<string> {
  const api = window.electronAPI?.projectAPI
  if (!api) return 'Поиск версий недоступен.'
  const initial = useCanvasStore.getState()
  const step = mode === 'up' || mode === 'down'
  const selected = new Set(initial.selectedIds)
  const scope = (items: CanvasItem[]) => step ? items.filter(i => selected.has(i.id)) : items
  const sources = mediaBySource(scope(initial.items))
  if (step && !sources.size) return 'Выберите плитку с исходным файлом.'
  if (!sources.size) return 'На холсте нет файлов для проверки.'
  const currentBoard = () => {
    const state = useCanvasStore.getState()
    return state.projectGeneration === initial.projectGeneration && state.currentProjectPath === initial.currentProjectPath &&
      !state.canvasLocked && !state.imageEditModeId
  }
  const paths = [...sources.values()].map(entry => entry.path)
  const scan = step ? {unavailableDirectories: 0, updates: (await mapConcurrent(paths, 4, async source => {
    const path = await api.stepMediaVersion(source, mode)
    return path ? [{sourcePaths:[source], latestPath:path}] : []
  })).flat()} : await api.scanMediaVersions(paths)
  if (!currentBoard()) return 'Проверка версий отменена.'
  const planned = scan.updates.map(update => ({
    path: update.latestPath,
    tiles: update.sourcePaths.flatMap(path => sources.get(normalizePathKey(path))?.tiles ?? []).filter(tile => !tile.locked),
  })).filter(update => update.tiles.length)
  const generateProxy = await shouldGenerateProxiesForImport(planned.map(update => update.path).filter(isVideoFilePath), initial.currentProjectPath)
  if (!currentBoard()) return 'Проверка версий отменена.'
  let failed = 0
  let completed = 0
  const resolved = await mapConcurrent(planned, generateProxy ? 1 : 4, async update => {
    try {
      const fields = await loadVersion(api, update.path, initial.currentProjectPath, generateProxy)
      return { ...update, fields }
    } catch {
      failed++
      return null
    } finally {
      notify('Подготовка версий · ' + (++completed) + ' / ' + planned.length)
    }
  })
  if (!currentBoard()) return 'Проверка версий отменена.'
  const state = useCanvasStore.getState()
  const live = mediaBySource(scope(state.items))
  if (live.size !== sources.size || [...sources.keys()].some(key => !live.has(key))) {
    return 'Состав холста изменился. Повторите проверку версий.'
  }
  const byId = new Map(state.items.map(item => [item.id, item]))
  const occupied: Rect[] = state.items.map(item => item.type === 'backdrop'
    ? { ...item, height: backdropHeaderHeight(item.labelSize) } : item)
  const replacements: Array<{ id: string; updates: ItemUpdate }> = []
  const additions: Media[] = []
  let annotated = 0
  for (const update of resolved) {
    if (!update) continue
    for (const original of update.tiles) {
      const tile = byId.get(original.id)
      if (!tile || tile.type !== original.type || tile.locked || tile.sourceFilePath !== original.sourceFilePath) continue
      if (tile.type === 'image' && tile.storage !== 'linked') continue
      if (mode !== 'append') {
        if (tile.type === 'image' && imageExportRegistry.get(tile.id)?.()) { annotated++; continue }
        replacements.push({ id: tile.id, updates: update.fields })
      } else {
        const next = { ...tile, ...update.fields, id: crypto.randomUUID(), ...adjacentPosition(tile, occupied) }
        additions.push(next)
        occupied.push(next)
        break
      }
    }
  }
  state.updateItemsBatch(replacements, { recordHistory: true })
  state.addItems(additions)
  const count = replacements.length + additions.length
  const messages = []
  if (count) messages.push((mode !== 'append' ? 'Обновлено плиток · ' : 'Добавлено версий · ') + count)
  if (scan.unavailableDirectories) messages.push('Недоступно папок · ' + scan.unavailableDirectories)
  if (failed) messages.push('Не удалось открыть файлов · ' + failed)
  if (annotated) messages.push('Пропущено плиток с рисунком · ' + annotated)
  return messages.join('. ') || (step ? 'Соседней версии нет.' : 'Новых версий для обновления нет.')
}
