export interface VideoFrameInfo {
  fps: number
  frameCount: number
  duration: number
  /** Presentation timestamps relative to the first frame, for variable frame rates. */
  timestamps?: number[]
}

export function parseFrameRate(value: unknown): number {
  if (typeof value !== 'string' && typeof value !== 'number') return 0
  const parts = String(value).split('/')
  const rate = Number(parts[0]) / (parts.length > 1 ? Number(parts[1]) : 1)
  return Number.isFinite(rate) && rate > 0 ? rate : 0
}

export function frameAtTime(time: number, info: VideoFrameInfo): number {
  const safeTime = Number.isFinite(time) ? Math.max(0, time) : 0
  if (info.timestamps?.length) {
    let left = 0
    let right = info.timestamps.length
    while (left < right) {
      const mid = Math.floor((left + right) / 2)
      if (info.timestamps[mid]! <= safeTime + 0.000001) left = mid + 1
      else right = mid
    }
    return Math.min(info.frameCount, Math.max(1, left))
  }
  return Math.min(info.frameCount, Math.max(1, Math.floor(safeTime * info.fps + 0.000001) + 1))
}

export function timeForFrame(frame: number, info: VideoFrameInfo): number {
  const index = Math.max(0, Math.min(info.frameCount - 1, Math.round(frame) - 1))
  const time = info.timestamps?.[index] ?? index / info.fps
  // Seek inside the presentation interval, avoiding decoder rounding at its boundary.
  const nextTime = info.timestamps?.[index + 1] ?? (info.timestamps ? info.duration : (index + 1) / info.fps)
  return time + Math.max(0, Math.min((nextTime - time) / 2, 0.02))
}