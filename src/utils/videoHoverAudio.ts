import { videoRegistry } from './videoRegistry'

let hoverAudioEnabled = true
let hoveredVideo: HTMLVideoElement | null = null
const listeners = new Set<() => void>()
export const getVideoHoverAudioEnabled = () => hoverAudioEnabled
export function subscribeVideoHoverAudio(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}
function muteAllExcept(activeVideo: HTMLVideoElement | null): void {
  for (const video of videoRegistry.values()) video.muted = video !== activeVideo
}
export function beginVideoHoverAudio(video: HTMLVideoElement): void {
  hoveredVideo = video
  if (hoverAudioEnabled && video.volume === 0) video.volume = 1
  muteAllExcept(hoverAudioEnabled ? video : null)
}
export function endVideoHoverAudio(video: HTMLVideoElement): void {
  video.muted = true
  if (hoveredVideo === video) hoveredVideo = null
}
export function setVideoHoverAudioEnabled(enabled: boolean): boolean {
  hoverAudioEnabled = enabled
  const activeVideo = enabled && hoveredVideo && Array.from(videoRegistry.values()).includes(hoveredVideo) ? hoveredVideo : null
  if (activeVideo && activeVideo.volume === 0) activeVideo.volume = 1
  muteAllExcept(activeVideo)
  for (const listener of listeners) listener()
  return hoverAudioEnabled
}
export function toggleVideoHoverAudioEnabled(): boolean {
  return setVideoHoverAudioEnabled(!hoverAudioEnabled)
}
