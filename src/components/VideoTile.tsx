import React, { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Rnd } from 'react-rnd'
import { useCanvasStore } from '../store/canvasStore'
import { tileSelectionMode } from '../utils/tileSelection'
import { useVideoColorStore } from '../store/videoColorStore'
import { videoRegistry } from '../utils/videoRegistry'
import { videoFrameStepRegistry } from '../utils/videoFrameStep'
import { tileDomRegistry } from '../utils/tileDomRegistry'
import { collectLiveDragTargets } from '../utils/liveDragTargets'
import { createLiveDragPreview, trackDragPointer } from '../utils/liveDragPreview'
import { setVideoUserPausedByUser, videoUserPausedIds } from '../utils/videoUserPausedRegistry'
import { videoTileSizeFromVideo } from '../utils/tileSizing'
import { getVideoPlaybackSuspended } from '../utils/videoGlobalPlayback'
import { setManualPlaybackAllowedInSuspended, isManualPlaybackAllowedInSuspended } from '../utils/videoSuspendedManualAllowRegistry'
import type { VideoItem } from '../types'
import { computeAttachedItemIds } from '../utils/backdrops'
import { localPathToMediaUrl, mediaUrlToLocalPath } from '../utils/projectSerializer'
import { beginVideoHoverAudio, endVideoHoverAudio, toggleVideoHoverAudioEnabled } from '../utils/videoHoverAudio'
import { useVideoHoverAudioEnabled } from '../hooks/useVideoHoverAudioEnabled'
import { useVideoFrameInfo } from '../hooks/useVideoFrameInfo'
import { frameAtTime, timeForFrame } from '../utils/videoFrames'

interface VideoTileProps {
  tile: VideoItem
  scale: number
  isSelected: boolean
  isHidden?: boolean
  isFarZoomMode?: boolean
  shouldLoadVideo?: boolean
}

function areVideoTilePropsEqual(a: VideoTileProps, b: VideoTileProps): boolean {
  return (
    a.tile === b.tile &&
    a.scale === b.scale &&
    a.isSelected === b.isSelected &&
    (a.isHidden ?? false) === (b.isHidden ?? false) &&
    (a.isFarZoomMode ?? false) === (b.isFarZoomMode ?? false) &&
    (a.shouldLoadVideo ?? true) === (b.shouldLoadVideo ?? true)
  )
}

function formatTime(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return '0:00'
  const s = Math.floor(sec % 60)
  const m = Math.floor(sec / 60)
  return `${m}:${s.toString().padStart(2, '0')}`
}

function getVideoDuration(v: HTMLVideoElement, durationState: number): number {
  const d = v.duration
  if (Number.isFinite(d) && d > 0 && d !== Infinity) return d
  if (Number.isFinite(durationState) && durationState > 0) return durationState
  return 0
}

/** px sizes from store — avoids flex/% height collapse when canvas world layer is 0×0 */
const TITLE_H = 24
const CONTROLS_H = 34
const DEFAULT_VIDEO_UI_COLOR = '#6366f1'
const DEFAULT_FRAME_DURATION = 1 / 24
const MIN_FRAME_DURATION = 1 / 120
const MAX_FRAME_DURATION = 1 / 8
const CLICK_SUPPRESS_AFTER_DRAG_MS = 180

function hexToRgba(hex: string, alpha: number): string {
  const h = hex.replace('#', '').trim()
  const full = h.length === 3 ? h.split('').map((c) => c + c).join('') : h
  const v = Number.parseInt(full, 16)
  /* eslint-disable no-bitwise */
  const r = (v >> 16) & 255
  const g = (v >> 8) & 255
  const b = v & 255
  /* eslint-enable no-bitwise */
  return `rgba(${r}, ${g}, ${b}, ${alpha})`
}

function mixTowardWhite(hex: string, amount01: number): string {
  const h = hex.replace('#', '').trim()
  const full = h.length === 3 ? h.split('').map((c) => c + c).join('') : h
  const v = Number.parseInt(full, 16)
  /* eslint-disable no-bitwise */
  const r = (v >> 16) & 255
  const g = (v >> 8) & 255
  const b = v & 255
  /* eslint-enable no-bitwise */
  const a = Math.max(0, Math.min(1, amount01))
  const nr = Math.round(r + (255 - r) * a)
  const ng = Math.round(g + (255 - g) * a)
  const nb = Math.round(b + (255 - b) * a)
  return `#${[nr, ng, nb].map((x) => x.toString(16).padStart(2, '0')).join('')}`
}

