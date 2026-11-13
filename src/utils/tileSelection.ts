export type SelectionMode = 'replace' | 'add' | 'subtract'

export function tileSelectionMode(event: Pick<MouseEvent, 'shiftKey' | 'ctrlKey' | 'metaKey'>): SelectionMode {
  if (event.ctrlKey || event.metaKey) return 'subtract'
  return event.shiftKey ? 'add' : 'replace'
}

export const TILE_SELECTION_HOTKEYS = [
  { keys: 'Shift + клик / рамка', action: 'Добавить плитки к выделению' },
  { keys: 'Ctrl + клик / рамка', action: 'Убрать плитки из выделения' },
] as const
