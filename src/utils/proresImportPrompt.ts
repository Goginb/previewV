import { usePreloadStore } from '../store/preloadStore'
import type { VideoInspectionProgress } from './videoInspection'

declare global {
  interface WindowEventMap {
    'video-inspection-progress': CustomEvent<VideoInspectionProgress>
    'previewv-request-generate-proxy-confirmation': CustomEvent<{
      count: number
      unsavedProject: boolean
      resolve: (value: boolean) => void
    }>
  }
}

async function requestGenerateProxyConfirmation(
  count: number,
  unsavedProject: boolean,
): Promise<boolean> {
  return await new Promise<boolean>((resolve) => {
    window.dispatchEvent(
      new CustomEvent('previewv-request-generate-proxy-confirmation', {
        detail: { count, unsavedProject, resolve },
      }),
    )
  })
}

export async function shouldGenerateProxiesForImport(
  videoPaths: string[],
  projectPath: string | null,
  parallel = true,
): Promise<boolean> {
  const api = window.electronAPI?.projectAPI
  if (!api?.inspectVideoSources) return false
  if (videoPaths.length === 0) return false

  const preload = usePreloadStore.getState()
  const requestId = `inspect-${Date.now()}-${Math.random().toString(36).slice(2)}`
  const onProgress = ({ detail }: CustomEvent<VideoInspectionProgress>) => {
    if (detail.requestId !== requestId) return
    const name = detail.path.split(/[/\\]/).pop() || ''
    preload.setProgress(detail.total ? detail.completed / detail.total * 100 : 100,
      `${detail.completed}/${detail.total}${name ? ` — ${name}` : ''}${detail.failed ? ' (не удалось проверить)' : ''}`,
      'Проверка видео')
  }
  window.addEventListener('video-inspection-progress', onProgress)
  preload.setOpen(true)
  preload.setProgress(0, `0/${videoPaths.length}`, 'Проверка видео')

  let missingProxyCount = 0
  try {
    const inspected = await api.inspectVideoSources({ paths: videoPaths, projectPath, parallel, requestId })
    missingProxyCount = inspected.filter(entry => (entry.isProres || entry.isMjpeg) && !entry.hasProxy).length
  } catch {
    return false
  } finally {
    window.removeEventListener('video-inspection-progress', onProgress)
    preload.reset()
  }
  return missingProxyCount ? await requestGenerateProxyConfirmation(missingProxyCount, !projectPath) : false
}