export const VideoTile = memo(function VideoTile({ tile, scale, isSelected, isHidden, isFarZoomMode, shouldLoadVideo }: VideoTileProps) {
  const videoRef = useRef<HTMLVideoElement>(null)
  const trackRef = useRef<HTMLDivElement>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  const scrubRef = useRef(false)
  const wasPlayingBeforeScrubRef = useRef(false)
  const endScrubRef = useRef<() => void>(() => {})
  const frameDurationRef = useRef(DEFAULT_FRAME_DURATION)
  const lastFrameSampleRef = useRef<null | { mediaTime: number; presentedFrames: number }>(null)
  const recoveryCooldownUntilRef = useRef(0)
  const recoveryTimeoutRef = useRef<number | null>(null)
  const savedTimeRef = useRef(0)
  const audioEnabled = useVideoHoverAudioEnabled()
  const audioHoveredRef = useRef(false)
  const [audioHovered, setAudioHovered] = useState(false)
  const [audioStatus, setAudioStatus] = useState<'idle' | 'checking' | 'ready' | 'no-audio' | 'error'>('idle')
  const repairedAudioSrcRef = useRef('')
  const restorePlayingRef = useRef(false)
  const mediaActive = (shouldLoadVideo ?? true) && !isHidden && !isFarZoomMode
  const [previewFrame, setPreviewFrame] = useState<{ source: string; url: string }>()

  const [currentTime, setCurrentTime] = useState(0)
  const [duration, setDuration] = useState(0)
  const [paused, setPaused] = useState(true)
  const [activeSrcUrl, setActiveSrcUrl] = useState(tile.srcUrl)
  const [presentedSource,setPresentedSource] = useState('')
  const switchingPoster = mediaActive && presentedSource !== activeSrcUrl && previewFrame?.source !== activeSrcUrl ? previewFrame?.url : undefined
  const poster = previewFrame?.source === activeSrcUrl ? previewFrame.url : undefined
  const activeSrcUrlRef = useRef(tile.srcUrl)
  const frameInfo = useVideoFrameInfo(activeSrcUrl, mediaActive)
  const failedSrcUrlsRef = useRef<Set<string>>(new Set())

  const updateItem = useCanvasStore((s) => s.updateItem)
  const updateItemsBatch = useCanvasStore((s) => s.updateItemsBatch)
  const selectOne = useCanvasStore((s) => s.selectOne)
  const applySelection = useCanvasStore((s) => s.applySelection)
  const canvasLocked = useCanvasStore((s) => s.canvasLocked)
  const playbackRate = useCanvasStore(s => s.videoPlaybackRates.get(tile.id) ?? 1)
  const brightness = useVideoColorStore((s) => s.brightness)
  const gamma = useVideoColorStore((s) => s.gamma)
  const suppressClickUntilRef = useRef(0)
  const dragOriginsRef = useRef<Map<string, { x: number; y: number }> | null>(null)
  const dragPreviewRef = useRef<ReturnType<typeof createLiveDragPreview> | null>(null)
  const dragPointerRef = useRef<ReturnType<typeof trackDragPointer> | null>(null)
  useEffect(() => () => { dragPreviewRef.current?.clear(); dragPointerRef.current?.clear() }, [])
  const durationRef = useRef(0)
  const srcCandidates = useMemo(() => {
    const out: string[] = []
    const pushUnique = (v: string | undefined) => {
      if (!v) return
      const normalized = v.trim()
      if (!normalized || out.includes(normalized)) return
      out.push(normalized)
    }
    const proxySrcFromPath = tile.proxyFilePath ? localPathToMediaUrl(tile.proxyFilePath) : ''
    const sourceSrcFromPath = tile.sourceFilePath ? localPathToMediaUrl(tile.sourceFilePath) : ''
    const hasExplicitProxy =
      !!proxySrcFromPath && (!tile.proxyForSourcePath || tile.proxyForSourcePath === tile.sourceFilePath)

    // For ProRes flow, keep proxy first and avoid auto-fallback to original source path.
    if (hasExplicitProxy) {
      pushUnique(proxySrcFromPath)
      pushUnique(tile.srcUrl)
      return out
    }

    pushUnique(tile.srcUrl)
    pushUnique(sourceSrcFromPath)
    return out
  }, [tile.proxyFilePath, tile.proxyForSourcePath, tile.sourceFilePath, tile.srcUrl])

  useEffect(() => {
    if (!audioEnabled || !audioHovered || !mediaActive || activeSrcUrl === repairedAudioSrcRef.current) return
    const playbackPath = mediaUrlToLocalPath(activeSrcUrl)
    if (!playbackPath) return
    let cancelled = false
    const timer = setTimeout(async () => {
      setAudioStatus('checking')
      try {
        const result = await window.electronAPI?.projectAPI.prepareVideoAudio(tile.sourceFilePath || playbackPath, playbackPath)
        if (cancelled || !result) return
        setAudioStatus(result.status)
        if (result.status === 'ready' && result.path) {
          const src = localPathToMediaUrl(result.path)
          repairedAudioSrcRef.current = src
          if (src !== activeSrcUrl) setActiveSrcUrl(src)
        }
      } catch { if (!cancelled) setAudioStatus('error') }
    }, 350)
    return () => { cancelled = true; clearTimeout(timer) }
  }, [activeSrcUrl, audioEnabled, audioHovered, mediaActive, tile.sourceFilePath])

  // Smooth resize: while user drags resize handles, keep store in sync (throttled to rAF).
  const resizeRafRef = useRef<number>(0)
  const pendingResizeRef = useRef<null | { x: number; y: number; width: number; height: number }>(null)
  const resizeActiveRef = useRef(false)

  const scheduleResizeUpdate = useCallback(
    (next: { x: number; y: number; width: number; height: number }) => {
      if (!resizeActiveRef.current) return
      pendingResizeRef.current = next
      if (resizeRafRef.current) return
      resizeRafRef.current = requestAnimationFrame(() => {
        resizeRafRef.current = 0
        const p = pendingResizeRef.current
        pendingResizeRef.current = null
        if (!p) return
        updateItemsBatch(
          [{ id: tile.id, updates: { x: p.x, y: p.y, width: p.width, height: p.height } }],
          { markDirty: false, recordHistory: false },
        )
      })
    },
    [tile.id, updateItemsBatch],
  )
  useEffect(() => {
    durationRef.current = duration
  }, [duration])

  useEffect(() => {
    activeSrcUrlRef.current = activeSrcUrl
  }, [activeSrcUrl])

  useEffect(() => {
    const preferred = srcCandidates[0] ?? tile.srcUrl
    setActiveSrcUrl((prev) => {
      const normalizedPrev = (prev || '').trim()
      const previousFailed = normalizedPrev ? failedSrcUrlsRef.current.has(normalizedPrev) : false
      const keepCurrent = normalizedPrev && srcCandidates.includes(normalizedPrev) && !previousFailed
      return keepCurrent ? normalizedPrev : preferred
    })
  }, [srcCandidates, tile.srcUrl])

  useEffect(() => {
    failedSrcUrlsRef.current.clear()
  }, [tile.id, tile.sourceFilePath, tile.srcUrl])

  useEffect(() => {
    const v = videoRef.current
    if (!v) return

    const applyAspect = () => {
      // If we already applied aspect (or user resized manually), never auto-resize again.
      if (tile.aspectApplied) return
      
      const vw = v.videoWidth
      const vh = v.videoHeight
      if (!vw || !vh) return
      
      const next = videoTileSizeFromVideo(vw, vh)
      if (Math.abs(tile.width - next.width) > 2 || Math.abs(tile.height - next.height) > 2) {
        updateItem(tile.id, { width: next.width, height: next.height, aspectApplied: true })
      } else {
        updateItem(tile.id, { aspectApplied: true })
      }
    }

    v.addEventListener('loadedmetadata', applyAspect)
    v.addEventListener('loadeddata', applyAspect)
    if (!tile.aspectApplied) applyAspect()

    return () => {
      v.removeEventListener('loadedmetadata', applyAspect)
      v.removeEventListener('loadeddata', applyAspect)
    }
  }, [tile.id, tile.width, tile.height, tile.aspectApplied, updateItem])

  const syncFromVideo = useCallback(() => {
    const v = videoRef.current
    // Only guard: while user drags custom timeline (native range had seeking/React fights)
    if (!v || scrubRef.current) return
    // Keep the cached frame position while the source budget unloads this player.
    if (!v.hasAttribute('src')) { setPaused(true); return }

    const rawD = v.duration
    const dForState =
      Number.isFinite(rawD) && rawD > 0 && rawD !== Infinity ? rawD : 0

    setCurrentTime(v.currentTime)
    setDuration(dForState)
    setPaused(v.paused)
  }, [])

  useLayoutEffect(() => {
    const video = videoRef.current
    if (video) videoRegistry.set(tile.id, video)
    return () => {
      if (video) endVideoHoverAudio(video)
      videoRegistry.delete(tile.id)
      setVideoUserPausedByUser(tile.id, false)
    }
  }, [tile.id])

  useEffect(() => {
    const el = rootRef.current
    if (el) tileDomRegistry.set(tile.id, el)
    return () => {
      tileDomRegistry.delete(tile.id)
    }
  }, [tile.id])

  useEffect(() => {
    const v = videoRef.current
    if (!v) return
    const onPlay = () => {
      v.loop = true
      if (audioHoveredRef.current) beginVideoHoverAudio(v)
      setPaused(false)
    }
    const onPause = () => {
      // Chromium can wrap a paused seek at the final frame when loop is enabled.
      v.loop = false
      setPaused(true)
    }
    const onTime = () => syncFromVideo()
    const onMeta = () => syncFromVideo()
    v.addEventListener('play', onPlay)
    v.addEventListener('pause', onPause)
    v.addEventListener('timeupdate', onTime)
    v.addEventListener('loadedmetadata', onMeta)
    v.addEventListener('durationchange', onMeta)
    syncFromVideo()
    return () => {
      v.removeEventListener('play', onPlay)
      v.removeEventListener('pause', onPause)
      v.removeEventListener('timeupdate', onTime)
      v.removeEventListener('loadedmetadata', onMeta)
      v.removeEventListener('durationchange', onMeta)
    }
  }, [tile.id, syncFromVideo])

  useEffect(() => {
    const v = videoRef.current
    if (!v) return
    const logState = (eventName: string) => {
      const err = v.error
      const errorPart = err ? ` code=${String(err.code)} message=${err.message || 'n/a'}` : ''
      console.info(
        `[PreviewV][video-tile] id=${tile.id} event=${eventName} file="${tile.fileName}" source="${tile.sourceFilePath || ''}" activeSrc="${activeSrcUrlRef.current}" currentSrc="${v.currentSrc || ''}" t=${v.currentTime.toFixed(3)} dur=${Number.isFinite(v.duration) ? v.duration.toFixed(3) : 'NaN'} ready=${v.readyState} net=${v.networkState} size=${v.videoWidth}x${v.videoHeight}${errorPart}`,
      )
    }
    const trackedEvents = [
      'loadstart',
      'loadedmetadata',
      'loadeddata',
      'durationchange',
      'canplay',
      'canplaythrough',
      'play',
      'playing',
      'pause',
      'waiting',
      'stalled',
      'suspend',
      'emptied',
      'seeking',
      'seeked',
      'ended',
      'abort',
      'error',
    ] as const
    const handlers = trackedEvents.map((eventName) => {
      const handler = () => logState(eventName)
      v.addEventListener(eventName, handler)
      return { eventName, handler }
    })
    logState('mount')
    return () => {
      for (const { eventName, handler } of handlers) {
        v.removeEventListener(eventName, handler)
      }
      logState('unmount')
    }
  }, [tile.fileName, tile.id, tile.sourceFilePath])

  useEffect(() => {
    const v = videoRef.current as (HTMLVideoElement & {
      requestVideoFrameCallback?: (cb: (now: number, metadata: { mediaTime: number; presentedFrames: number }) => void) => number
      cancelVideoFrameCallback?: (handle: number) => void
    }) | null
    if (!v || typeof v.requestVideoFrameCallback !== 'function') return

    let disposed = false
    let callbackHandle = 0

    const requestNext = () => {
      if (disposed || !v.requestVideoFrameCallback) return
      callbackHandle = v.requestVideoFrameCallback((_, metadata) => {
        if (!scrubRef.current && !v.paused && !v.seeking) setCurrentTime(metadata.mediaTime)
        const prev = lastFrameSampleRef.current
        if (prev && metadata.presentedFrames > prev.presentedFrames) {
          const frameCount = metadata.presentedFrames - prev.presentedFrames
          const mediaDelta = metadata.mediaTime - prev.mediaTime
          if (Number.isFinite(mediaDelta) && mediaDelta > 0 && frameCount > 0) {
            const nextDuration = mediaDelta / frameCount
            if (nextDuration >= MIN_FRAME_DURATION && nextDuration <= MAX_FRAME_DURATION) {
              frameDurationRef.current = nextDuration
            }
          }
        }
        lastFrameSampleRef.current = {
          mediaTime: metadata.mediaTime,
          presentedFrames: metadata.presentedFrames,
        }
        requestNext()
      })
    }

    requestNext()
    return () => {
      disposed = true
      lastFrameSampleRef.current = null
      if (callbackHandle && typeof v.cancelVideoFrameCallback === 'function') {
        try {
          v.cancelVideoFrameCallback(callbackHandle)
        } catch {
          // ignore
        }
      }
    }
  }, [tile.id])

  const scheduleSyncAfterSeek = useCallback(() => {
    const v = videoRef.current
    if (!v) return
    const run = () => {
      if (scrubRef.current) return
      syncFromVideo()
    }
    if (v.seeking) {
      v.addEventListener('seeked', run, { once: true })
    } else {
      requestAnimationFrame(run)
    }
  }, [syncFromVideo])

  useLayoutEffect(() => {
    const video = videoRef.current
    if (!video) return
    video.defaultPlaybackRate = playbackRate
    video.playbackRate = playbackRate
  }, [playbackRate])

  useLayoutEffect(() => {
    const video = videoRef.current
    if (!video || !mediaActive) return
    const restoreTime = () => {
      if (savedTimeRef.current > 0) {
        const end = Number.isFinite(video.duration) ? Math.max(0, video.duration - 0.001) : savedTimeRef.current
        video.currentTime = Math.min(savedTimeRef.current, end)
      }
    }
    const restoreAudioAndPlayback = () => {
      if (audioHoveredRef.current) beginVideoHoverAudio(video)
      const resume = restorePlayingRef.current
      restorePlayingRef.current = false
      if (resume && !videoUserPausedIds.has(tile.id) &&
          (!getVideoPlaybackSuspended() || isManualPlaybackAllowedInSuspended(tile.id))) void video.play().catch(() => {})
    }
    let paint = 0
    const showFrame = () => {
      if (video.seeking || video.readyState < 2) return
      cancelAnimationFrame(paint)
      paint = requestAnimationFrame(() => { paint = requestAnimationFrame(() => setPresentedSource(activeSrcUrl)) })
    }
    const loadError = () => setPresentedSource(activeSrcUrl)
    video.addEventListener('loadeddata', showFrame)
    video.addEventListener('seeked', showFrame)
    video.addEventListener('error', loadError)
    video.addEventListener('loadeddata', restoreAudioAndPlayback)
    video.addEventListener('loadedmetadata', restoreTime, { once: true })
    video.src = activeSrcUrl
    video.load()
    return () => {
      cancelAnimationFrame(paint)
      video.removeEventListener('loadeddata', showFrame)
      video.removeEventListener('seeked', showFrame)
      video.removeEventListener('error', loadError)
      video.removeEventListener('loadedmetadata', restoreTime)
      video.removeEventListener('loadeddata', restoreAudioAndPlayback)
      restorePlayingRef.current = !video.paused
      savedTimeRef.current = Number.isFinite(video.currentTime) ? video.currentTime : 0
      if (video.readyState >= 2 && video.videoWidth > 0) {
        try {
          const canvas = document.createElement('canvas')
          const ratio = Math.min(320 / video.videoWidth, 180 / video.videoHeight, 1)
          canvas.width = Math.max(1, Math.round(video.videoWidth * ratio))
          canvas.height = Math.max(1, Math.round(video.videoHeight * ratio))
          canvas.getContext('2d')?.drawImage(video, 0, 0, canvas.width, canvas.height)
          setPreviewFrame({ source: activeSrcUrl, url: canvas.toDataURL('image/jpeg', 0.72) })
        } catch {
          // A cached preview is optional; releasing the decoder is still required.
        }
      }
      endVideoHoverAudio(video)
      video.pause()
      video.removeAttribute('src')
      video.load()
    }
  }, [activeSrcUrl, mediaActive, tile.id])

  useEffect(() => {
    const v = videoRef.current
    if (!v) return

    const clearRecoveryTimeout = () => {
      if (recoveryTimeoutRef.current !== null) {
        window.clearTimeout(recoveryTimeoutRef.current)
        recoveryTimeoutRef.current = null
      }
    }

    const attemptRecovery = (reason: string) => {
      if (!mediaActive || !v.hasAttribute('src')) return
      if (scrubRef.current) return

      const now = Date.now()
      if (now < recoveryCooldownUntilRef.current) return

      const savedTime = Number.isFinite(v.currentTime) ? v.currentTime : 0
      const shouldResume = !v.paused
      recoveryCooldownUntilRef.current = now + 2000

      const restore = () => {
        v.removeEventListener('loadeddata', restore)
        v.removeEventListener('canplay', restore)
        clearRecoveryTimeout()

        if (savedTime > 0) {
          try {
            const maxTime =
              Number.isFinite(v.duration) && v.duration > 0
                ? Math.max(0, v.duration - 0.001)
                : savedTime
            v.currentTime = Math.min(savedTime, maxTime)
          } catch {
            // ignore seek restore failures
          }
        }

        scheduleSyncAfterSeek()

        if (shouldResume) {
          if (getVideoPlaybackSuspended()) {
            setManualPlaybackAllowedInSuspended(tile.id, true)
          }
          void v.play().catch(() => {})
        }
      }

      v.addEventListener('loadeddata', restore, { once: true })
      v.addEventListener('canplay', restore, { once: true })

      clearRecoveryTimeout()
      recoveryTimeoutRef.current = window.setTimeout(() => {
        recoveryTimeoutRef.current = null
        restore()
      }, 1200)

      try {
        v.load()
      } catch {
        restore()
      }

      console.warn(`[PreviewV] Recovering video tile "${tile.fileName}" after ${reason}`)
    }

    const onLoadedData = () => {
      clearRecoveryTimeout()
      syncFromVideo()
    }
    const onCanPlay = () => syncFromVideo()
    const onPlaying = () => {
      clearRecoveryTimeout()
      syncFromVideo()
    }
    const onStalled = () => attemptRecovery('stalled')
    const onEmptied = () => syncFromVideo()
    const onError = () => {
      if (!mediaActive || !v.hasAttribute('src')) return
      const current = (v.currentSrc && v.currentSrc.trim()) || activeSrcUrl
      if (current) failedSrcUrlsRef.current.add(current)
      const fallback = srcCandidates.find((src) => !failedSrcUrlsRef.current.has(src))
      if (fallback && fallback !== activeSrcUrl) {
        console.warn(
          `[PreviewV][video-tile] id=${tile.id} file="${tile.fileName}" switching source fallback from "${current}" to "${fallback}"`,
        )
        setActiveSrcUrl(fallback)
        return
      }
      attemptRecovery('error')
    }

    v.addEventListener('loadeddata', onLoadedData)
    v.addEventListener('canplay', onCanPlay)
    v.addEventListener('playing', onPlaying)
    v.addEventListener('stalled', onStalled)
    v.addEventListener('emptied', onEmptied)
    v.addEventListener('error', onError)

    return () => {
      clearRecoveryTimeout()
      v.removeEventListener('loadeddata', onLoadedData)
      v.removeEventListener('canplay', onCanPlay)
      v.removeEventListener('playing', onPlaying)
      v.removeEventListener('stalled', onStalled)
      v.removeEventListener('emptied', onEmptied)
      v.removeEventListener('error', onError)
    }
  }, [activeSrcUrl, mediaActive, scheduleSyncAfterSeek, srcCandidates, syncFromVideo, tile.fileName, tile.id])

  const beginScrub = useCallback(() => {
    const v = videoRef.current
    if (!v || scrubRef.current) return
    scrubRef.current = true
    wasPlayingBeforeScrubRef.current = !v.paused
    v.loop = false
    v.pause()
    setVideoUserPausedByUser(tile.id, true)
  }, [tile.id])

  const endScrub = useCallback(() => {
    const v = videoRef.current
    if (!v || !scrubRef.current) return
    scrubRef.current = false
    if (wasPlayingBeforeScrubRef.current) {
      setVideoUserPausedByUser(tile.id, false)
      if (getVideoPlaybackSuspended()) {
        setManualPlaybackAllowedInSuspended(tile.id, true)
      }
      void v.play().catch(() => {})
    }
    scheduleSyncAfterSeek()
  }, [scheduleSyncAfterSeek])

  endScrubRef.current = endScrub

  const seekFromClientX = useCallback((clientX: number) => {
    const v = videoRef.current
    const tr = trackRef.current
    if (!v || !tr) return
    const rect = tr.getBoundingClientRect()
    const tw = rect.width
    if (tw <= 0) return
    const pct = Math.min(1, Math.max(0, (clientX - rect.left) / tw))
    const dur = getVideoDuration(v, durationRef.current)
    if (dur <= 0) return
    const t = frameInfo ? timeForFrame(1 + Math.round(pct * (frameInfo.frameCount - 1)), frameInfo) : pct * dur
    v.currentTime = t
    setCurrentTime(t)
  }, [frameInfo])

  const onTrackPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault()
    e.stopPropagation()
    beginScrub()
    seekFromClientX(e.clientX)
    try {
      e.currentTarget.setPointerCapture(e.pointerId)
    } catch {
      // ignore
    }

    const move = (ev: PointerEvent) => {
      seekFromClientX(ev.clientX)
    }
    const up = (ev: PointerEvent) => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', up)
      try {
        ;(ev.target as HTMLElement).releasePointerCapture(ev.pointerId)
      } catch {
        // ignore
      }
      endScrubRef.current()
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', up)
  }

  const togglePlayPause = () => {
    const v = videoRef.current
    if (!v) return
    if (v.paused) {
      setVideoUserPausedByUser(tile.id, false)
      if (getVideoPlaybackSuspended()) {
        setManualPlaybackAllowedInSuspended(tile.id, true)
      }
      void v.play().catch(() => {})
    } else {
      setManualPlaybackAllowedInSuspended(tile.id, false)
      setVideoUserPausedByUser(tile.id, true)
      v.pause()
    }
  }

  const stepFrame = useCallback((direction: -1 | 1, pauseBeforeStep = false): boolean => {
    const v = videoRef.current
    if (!v || !mediaActive || !v.hasAttribute('src') || v.readyState < 1) return false
    if (pauseBeforeStep) {
      setManualPlaybackAllowedInSuspended(tile.id, false)
      setVideoUserPausedByUser(tile.id, true)
      v.pause()
    } else if (!v.paused) return false
    v.loop = false

    if (frameInfo) {
      const targetFrame = Math.max(1, Math.min(frameInfo.frameCount, frameAtTime(v.currentTime, frameInfo) + direction))
      const targetTime = timeForFrame(targetFrame, frameInfo)
      v.currentTime = targetTime
      setCurrentTime(targetTime)
      scheduleSyncAfterSeek()
      return true
    }
    const frameDuration = Math.min(
      MAX_FRAME_DURATION,
      Math.max(MIN_FRAME_DURATION, frameDurationRef.current || DEFAULT_FRAME_DURATION),
    )
    const totalDuration = getVideoDuration(v, durationRef.current)
    const epsilon = Math.min(frameDuration * 0.25, 0.001)
    const unclampedTarget =
      direction < 0
        ? v.currentTime - frameDuration - epsilon
        : v.currentTime + frameDuration
    const target =
      totalDuration > 0
        ? Math.max(0, Math.min(totalDuration, unclampedTarget))
        : Math.max(0, unclampedTarget)

    v.currentTime = target
    setCurrentTime(target)
    scheduleSyncAfterSeek()
    return true
  }, [frameInfo, mediaActive, scheduleSyncAfterSeek, tile.id])

  useEffect(() => {
    const stepSelectedFrame = (direction: -1 | 1) => stepFrame(direction, true)
    videoFrameStepRegistry.set(tile.id, stepSelectedFrame)
    return () => {
      if (videoFrameStepRegistry.get(tile.id) === stepSelectedFrame) videoFrameStepRegistry.delete(tile.id)
    }
  }, [stepFrame, tile.id])

  const currentFrame = frameInfo ? frameAtTime(currentTime, frameInfo) : null
  const progressPct = frameInfo
    ? (frameInfo.frameCount > 1 ? ((currentFrame! - 1) / (frameInfo.frameCount - 1)) * 100 : 0)
    : (duration > 0 ? Math.min(100, Math.max(0, (currentTime / duration) * 100)) : 0)
  const frameLabelInset = String(currentFrame ?? '—').length / 2 + 0.25
  const uiColor = tile.uiColor ?? DEFAULT_VIDEO_UI_COLOR
  const uiColorSoft = mixTowardWhite(uiColor, 0.18)
  const showNavigationPreview = !!isFarZoomMode
  const rootBorder = isSelected ? uiColorSoft : hexToRgba(uiColor, 0.42)
  const rootShadow = isSelected
    ? `0 0 0 2px ${hexToRgba(uiColor, 0.45)}, 0 0 0 5px ${hexToRgba(uiColor, 0.28)}, 0 0 40px ${hexToRgba(uiColor, 0.38)}`
    : undefined
  const headerBackground = `linear-gradient(180deg, ${hexToRgba(uiColor, 0.28)}, rgba(20, 24, 36, 0.92))`
  const controlsBackground = `linear-gradient(180deg, rgba(10, 14, 24, 0.97), ${hexToRgba(uiColor, 0.20)})`
  const previewBackground = `radial-gradient(circle at 50% 35%, ${hexToRgba(uiColor, 0.20)}, rgba(8, 10, 18, 0.96) 72%)`
  const handleSelect = useCallback((e: Pick<MouseEvent, 'button' | 'shiftKey' | 'ctrlKey' | 'metaKey'>) => {
    if (e.button !== 0) return
    const mode = tileSelectionMode(e)
    if (mode !== 'replace') applySelection([tile.id], mode)
    else if (!(isSelected && useCanvasStore.getState().selectedIds.length > 1)) selectOne(tile.id)
  }, [isSelected, selectOne, tile.id, applySelection])
  const handleClickSelection = useCallback((e: React.MouseEvent<HTMLElement>) => {
    if (tileSelectionMode(e) !== 'replace' || Date.now() < suppressClickUntilRef.current) return
    if (isSelected && useCanvasStore.getState().selectedIds.length > 1) {
      selectOne(tile.id)
    }
  }, [isSelected, selectOne, tile.id])
  const dragHandleClassName = 'video-root-drag-handle'
  const interactionLocked = canvasLocked || !!tile.locked

  return (
    <Rnd
      position={{ x: tile.x, y: tile.y }}
      size={{ width: tile.width, height: tile.height }}
      scale={scale}
      minWidth={200}
      minHeight={TITLE_H + 80 + CONTROLS_H}
      cancel=".video-no-drag, .video-controls, button, [role='slider']"
      disableDragging={interactionLocked}
      onDragStart={(e) => {
        if ('shiftKey' in e && tileSelectionMode(e) !== 'replace') return false
        window.dispatchEvent(new CustomEvent('canvas-history-action'))
        dragPointerRef.current = trackDragPointer(e, tile, scale, rootRef.current)
        const state = useCanvasStore.getState()
        if (!isSelected || state.selectedIds.length <= 1) {
          dragOriginsRef.current = null
          return
        }
        const origins = new Map<string, { x: number; y: number }>()
        const selected = new Set(state.selectedIds)
        for (const item of state.items) {
          if (selected.has(item.id) && !item.locked) {
            origins.set(item.id, { x: item.x, y: item.y })
          }
        }
        dragOriginsRef.current = origins
        dragPreviewRef.current?.clear()
        dragPreviewRef.current = createLiveDragPreview(collectLiveDragTargets(origins.keys(), tile.id))
      }}
      onDrag={(event, d) => {
        d = { ...d, ...dragPointerRef.current?.update(event, d) }
        const origins = dragOriginsRef.current
        if (!origins || origins.size <= 1) return
        const start = origins.get(tile.id)
        if (!start) return
        const dx = d.x - start.x
        const dy = d.y - start.y

        dragPreviewRef.current?.move(dx, dy)
      }}
      onDragStop={(event, d) => {
        d = { ...d, ...dragPointerRef.current?.finish(event, d) }
        dragPointerRef.current = null
        suppressClickUntilRef.current = Date.now() + CLICK_SUPPRESS_AFTER_DRAG_MS
        const origins = dragOriginsRef.current
        const state = useCanvasStore.getState()

        const moved = new Map<string, { x: number; y: number }>()
        if (!origins || origins.size <= 1) {
          moved.set(tile.id, { x: d.x, y: d.y })
        } else {
          const currentOrigin = origins.get(tile.id)
          if (!currentOrigin) {
            moved.set(tile.id, { x: d.x, y: d.y })
          } else {
            const dx = d.x - currentOrigin.x
            const dy = d.y - currentOrigin.y
            for (const [id, pos] of origins.entries()) {
              moved.set(id, { x: pos.x + dx, y: pos.y + dy })
            }
          }
        }

        // Apply moved positions to a snapshot so backdrop rules can be evaluated.
        const nextItems = state.items.map((it) => {
          const p = moved.get(it.id)
          return p ? { ...it, x: p.x, y: p.y } : it
        })
        const nextVideos = nextItems.filter((i): i is VideoItem => i.type === 'video')

        const backdropUpdates: Array<{ id: string; updates: any }> = []
        for (const it of nextItems) {
          if (it.type !== 'backdrop') continue
          if (it.collapsed) continue
          const nextAttached = computeAttachedItemIds(it, nextItems)
          const prev = it.attachedVideoIds ?? []
          const same = prev.length === nextAttached.length && prev.every((v, idx) => v === nextAttached[idx])
          if (!same) backdropUpdates.push({ id: it.id, updates: { attachedVideoIds: nextAttached } })
        }

        const movedUpdates = Array.from(moved.entries()).map(([id, pos]) => ({
          id,
          updates: { x: pos.x, y: pos.y },
        }))
        const merged = new Map<string, Record<string, unknown>>()
        for (const { id, updates } of [...movedUpdates, ...backdropUpdates]) merged.set(id, { ...merged.get(id), ...updates })
        updateItemsBatch(Array.from(merged, ([id, updates]) => ({ id, updates })), { recordHistory: true })
        dragOriginsRef.current = null
        const preview = dragPreviewRef.current
        dragPreviewRef.current = null

        requestAnimationFrame(() => preview?.clear())
      }}
      onResize={(_, __, ref, ___, position) => {
        const w = parseInt(ref.style.width, 10)
        const h = parseInt(ref.style.height, 10)
        if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) return
        scheduleResizeUpdate({ x: position.x, y: position.y, width: w, height: h })
      }}
      onResizeStart={(e) => {
        if ('button' in e && typeof e.button === 'number' && e.button !== 0) return false
        window.dispatchEvent(new CustomEvent('canvas-history-action'))
        resizeActiveRef.current = true
        updateItemsBatch([{ id: tile.id, updates: {} }], { recordHistory: true })
      }}
      onResizeStop={(_, __, ref, ___, position) => {
        if (!resizeActiveRef.current) return
        resizeActiveRef.current = false
        updateItemsBatch(
          [{
            id: tile.id,
            updates: {
              x: position.x,
              y: position.y,
              width: parseInt(ref.style.width, 10),
              height: parseInt(ref.style.height, 10),
              aspectApplied: true,
            },
          }],
          { recordHistory: false },
        )
      }}
      enableResizing={!interactionLocked}
      style={{
        zIndex: 10,
        pointerEvents: isHidden ? 'none' : 'auto',
        visibility: isHidden ? 'hidden' : 'visible',
      }}
      dragHandleClassName={dragHandleClassName}
      onMouseDown={handleSelect}
      onClick={handleClickSelection}
      onDoubleClick={(e: React.MouseEvent<HTMLElement>) => {
        e.stopPropagation()
        if (tileSelectionMode(e) !== 'replace') return
        const root = document.getElementById('previewv-canvas-root')
        if (root) {
          const rect = root.getBoundingClientRect()
          useCanvasStore.getState().frameItemInViewport(tile.id, rect.width, rect.height)
        }
      }}
    >
      <div
        ref={rootRef}
        data-video-tile-root="true"
        data-item-id={tile.id}
        data-tile-selected={isSelected}
        onMouseEnter={() => {
          audioHoveredRef.current = true
          setAudioHovered(true)
          const video = videoRef.current
          if (video && mediaActive) beginVideoHoverAudio(video)
        }}
        onMouseLeave={() => {
          audioHoveredRef.current = false
          setAudioHovered(false)
          const video = videoRef.current
          if (video) endVideoHoverAudio(video)
        }}
        className={[
          dragHandleClassName,
          'w-full h-full relative rounded-lg overflow-hidden shadow-2xl bg-zinc-900 border box-border',
        ].join(' ')}
        style={{
          borderColor: rootBorder,
          boxShadow: rootShadow,
          contentVisibility: 'auto',
        }}
        onMouseDown={handleSelect}
        onClick={handleClickSelection}
      >
        {tile.locked && (
          <div className="pointer-events-none absolute right-1.5 top-1.5 z-50 rounded border border-amber-400/40 bg-black/75 px-1.5 py-0.5 text-[9px] font-bold tracking-wide text-amber-300">
            LOCK
          </div>
        )}
        <div
          className={[
            'absolute left-0 right-0 top-0 z-20 flex items-center px-2',
            interactionLocked ? 'cursor-default' : 'cursor-grab active:cursor-grabbing',
          ].join(' ')}
          style={{
            height: TITLE_H,
            background: headerBackground,
            borderBottom: `1px solid ${hexToRgba(uiColor, 0.26)}`,
          }}
        >
          <span className="text-[11px] truncate leading-none select-none" style={{ color: hexToRgba(uiColorSoft, 0.96) }}>
            {tile.fileName}
          </span>
          {playbackRate !== 1 && (
            <span data-video-playback-rate className="ml-2 shrink-0 rounded bg-black/40 px-1.5 py-0.5 text-[10px] font-medium text-white"
              title="Скорость воспроизведения. Num 1 — обычная скорость">
              {String(playbackRate).replace('.', ',')}×
            </span>
          )}
        </div>

        <div
          className="absolute left-0 right-0 bg-black overflow-hidden"
          style={{
            top: TITLE_H,
            bottom: CONTROLS_H,
          }}

        >
          {showNavigationPreview && (
            <div
              className="absolute inset-0 flex flex-col items-center justify-center gap-2 px-3 text-center select-none"
              style={{ background: previewBackground }}
            >
              <div
                className="flex h-10 w-10 items-center justify-center rounded-full border text-[10px] font-semibold uppercase tracking-[0.18em]"
                style={{
                  borderColor: hexToRgba(uiColorSoft, 0.34),
                  background: hexToRgba(uiColor, 0.18),
                  color: hexToRgba(uiColorSoft, 0.96),
                }}
              >
                VID
              </div>
              <div className="max-w-full truncate text-[11px] font-medium" style={{ color: hexToRgba(uiColorSoft, 0.92) }}>
                {tile.fileName}
              </div>
            </div>
          )}
          <video
            ref={videoRef}
            poster={poster}
            className="absolute inset-0 w-full h-full object-contain"
            style={{
              display: showNavigationPreview ? 'none' : undefined,
              transform: `scale(${tile.flipX ? -1 : 1}, ${tile.flipY ? -1 : 1})`,
              filter: brightness === 1 && gamma === 1 ? undefined : 'url(#previewv-video-color)',
            }}
            loop
            muted
            playsInline
            preload={mediaActive ? 'auto' : 'none'}
          />
          {switchingPoster && !showNavigationPreview && <img aria-hidden draggable={false} src={switchingPoster}
            className="pointer-events-none absolute inset-0 h-full w-full object-contain"
            style={{transform:`scale(${tile.flipX?-1:1}, ${tile.flipY?-1:1})`, filter: brightness === 1 && gamma === 1 ? undefined : 'url(#previewv-video-color)'}}/>}
          {!mediaActive && !poster && !showNavigationPreview && (
            <div className="absolute inset-0 flex items-center justify-center px-3 text-center text-xs" style={{ background: previewBackground, color: hexToRgba(uiColorSoft, 0.92) }}>
              {tile.fileName}
            </div>
          )}
        </div>

        {showNavigationPreview && (
          <div
            className="absolute left-0 right-0 bottom-0 z-30 flex items-center justify-between px-3 text-[10px] select-none"
            style={{
              height: CONTROLS_H,
              background: controlsBackground,
              borderTop: `1px solid ${hexToRgba(uiColor, 0.30)}`,
              color: hexToRgba(uiColorSoft, 0.88),
            }}
          >
            <span className="truncate">Navigation preview</span>
            <span className="shrink-0 tabular-nums">{Math.round(tile.width)}x{Math.round(tile.height)}</span>
          </div>
        )}

        <div
          className="video-controls absolute left-0 right-0 bottom-0 z-30 flex items-center gap-1.5 px-2 pointer-events-auto"
          style={{
            display: showNavigationPreview ? 'none' : undefined,
            height: CONTROLS_H,
            background: controlsBackground,
            borderTop: `1px solid ${hexToRgba(uiColor, 0.30)}`,
          }}
          onPointerDown={(e) => e.stopPropagation()}
          onMouseDown={(e) => e.stopPropagation()}
          onDoubleClick={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            className="shrink-0 w-7 h-7 flex items-center justify-center rounded text-xs transition-colors"
            disabled={!paused}
            title={paused ? 'Previous frame' : 'Pause video to step frames'}
            style={{
              background: hexToRgba(uiColor, paused ? 0.18 : 0.10),
              border: `1px solid ${hexToRgba(uiColorSoft, paused ? 0.32 : 0.18)}`,
              color: hexToRgba(uiColorSoft, paused ? 0.92 : 0.38),
              cursor: paused ? 'pointer' : 'default',
            }}
            onClick={(e) => {
              e.stopPropagation()
              stepFrame(-1)
            }}
            onDoubleClick={(e) => e.stopPropagation()}
          >
            {'<'}
          </button>

          <button
            type="button"
            className="shrink-0 w-7 h-7 flex items-center justify-center rounded text-xs transition-colors"
            aria-label={paused ? 'Play' : 'Pause'}
            style={{
              background: hexToRgba(uiColor, paused ? 0.24 : 0.32),
              border: `1px solid ${hexToRgba(uiColorSoft, 0.42)}`,
              color: hexToRgba(uiColorSoft, 0.96),
            }}
            onClick={(e) => {
              e.stopPropagation()
              togglePlayPause()
            }}
            onDoubleClick={(e) => e.stopPropagation()}
          >
            {paused ? '▶' : '❚❚'}
          </button>

          {/* Custom timeline (no <input type="range"> — avoids Electron/Chromium seek + React bugs) */}
          <button
            type="button"
            className="shrink-0 w-7 h-7 flex items-center justify-center rounded text-xs transition-colors"
            disabled={!paused}
            title={paused ? 'Next frame' : 'Pause video to step frames'}
            style={{
              background: hexToRgba(uiColor, paused ? 0.18 : 0.10),
              border: `1px solid ${hexToRgba(uiColorSoft, paused ? 0.32 : 0.18)}`,
              color: hexToRgba(uiColorSoft, paused ? 0.92 : 0.38),
              cursor: paused ? 'pointer' : 'default',
            }}
            onClick={(e) => {
              e.stopPropagation()
              stepFrame(1)
            }}
            onDoubleClick={(e) => e.stopPropagation()}
          >
            {'>'}
          </button>

          <button data-video-audio-button type="button"
            className="shrink-0 w-7 h-7 rounded border border-white/15 text-xs text-themeText-200 hover:bg-white/10"
            aria-pressed={audioEnabled} aria-label={audioEnabled ? 'Выключить звук' : 'Включить звук'}
            title={!audioEnabled ? 'Включить звук при наведении (~ / Ё)' : audioStatus === 'checking' ? 'Подготовка звука…' : audioStatus === 'no-audio' ? 'В исходном ролике нет звуковой дорожки' : audioStatus === 'error' ? 'Не удалось загрузить звук. Проверьте доступ к исходному ролику' : 'Звук при наведении включён (~ / Ё)'}
            onClick={e => { e.stopPropagation(); toggleVideoHoverAudioEnabled() }}>
            <svg aria-hidden="true" viewBox="0 0 20 20" fill="none" className="mx-auto h-4 w-4" stroke="currentColor" strokeWidth="1.5">
              <path d="M3 7h3l4-3v12l-4-3H3z" />
              {audioEnabled && audioStatus !== 'no-audio' && audioStatus !== 'error' ? <path d="M13 7q3 3 0 6M15 4q6 6 0 12" /> : <path d="m13 7 5 6m0-6-5 6" />}
            </svg>
          </button>
          <div className="flex-1 min-w-0 relative h-full text-[10px] leading-[10px] tabular-nums select-none" style={{ color: hexToRgba(uiColorSoft, 0.9) }}>
            <span className="absolute left-0 top-0.5" data-first-frame title="Первый кадр">1</span>
            <span className="absolute right-0 top-0.5" data-last-frame title="Последний кадр">{frameInfo?.frameCount ?? '—'}</span>
            <div
              ref={trackRef}
              className="absolute left-0 right-0 top-[12px] h-2 rounded-full cursor-pointer touch-none select-none"
              style={{
                background: hexToRgba(uiColor, 0.18),
                boxShadow: `inset 0 0 0 1px ${hexToRgba(uiColor, 0.24)}`,
              }}
              onPointerDown={onTrackPointerDown}
              role="slider"
              aria-valuemin={1}
              aria-valuemax={frameInfo?.frameCount ?? 1}
              aria-valuenow={currentFrame ?? 1}
              aria-valuetext={currentFrame ? 'Кадр ' + currentFrame : 'Загрузка кадров'}
              title={formatTime(currentTime) + ' / ' + formatTime(duration)}
              aria-label="Timeline"
            >
              <div
                className="absolute left-0 top-0 h-full rounded-full pointer-events-none"
                style={{
                  width: `${progressPct}%`,
                  background: uiColor,
                }}
              />
              <div
                className="absolute top-1/2 h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full shadow pointer-events-none"
                style={{
                  left: `${progressPct}%`,
                  background: uiColorSoft,
                  boxShadow: `0 0 0 1px ${hexToRgba(uiColor, 0.24)}, 0 0 12px ${hexToRgba(uiColor, 0.28)}`,
                }}
              />
            </div>

            <span
              className="absolute top-[22px] -translate-x-1/2 pointer-events-none"
              data-current-frame
              title="Текущий кадр"
              style={{ left: 'clamp(' + frameLabelInset + 'ch, ' + progressPct + '%, calc(100% - ' + frameLabelInset + 'ch))' }}
            >
              {currentFrame ?? '—'}
            </span>
          </div>
        </div>
      </div>
    </Rnd>
  )
}, areVideoTilePropsEqual)
