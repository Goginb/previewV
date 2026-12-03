export type FrameStepDirection = -1 | 1

/** A single Canvas listener dispatches to each mounted player's own frame stepping logic. */
export const videoFrameStepRegistry = new Map<string, (direction: FrameStepDirection) => boolean>()

/** Physical keys are stable across layouts; Slash is the separate search key after Ю. */
export function frameStepDirectionForKey(event: Pick<KeyboardEvent, 'code' | 'ctrlKey' | 'metaKey' | 'altKey' | 'isComposing'>): FrameStepDirection | null {
  if (event.ctrlKey || event.metaKey || event.altKey || event.isComposing) return null
  if (event.code === 'Comma') return -1
  if (event.code === 'Period') return 1
  return null
}

export const VIDEO_FRAME_STEP_HOTKEYS = [
  { keys: ', / Б / <', action: 'Предыдущий кадр видео или монтажа' },
  { keys: '. / Ю / >', action: 'Следующий кадр видео или монтажа' },
] as const
