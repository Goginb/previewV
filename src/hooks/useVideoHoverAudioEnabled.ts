import { useSyncExternalStore } from 'react'
import { getVideoHoverAudioEnabled, subscribeVideoHoverAudio } from '../utils/videoHoverAudio'
export function useVideoHoverAudioEnabled(): boolean {
  return useSyncExternalStore(subscribeVideoHoverAudio, getVideoHoverAudioEnabled)
}
