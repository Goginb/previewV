import { useEffect, useState } from 'react'
import { mediaUrlToLocalPath } from '../utils/projectSerializer'
import type { VideoFrameInfo } from '../utils/videoFrames'

export function useVideoFrameInfo(srcUrl: string, active: boolean): VideoFrameInfo | null {
  const sourcePath = mediaUrlToLocalPath(srcUrl)
  const [resolved, setResolved] = useState<{ path: string; info: VideoFrameInfo | null }>()
  useEffect(() => {
    if (!active || !sourcePath) return
    const getInfo = window.electronAPI?.projectAPI.getVideoFrameInfo
    if (!getInfo) return
    let disposed = false
    void getInfo(sourcePath).then(info => { if (!disposed) setResolved({ path: sourcePath, info }) }).catch(() => {})
    return () => { disposed = true }
  }, [sourcePath, active])
  return resolved?.path === sourcePath ? resolved.info : null
}