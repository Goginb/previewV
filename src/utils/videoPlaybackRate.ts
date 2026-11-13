const RATES = [0.5, 1, 2, 3, 4] as const

export function playbackRateForKey(event: Pick<KeyboardEvent, 'code' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey' | 'isComposing'>): number | null {
  if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey || event.isComposing) return null
  const digit = /^Numpad([0-4])$/.exec(event.code)?.[1]
  return digit === undefined ? null : RATES[Number(digit)]
}

export const VIDEO_RATE_HOTKEY = {
  keys: 'Num 0–4',
  action: 'Скорость выделенных видео: 0 — 0,5×, 1 — 1×, 2 — 2×, 3 — 3×, 4 — 4×',
} as const
