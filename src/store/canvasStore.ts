import { create } from 'zustand'
import type { CanvasItem, ItemUpdate } from '../types'
import type { DeserializedProject, ProjectMeta, ViewportState } from '../types/project'
import { computeAttachedItemIds } from '../utils/backdrops'
import { requestMediaWarmup } from '../utils/warmupCanvasMedia'
import { useUiStore } from './uiStore'
import type { SelectionMode } from '../utils/tileSelection'

export interface Viewport {
  x: number
  y: number
  scale: number
}

const DEFAULT_VIEWPORT: Viewport = { x: 0, y: 0, scale: 1 }

export const MIN_SCALE = 0.001
export const MAX_SCALE = 4
const MAX_HISTORY = 200
const ROW_GAP = 16
const LAYOUT_ROW_CAP = 20
const NAME_SORT_ROW_CAP = 8
const LAYOUT_SECTION_GAP = 48
const fileNameCollator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })

interface BatchUpdateOptions {
  markDirty?: boolean
  recordHistory?: boolean
  clearFuture?: boolean
}

interface ReplaceItemsOptions extends BatchUpdateOptions {
  selectedIds?: string[]
  imageEditModeId?: string | null
}

function pushPast(items: CanvasItem[][], currentItems: CanvasItem[]): CanvasItem[][] {
  return [...items.slice(-(MAX_HISTORY - 1)), currentItems]
}

function sortByCanvasReadingOrder<T extends { x: number; y: number }>(items: T[]): T[] {
  return [...items].sort((a, b) => (a.y === b.y ? a.x - b.x : a.y - b.y))
}

function normalizeBackdropAttachments(items: CanvasItem[]): CanvasItem[] {
  return items.map((item) => {
    if (item.type !== 'backdrop') return item
    const attachmentBoundsHeight = item.collapsed ? (item.expandedHeight ?? item.height) : item.height
    return {
      ...item,
      attachedVideoIds: computeAttachedItemIds(
        {
          id: item.id,
          x: item.x,
          y: item.y,
          width: item.width,
          height: attachmentBoundsHeight,
          labelSize: item.labelSize,
        },
        items.filter((candidate) => candidate.id !== item.id),
      ),
    }
  })
}

interface CanvasState {
  items: CanvasItem[]
  selectedIds: string[]
  viewport: Viewport
  canvasLocked: boolean
  clipboard: CanvasItem[]
  currentProjectPath: string | null
  isDirty: boolean
  projectMeta: ProjectMeta | null
  imageEditModeId: string | null
  videoPlaybackRates: ReadonlyMap<string, number>
  setSelectedPlaybackRate: (rate: number) => boolean
  setImageEditModeId: (id: string | null) => void
  setCanvasLocked: (locked: boolean) => void
  setItemsLocked: (ids: string[], locked: boolean) => void
  _past: CanvasItem[][]
  _future: CanvasItem[][]
  addItem: (item: CanvasItem) => void
  addItems: (items: CanvasItem[]) => void
  updateItem: (id: string, updates: ItemUpdate) => void
  updateItemsBatch: (
    updates: Array<{ id: string; updates: ItemUpdate }>,
    options?: BatchUpdateOptions,
  ) => void
  replaceItems: (items: CanvasItem[], options?: ReplaceItemsOptions) => void
  removeItem: (id: string) => void
  removeItems: (ids: string[]) => void
  clearSelection: () => void
  selectOne: (id: string) => void
  applySelection: (ids: string[], mode: SelectionMode) => void
  setSelection: (ids: string[]) => void
  setViewport: (v: Partial<Viewport>) => void
  resetViewport: () => void
  frameAllItemsInViewport: (containerWidth: number, containerHeight: number) => void
  frameItemInViewport: (id: string, containerWidth: number, containerHeight: number, pad?: number) => void
  layoutMediaRow: () => void
  sortVideosByFileName: () => void
  gridAlignTiles: () => void
  undo: () => void
  redo: () => void
  setClipboard: (items: CanvasItem[]) => void
  pasteClipboard: (atX: number, atY: number, offsetX?: number, offsetY?: number) => void
  duplicateSelection: () => void
  setCurrentProjectPath: (path: string | null) => void
  markDirty: () => void
  markSaved: (path?: string | null) => void
  syncSavedProjectState: (project: DeserializedProject, projectPath: string | null) => void
  loadProjectState: (project: DeserializedProject, projectPath: string | null) => void
  getProjectDataForSave: () => {
    items: CanvasItem[]
    viewport: ViewportState
    meta: ProjectMeta
    canvasLocked: boolean
  }
}

