export interface VideoAudioResult {
  status: 'ready' | 'no-audio' | 'error'
  path?: string
}
