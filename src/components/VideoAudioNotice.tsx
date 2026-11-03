import React, { useEffect, useState } from 'react'
import { getVideoHoverAudioEnabled, subscribeVideoHoverAudio } from '../utils/videoHoverAudio'

export const VideoAudioNotice: React.FC = () => {
  const [message, setMessage] = useState('')
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const unsubscribe = subscribeVideoHoverAudio(() => {
      if (timer) clearTimeout(timer)
      setMessage(getVideoHoverAudioEnabled() ? 'Звук включён. Наведите мышь на проигрываемую плитку.' : 'Звук видео выключен. Вернуть: ~ / Ё или меню правой кнопки.')
      timer = setTimeout(() => setMessage(''), 3500)
    })
    return () => { unsubscribe(); if (timer) clearTimeout(timer) }
  }, [])
  return message ? <div data-video-audio-notice role="status" aria-live="polite"
    className="pointer-events-none fixed bottom-5 left-1/2 z-[13000] max-w-[90vw] -translate-x-1/2 rounded-lg border border-teal-500/40 bg-zinc-950/95 px-4 py-2 text-center text-sm text-zinc-100 shadow-xl">{message}</div> : null
}
