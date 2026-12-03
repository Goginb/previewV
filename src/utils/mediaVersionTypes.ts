export interface MediaVersionUpdate {
  /** Most recent version already on the board. Earlier comparison tiles stay in place. */
  sourcePaths: string[]
  latestPath: string
}

export interface MediaVersionScan {
  updates: MediaVersionUpdate[]
  unavailableDirectories: number
}

export const MEDIA_VERSION_HOTKEYS = [
  { keys: 'Alt+↑ / Alt+↓', action: 'Следующая / предыдущая версия выделенного шота' },
  { keys: 'F5', action: 'Обновить до последней версии на месте' },
  { keys: 'F6', action: 'Добавить последнюю версию рядом с прежней' },
  { keys: 'F7', action: 'Сравнить две плитки или одну с предыдущей версией / ПРМ' },
] as const
