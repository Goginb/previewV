import type { CanvasItem } from '../types'

const fileNameCollator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })

export const TILE_LAYOUT_HOTKEY = { keys: 'L', action: 'Разложить выделенные плитки по имени в заданное число рядов' }

export function selectedLayoutTiles(items: CanvasItem[], ids: string[]): CanvasItem[] {
  if (!ids.length) return []
  const selected = new Set(ids)
  return items.filter(item => selected.has(item.id) && !item.locked && item.type !== 'backdrop')
}

export function balancedRowSizes(tileCount: number, rowCount: number): number[] {
  if (!Number.isSafeInteger(rowCount) || rowCount < 1 || rowCount > tileCount) return []
  const base = Math.floor(tileCount / rowCount)
  const extra = tileCount % rowCount
  return Array.from({ length: rowCount }, (_, index) => base + Number(index < extra))
}

function layoutFileName(item: CanvasItem): string {
  if (item.type !== 'video' && item.type !== 'image') return ''
  return item.fileName?.split(/[/\\]/).at(-1) ?? ''
}

/** Pack named tiles in natural order, and keep the reading order for ties and unnamed tiles. */
export function nameSortedRowMoves(
  items: CanvasItem[],
  tiles: CanvasItem[],
  rowSizes: number[],
  gap: number,
): Array<{ id: string; updates: { x: number; y: number } }> {
  if (!tiles.length || !rowSizes.length) return []
  const sorted = tiles.map(item => ({ item, name: layoutFileName(item) })).sort((a, b) =>
    (Number(!a.name) - Number(!b.name)) ||
    fileNameCollator.compare(a.name, b.name) ||
    a.item.y - b.item.y || a.item.x - b.item.x,
  )
  let anchorX = Infinity
  let anchorY = Infinity
  for (const item of tiles) {
    anchorX = Math.min(anchorX, item.x)
    anchorY = Math.min(anchorY, item.y)
  }

  let y = anchorY, right = anchorX, offset = 0
  const positions = new Map<string, { x: number; y: number }>()
  for (const size of rowSizes) {
    let x = anchorX, height = 0
    for (const { item } of sorted.slice(offset, offset + size)) {
      positions.set(item.id, { x, y })
      right = Math.max(right, x + item.width)
      height = Math.max(height, item.height)
      x += item.width + gap
    }
    y += height + gap
    offset += size
  }

  // The whole block stays together and moves down if it would cover an untouched tile.
  const obstacles = items.filter(item =>
    item.type !== 'backdrop' && !positions.has(item.id) && item.x < right && item.x + item.width > anchorX,
  ).sort((a, b) => a.y - b.y)
  let shiftY = 0
  for (const item of obstacles) {
    if (item.y >= y + shiftY) break
    if (item.y + item.height > anchorY + shiftY) shiftY = item.y + item.height + gap - anchorY
  }

  return tiles.flatMap(item => {
    const next = positions.get(item.id)
    if (!next || (item.x === next.x && item.y === next.y + shiftY)) return []
    return [{ id: item.id, updates: { x: next.x, y: next.y + shiftY } }]
  })
}