export const useCanvasStore = create<CanvasState>((set, get) => ({
  items: [],
  selectedIds: [],
  viewport: DEFAULT_VIEWPORT,
  canvasLocked: false,
  clipboard: [],
  currentProjectPath: null,
  isDirty: false,
  projectMeta: null,
  imageEditModeId: null,
  _past: [],
  _future: [],
  videoPlaybackRates: new Map(),

  setSelectedPlaybackRate: (rate) => {
    const { items, selectedIds, videoPlaybackRates } = get()
    if (!selectedIds.length) return false
    const selected = new Set(selectedIds)
    const videos = items.filter(item => item.type === 'video' && selected.has(item.id))
    if (!videos.length) return false
    if (videos.some(item => (videoPlaybackRates.get(item.id) ?? 1) !== rate)) {
      const rates = new Map(videoPlaybackRates)
      for (const item of videos) {
        if (rate === 1) rates.delete(item.id)
        else rates.set(item.id, rate)
      }
      set({ videoPlaybackRates: rates })
    }
    return true
  },

  setImageEditModeId: (id) => {
    if (id) {
      const state = get()
      const item = state.items.find((candidate) => candidate.id === id)
      if (state.canvasLocked || item?.locked) return
    }
    set({ imageEditModeId: id })
  },

  setCanvasLocked: (locked) =>
    set((state) => {
      if (state.canvasLocked === locked) return {}
      return {
        canvasLocked: locked,
        imageEditModeId: locked ? null : state.imageEditModeId,
        isDirty: true,
      }
    }),

  setItemsLocked: (ids, locked) => {
    const idSet = new Set(ids)
    if (idSet.size === 0) return
    set((state) => {
      const changed = state.items.some((item) => idSet.has(item.id) && !!item.locked !== locked)
      if (!changed) return {}
      return {
        _past: pushPast(state._past, state.items),
        items: state.items.map((item) => (idSet.has(item.id) ? { ...item, locked } : item)),
        imageEditModeId:
          locked && state.imageEditModeId && idSet.has(state.imageEditModeId)
            ? null
            : state.imageEditModeId,
        isDirty: true,
        _future: [],
      }
    })
  },

  addItem: (item) => {
    get().addItems([item])
  },

  addItems: (items) => {
    if (!items.length) return
    if (get().canvasLocked) return
    set((state) => ({
      _past: pushPast(state._past, state.items),
      items: [...state.items, ...items],
      isDirty: true,
      _future: [],
    }))
  },

  updateItem: (id, updates) =>
    set((state) => ({
      items: state.items.map((item) =>
        item.id === id ? { ...item, ...updates } : item,
      ),
      isDirty: true,
    })),

  updateItemsBatch: (updates, options) => {
    if (!updates.length) return
    const {
      markDirty = true,
      recordHistory = false,
      clearFuture = recordHistory,
    } = options ?? {}
    const updateMap = new Map(updates.map((entry) => [entry.id, entry.updates]))
    set((state) => ({
      ...(recordHistory ? { _past: pushPast(state._past, state.items) } : {}),
      items: state.items.map((item) => {
        const next = updateMap.get(item.id)
        return next ? { ...item, ...next } : item
      }),
      ...(markDirty ? { isDirty: true } : {}),
      ...(clearFuture ? { _future: [] } : {}),
    }))
  },

  replaceItems: (items, options) => {
    const {
      markDirty = true,
      recordHistory = false,
      clearFuture = recordHistory,
      selectedIds,
      imageEditModeId,
    } = options ?? {}
    set((state) => ({
      ...(recordHistory ? { _past: pushPast(state._past, state.items) } : {}),
      items,
      ...(selectedIds !== undefined ? { selectedIds } : {}),
      ...(imageEditModeId !== undefined ? { imageEditModeId } : {}),
      ...(markDirty ? { isDirty: true } : {}),
      ...(clearFuture ? { _future: [] } : {}),
    }))
  },

  removeItem: (id) => {
    const state = get()
    const item = state.items.find((candidate) => candidate.id === id)
    if (state.canvasLocked || !item || item.locked) return
    set((state) => ({
      _past: pushPast(state._past, state.items),
      items: state.items.filter((item) => item.id !== id),
      selectedIds: state.selectedIds.filter((sid) => sid !== id),
      imageEditModeId: state.imageEditModeId === id ? null : state.imageEditModeId,
      isDirty: true,
      _future: [],
    }))
  },

  removeItems: (ids) => {
    const current = get()
    if (current.canvasLocked) return
    const idSet = new Set(
      ids.filter((id) => current.items.some((item) => item.id === id && !item.locked)),
    )
    if (idSet.size === 0) return
    set((state) => ({
      _past: pushPast(state._past, state.items),
      items: state.items.filter((item) => !idSet.has(item.id)),
      selectedIds: state.selectedIds.filter((sid) => !idSet.has(sid)),
      imageEditModeId:
        state.imageEditModeId && idSet.has(state.imageEditModeId) ? null : state.imageEditModeId,
      isDirty: true,
      _future: [],
    }))
  },

  clearSelection: () => set({ selectedIds: [] }),

  selectOne: (id) => set({ selectedIds: [id] }),

  applySelection: (ids, mode) => {
    const { selectedIds } = get()
    const candidates = new Set(ids)
    const next = mode === 'add' ? [...new Set([...selectedIds, ...ids])] :
      mode === 'subtract' ? selectedIds.filter(id => !candidates.has(id)) : [...candidates]
    if (next.length !== selectedIds.length || next.some((id, i) => id !== selectedIds[i])) set({ selectedIds: next })
  },

  setSelection: (ids) => set({ selectedIds: [...ids] }),

  setViewport: (v) =>
    set((state) => ({ viewport: { ...state.viewport, ...v } })),

  resetViewport: () =>
    set({ viewport: DEFAULT_VIEWPORT }),

  frameAllItemsInViewport: (containerWidth, containerHeight) => {
    const state = get()
    const { items } = state
    if (items.length === 0) return

    const pad = 56
    let minX = Infinity
    let minY = Infinity
    let maxX = -Infinity
    let maxY = -Infinity
    for (const it of items) {
      minX = Math.min(minX, it.x)
      minY = Math.min(minY, it.y)
      maxX = Math.max(maxX, it.x + it.width)
      maxY = Math.max(maxY, it.y + it.height)
    }

    const bw = Math.max(1, maxX - minX)
    const bh = Math.max(1, maxY - minY)
    const cx = (minX + maxX) / 2
    const cy = (minY + maxY) / 2

    const cw = Math.max(1, containerWidth)
    const ch = Math.max(1, containerHeight)
    const availW = Math.max(1, cw - 2 * pad)
    const availH = Math.max(1, ch - 2 * pad)

    let scale = Math.min(availW / bw, availH / bh)
    scale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, scale))

    const x = cw / 2 - cx * scale
    const y = ch / 2 - cy * scale

    set({ viewport: { x, y, scale } })
  },

  frameItemInViewport: (id, containerWidth, containerHeight, pad = 24) => {
    const state = get()
    const item = state.items.find((i) => i.id === id)
    if (!item) return

    const cw = Math.max(1, containerWidth)
    const ch = Math.max(1, containerHeight)
    const availW = Math.max(1, cw - 2 * pad)
    const availH = Math.max(1, ch - 2 * pad)

    const bw = Math.max(1, item.width)
    const bh = Math.max(1, item.height)
    const cx = item.x + item.width / 2
    const cy = item.y + item.height / 2

    let scale = Math.min(availW / bw, availH / bh)
    scale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, scale))

    const x = cw / 2 - cx * scale
    const y = ch / 2 - cy * scale

    set({ viewport: { x, y, scale } })
  },

  layoutMediaRow: () => {
    const state = get()
    if (state.canvasLocked) return
    const selectionSet = new Set(state.selectedIds)
    const canMove = (item: CanvasItem) =>
      !item.locked && (selectionSet.size > 0 ? selectionSet.has(item.id) : true)
    const videos = state.items.filter(
      (i): i is Extract<CanvasItem, { type: 'video' }> => i.type === 'video' && canMove(i),
    )
    const images = state.items.filter(
      (i): i is Extract<CanvasItem, { type: 'image' }> => i.type === 'image' && canMove(i),
    )
    if (videos.length === 0 && images.length === 0) return

    const media = [...videos, ...images]
    const anchorX = Math.min(...media.map((m) => m.x))
    const anchorY = Math.min(...media.map((m) => m.y))

    const pos = new Map<string, { x: number; y: number }>()

    const packRows = (tiles: typeof media, startY: number): number => {
      const sorted = sortByCanvasReadingOrder(tiles)
      let y = startY
      for (let i = 0; i < sorted.length; i += LAYOUT_ROW_CAP) {
        const row = sorted.slice(i, i + LAYOUT_ROW_CAP)
        let x = anchorX
        let rowH = 0
        for (const t of row) {
          pos.set(t.id, { x, y })
          rowH = Math.max(rowH, t.height)
          x += t.width + ROW_GAP
        }
        y += rowH + ROW_GAP
      }
      return y
    }

    let nextY = anchorY
    if (videos.length > 0) {
      nextY = packRows(videos, anchorY)
    }
    if (images.length > 0) {
      const imageStartY = videos.length > 0 ? nextY + LAYOUT_SECTION_GAP : anchorY
      packRows(images, imageStartY)
    }

    set((state) => ({
      _past: pushPast(state._past, state.items),
      items: state.items.map((item) => {
        const next = pos.get(item.id)
        return next ? { ...item, x: next.x, y: next.y } : item
      }),
      isDirty: true,
      _future: [],
    }))
  },

  sortVideosByFileName: () => {
    const state = get()
    if (state.canvasLocked) return

    const selected = new Set(state.selectedIds)
    const videos = state.items.filter(
      (item): item is Extract<CanvasItem, { type: 'video' }> =>
        item.type === 'video' && !item.locked &&
        (selected.size === 0 || selected.has(item.id)),
    )
    if (videos.length === 0) return

    const anchorX = Math.min(...videos.map((item) => item.x))
    const anchorY = Math.min(...videos.map((item) => item.y))
    const sorted = sortByCanvasReadingOrder(videos).sort((a, b) =>
      fileNameCollator.compare(a.fileName.split(/[/\\]/).pop() ?? a.fileName, b.fileName.split(/[/\\]/).pop() ?? b.fileName),
    )
    const positions = new Map<string, { x: number; y: number }>()
    let y = anchorY
    let right = anchorX
    for (let i = 0; i < sorted.length; i += NAME_SORT_ROW_CAP) {
      const row = sorted.slice(i, i + NAME_SORT_ROW_CAP)
      let x = anchorX
      let rowHeight = 0
      for (const item of row) {
        positions.set(item.id, { x, y })
        right = Math.max(right, x + item.width)
        rowHeight = Math.max(rowHeight, item.height)
        x += item.width + ROW_GAP
      }
      y += rowHeight + ROW_GAP
    }

    // Move the sorted block below untouched media/notes if its new layout would cover them.
    const movingIds = new Set(videos.map((item) => item.id))
    const obstacles = state.items.filter((item) =>
      item.type !== 'backdrop' && !movingIds.has(item.id) &&
      item.x < right && item.x + item.width > anchorX,
    )
    let shiftY = 0
    for (;;) {
      const collision = obstacles.filter((item) =>
        item.y < y + shiftY && item.y + item.height > anchorY + shiftY,
      )
      if (collision.length === 0) break
      shiftY = Math.max(...collision.map((item) => item.y + item.height + ROW_GAP - anchorY))
    }

    const changed = videos.some((item) => {
      const next = positions.get(item.id)!
      return item.x !== next.x || item.y !== next.y + shiftY
    })
    if (!changed) return

    set((current) => ({
      _past: pushPast(current._past, current.items),
      items: current.items.map((item) => {
        const next = positions.get(item.id)
        return next ? { ...item, x: next.x, y: next.y + shiftY } : item
      }),
      isDirty: true,
      _future: [],
    }))
  },

  gridAlignTiles: () => {
    const state = get()
    if (state.canvasLocked) return
    const selectionSet = new Set(state.selectedIds)

    const isTile = (i: CanvasItem) => i.type === 'video' || i.type === 'image' || i.type === 'note'
    const canMove = (i: CanvasItem) => {
      if (!isTile(i)) return false
      if (i.locked) return false
      return selectionSet.size > 0 ? selectionSet.has(i.id) : true
    }

    const movable = state.items.filter(canMove)
    if (movable.length === 0) return

    const movableSet = new Set(movable.map((m) => m.id))

    const rectsOverlap = (
      ax: number,
      ay: number,
      aw: number,
      ah: number,
      bx: number,
      by: number,
      bw: number,
      bh: number,
    ): boolean => ax < bx + bw && ax + aw > bx && ay < by + bh && ay + ah > by

    // Obstacles are all non-moved tiles (notes/images/videos). Backdrops are allowed to overlap.
    const occupied: Array<{ x: number; y: number; w: number; h: number }> = state.items
      .filter((i) => !movableSet.has(i.id) && isTile(i))
      .map((i) => ({ x: i.x, y: i.y, w: i.width, h: i.height }))

    const placed = new Map<string, { x: number; y: number }>()
    const sorted = sortByCanvasReadingOrder(movable)
    const { gridSizeX, gridSizeY } = useUiStore.getState()
    const snapX = Math.max(8, Math.round(gridSizeX))
    const snapY = Math.max(8, Math.round(gridSizeY))

    for (const t of sorted) {
      const baseX = Math.round(t.x / snapX) * snapX
      const baseY = Math.round(t.y / snapY) * snapY

      const canPlaceAt = (x: number, y: number) =>
        !occupied.some((o) => rectsOverlap(x, y, t.width, t.height, o.x, o.y, o.w, o.h))

      // 1) Prefer keeping original position.
      if (canPlaceAt(baseX, baseY)) {
        placed.set(t.id, { x: baseX, y: baseY })
        occupied.push({ x: baseX, y: baseY, w: t.width, h: t.height })
        continue
      }

      // 2) Minimal nudge search around current spot (keeps layout, only resolves overlaps).
      // Uses a perimeter spiral in ROW_GAP steps: tends to produce row/column adjustments.
      const stepX = snapX
      const stepY = snapY
      const maxR = 40 // 40 * 16px = 640px search radius cap
      let found: { x: number; y: number } | null = null

      for (let r = 1; r <= maxR && !found; r++) {
        const dx = r * stepX
        const dy = r * stepY
        // Perimeter points around the base position.
        for (let s = -r; s <= r && !found; s++) {
          const sx = s * stepX
          const sy = s * stepY
          const candidates = [
            { x: baseX + dx, y: baseY + sy },
            { x: baseX - dx, y: baseY + sy },
            { x: baseX + sx, y: baseY + dy },
            { x: baseX + sx, y: baseY - dy },
          ]
          for (const c of candidates) {
            if (canPlaceAt(c.x, c.y)) {
              found = c
              break
            }
          }
        }
      }

      // If we can't find a nearby spot, keep current position (safer than moving far away).
      if (!found) continue
      placed.set(t.id, found)
      occupied.push({ x: found.x, y: found.y, w: t.width, h: t.height })
    }

    if (placed.size === 0) return

    set((state) => ({
      _past: pushPast(state._past, state.items),
      items: state.items.map((item) => {
        if (!movableSet.has(item.id)) return item
        const next = placed.get(item.id)
        return next ? { ...item, x: next.x, y: next.y } : item
      }),
      isDirty: true,
      _future: [],
    }))
  },

  undo: () =>
    set((state) => {
      if (state._past.length === 0) return {}
      const previous = state._past[state._past.length - 1]
      const current = state.items
      return {
        items: previous,
        _past: state._past.slice(0, -1),
        _future: [...state._future, current],
        selectedIds: [],
        imageEditModeId: null,
        isDirty: true,
      }
    }),

  redo: () =>
    set((state) => {
      if (state._future.length === 0) return {}
      const next = state._future[state._future.length - 1]
      const current = state.items
      return {
        items: next,
        _future: state._future.slice(0, -1),
        _past: [...state._past, current],
        selectedIds: [],
        imageEditModeId: null,
        isDirty: true,
      }
    }),

  setClipboard: (items) => set({ clipboard: items }),

  pasteClipboard: (atX, atY, offsetX = 30, offsetY = 30) => {
    const { clipboard, canvasLocked } = get()
    if (canvasLocked) return
    if (!clipboard.length) return

    const originX = Math.min(...clipboard.map((i) => i.x))
    const originY = Math.min(...clipboard.map((i) => i.y))
    const pasteIdPrefix = `paste-${Date.now()}`

    const pastedItems: CanvasItem[] = clipboard.map((src, idx) => ({
      ...src,
      id: `${src.type}-${pasteIdPrefix}-${idx}`,
      x: atX + offsetX + (src.x - originX),
      y: atY + offsetY + (src.y - originY),
    }))
    const pastedIds = pastedItems.map((item) => item.id)

    set((state) => ({
      _past: pushPast(state._past, state.items),
      items: [...state.items, ...pastedItems],
      selectedIds: pastedIds,
      isDirty: true,
      _future: [],
    }))
  },

  duplicateSelection: () => {
    const state = get()
    if (state.canvasLocked) return
    const idSet = new Set(state.selectedIds)
    if (idSet.size === 0) return
    const toDup = state.items.filter((i) => idSet.has(i.id) && !i.locked)
    if (toDup.length === 0) return

    const prefix = `dup-${Date.now()}`
    const offsetX = 32
    const offsetY = 32

    const newItems: CanvasItem[] = toDup.map((src, idx) => ({
      ...src,
      id: `${src.type}-${prefix}-${idx}`,
      x: src.x + offsetX,
      y: src.y + offsetY,
    }))
    const newIds = newItems.map((item) => item.id)

    set((state) => ({
      _past: pushPast(state._past, state.items),
      items: [...state.items, ...newItems],
      selectedIds: newIds,
      isDirty: true,
      _future: [],
    }))
  },

  setCurrentProjectPath: (path) => set({ currentProjectPath: path }),

  markDirty: () =>
    set((state) => (state.isDirty ? state : { isDirty: true })),

  markSaved: (path) =>
    set((state) => ({
      currentProjectPath: path !== undefined ? path : state.currentProjectPath,
      isDirty: false,
    })),

  syncSavedProjectState: (project, projectPath) =>
    set((state) => {
      const nextIdSet = new Set(project.items.map((item) => item.id))
      const selectedIds = state.selectedIds.filter((id) => nextIdSet.has(id))
      const imageEditModeId =
        state.imageEditModeId && nextIdSet.has(state.imageEditModeId)
          ? state.imageEditModeId
          : null

      return {
        items: project.items,
        viewport: project.viewport,
        canvasLocked: project.canvasLocked ?? false,
        selectedIds,
        currentProjectPath: projectPath,
        projectMeta: project.meta,
        imageEditModeId,
        isDirty: false,
      }
    }),

  loadProjectState: (project, projectPath) => {
    set({
      items: project.items,
      viewport: project.viewport,
      canvasLocked: project.canvasLocked ?? false,
      selectedIds: [],
      clipboard: [],
      videoPlaybackRates: new Map(),
      _past: [],
      _future: [],
      currentProjectPath: projectPath,
      projectMeta: project.meta,
      imageEditModeId: null,
      isDirty: false,
    })
    queueMicrotask(() => {
      requestMediaWarmup()
    })
  },

  getProjectDataForSave: () => {
    const state = get()
    const now = new Date().toISOString()
    const createdAt = state.projectMeta?.createdAt ?? now
    const meta: ProjectMeta = {
      createdAt,
      updatedAt: now,
    }
    set({ projectMeta: meta })
    return {
      items: normalizeBackdropAttachments(state.items),
      viewport: state.viewport,
      meta,
      canvasLocked: state.canvasLocked,
    }
  },
}))
