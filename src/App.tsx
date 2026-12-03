import React, { useCallback, useEffect, useRef, useState } from 'react'
import { SceneReview } from './components/SceneReview'
import { MediaVersionShortcuts } from './components/MediaVersionShortcuts'
import { VideoAudioNotice } from './components/VideoAudioNotice'
import { WhatsNew } from './components/WhatsNew'
import { Canvas } from './components/Canvas'
import { HelpGuideModal } from './components/HelpGuideModal'
import { ImportantHotkeysModal } from './components/ImportantHotkeysModal'
import { WindowTitleBar } from './components/WindowTitleBar'
import { SettingsModal } from './components/SettingsModal'
import { DailiesImportModal } from './components/DailiesImportModal'
import { PrmImportModal } from './components/PrmImportModal'
import { ProjectLoadingOverlay } from './components/ProjectLoadingOverlay'
import { useCanvasStore } from './store/canvasStore'
import { useUiStore } from './store/uiStore'
import { useVideoColorStore } from './store/videoColorStore'
import { flushImageAnnotations } from './utils/flushImageAnnotations'
import { hydrateProjectVideoSources } from './utils/hydrateProjectVideoSources'
import { createEmptyProject } from './utils/emptyProject'
import { importMediaPathsToCanvas } from './utils/importMediaPaths'
import { collectExistingSourcePaths, normalizePathKey } from './utils/sourcePaths'
import { isTypingTarget } from './utils/keyboard'
import { videoColorCommandForKey } from './utils/videoColor'
import {
  beginProjectOpenProgress,
  cancelProjectOpenProgress,
  finishProjectOpenProgress,
  updateProjectOpenProgress,
} from './utils/warmupCanvasMedia'
import { setVideoPlaybackSuspended } from './utils/videoGlobalPlayback'
import type { ElectronProjectAPI } from './electron-api'
import type { DeserializedProject } from './types/project'

type ProjectAPI = ElectronProjectAPI

function fileLabelFromStore(): string {
  const { currentProjectPath } = useCanvasStore.getState()
  if (!currentProjectPath) return 'Untitled'
  const seg = currentProjectPath.split(/[/\\]/).filter(Boolean)
  return seg[seg.length - 1] ?? currentProjectPath
}

function fileLabelFromPath(path: string): string {
  const seg = path.split(/[/\\]/).filter(Boolean)
  return seg[seg.length - 1] ?? path
}

async function ensureCanLeaveProject(projectAPI: ProjectAPI): Promise<boolean> {
  const { isDirty } = useCanvasStore.getState()
  if (!isDirty) return true
  const choice = await projectAPI.showUnsavedDialog({ fileLabel: fileLabelFromStore() })
  if (choice === 'cancel') return false
  if (choice === 'discard') return true
  flushImageAnnotations()
  const projectData = useCanvasStore.getState().getProjectDataForSave()
  const path = useCanvasStore.getState().currentProjectPath
  try {
    const res = await projectAPI.saveProject({ projectData, path })
    if (!res) return false
    useCanvasStore.getState().syncSavedProjectState(res.project, res.path)
    return true
  } catch (err: any) {
    alert(err?.message ?? String(err))
    return false
  }
}

function syncWindowProjectState(): void {
  const s = useCanvasStore.getState()
  window.__previewvProjectState = {
    dirty: s.isDirty,
    path: s.currentProjectPath,
  }
}

function syncDocumentTitle(): void {
  const s = useCanvasStore.getState()
  const name = fileLabelFromStore()
  const star = s.isDirty ? ' *' : ''
  document.title = `${name}${star} - PreviewV`
}

const App: React.FC = () => {
  const [helpOpen, setHelpOpen] = useState(false)
  const [importantHotkeysOpen, setImportantHotkeysOpen] = useState(false)
  const [titleBarVisible, setTitleBarVisible] = useState(true)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [closePrompt, setClosePrompt] = useState<null | { fileLabel: string; busy: boolean }>(
    null,
  )
  const [proxyPrompt, setProxyPrompt] = useState<null | {
    count: number
    unsavedProject: boolean
    resolve: (value: boolean) => void
  }>(null)
  const projectGeneration = useCanvasStore(s => s.projectGeneration)
  const projectVideoHydrationRunRef = useRef(0)

  const isDailiesModalOpen = useUiStore((s) => s.isDailiesModalOpen)
  const isPrmModalOpen = useUiStore((s) => s.isPrmModalOpen)
  const loadProjectState = useCanvasStore((s) => s.loadProjectState)
  const getProjectDataForSave = useCanvasStore((s) => s.getProjectDataForSave)
  const syncSavedProjectState = useCanvasStore((s) => s.syncSavedProjectState)
  const theme = useUiStore((s) => s.theme)
  const isCanvasFullscreen = useUiStore((s) => s.isCanvasFullscreen)
  const currentProjectPath = useCanvasStore((s) => s.currentProjectPath)
  const projectIsDirty = useCanvasStore((s) => s.isDirty)
  const brightness = useVideoColorStore((s) => s.brightness)
  const gamma = useVideoColorStore((s) => s.gamma)
  const showTitleBar = titleBarVisible && !isCanvasFullscreen
  const windowTitle = `${currentProjectPath ? fileLabelFromPath(currentProjectPath) : 'Untitled'}${projectIsDirty ? ' *' : ''} - PreviewV`

  const waitForUiPaint = useCallback((maxDelayMs = 48) => {
    return new Promise<void>((resolve) => {
      let settled = false
      const finish = () => {
        if (settled) return
        settled = true
        resolve()
      }
      const timeoutId = window.setTimeout(finish, maxDelayMs)
      requestAnimationFrame(() => {
        window.clearTimeout(timeoutId)
        finish()
      })
    })
  }, [])

  const completeProjectOpenProgress = useCallback((sessionId: number) => {
    let finished = false
    const finish = () => {
      if (finished) return
      finished = true
      finishProjectOpenProgress(sessionId)
    }
    const timeoutId = window.setTimeout(finish, 320)
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        window.clearTimeout(timeoutId)
        finish()
      })
    })
  }, [])

  const startProjectVideoHydration = useCallback((project: DeserializedProject) => {
    projectVideoHydrationRunRef.current += 1
    const runId = projectVideoHydrationRunRef.current
    hydrateProjectVideoSources(project.items, () => projectVideoHydrationRunRef.current === runId)
  }, [])

  const cancelProjectVideoHydration = useCallback(() => {
    projectVideoHydrationRunRef.current += 1
  }, [])

  const openProjectWithProgress = useCallback(
    async (
      initialLine: string,
      action: () => Promise<{ path: string; project: DeserializedProject } | null>,
    ) => {
      const sessionId = beginProjectOpenProgress(initialLine)
      try {
        updateProjectOpenProgress(sessionId, 24, 'Reading project file...')
        await waitForUiPaint()
        const res = await action()
        if (!res) {
          cancelProjectOpenProgress(sessionId)
          return null
        }
        updateProjectOpenProgress(sessionId, 60, 'Restoring canvas...')
        await waitForUiPaint()
        updateProjectOpenProgress(sessionId, 88, 'Preparing media...')
        await waitForUiPaint()
        // Heavy projects should open in "Stop all" mode by default to avoid startup playback spikes.
        setVideoPlaybackSuspended(true)
        loadProjectState(res.project, res.path)
        startProjectVideoHydration(res.project)
        completeProjectOpenProgress(sessionId)
        return res
      } catch (error) {
        cancelProjectOpenProgress(sessionId)
        throw error
      }
    },
    [completeProjectOpenProgress, loadProjectState, startProjectVideoHydration, waitForUiPaint],
  )

  useEffect(() => {
    const onHelp = () => setHelpOpen(true)
    const onHotkeys = () => setImportantHotkeysOpen(true)
    window.addEventListener('app-show-help', onHelp)
    window.addEventListener('app-show-hotkeys', onHotkeys)
    return () => { window.removeEventListener('app-show-help', onHelp); window.removeEventListener('app-show-hotkeys', onHotkeys) }
  }, [])

  useEffect(() => {
    const openHelpOnI = (event: KeyboardEvent) => {
      if (
        event.code !== 'KeyI' || document.querySelector('[data-scene-review]') ||
        event.repeat ||
        event.ctrlKey ||
        event.metaKey ||
        event.altKey ||
        isTypingTarget(event)
      ) {
        return
      }
      event.preventDefault()
      setHelpOpen(true)
    }
    window.addEventListener('keydown', openHelpOnI, true)
    return () => window.removeEventListener('keydown', openHelpOnI, true)
  }, [])

  useEffect(() => {
    const toggleImportantHotkeys = (event: KeyboardEvent) => {
      if (
        event.code !== 'KeyH' ||
        event.repeat ||
        !event.shiftKey ||
        event.ctrlKey ||
        event.metaKey ||
        event.altKey ||
        isTypingTarget(event)
      ) {
        return
      }

      const openModal = document.querySelector<HTMLElement>('[data-previewv-modal="true"]')
      if (openModal && openModal.dataset.importantHotkeysModal !== 'true') return

      event.preventDefault()
      event.stopImmediatePropagation()
      setImportantHotkeysOpen((open) => !open)
    }
    window.addEventListener('keydown', toggleImportantHotkeys, true)
    return () => window.removeEventListener('keydown', toggleImportantHotkeys, true)
  }, [])

  useEffect(() => {
    const toggleTitleBarOnTab = (event: KeyboardEvent) => {
      if (
        event.code !== 'Tab' ||
        event.repeat ||
        event.ctrlKey ||
        event.metaKey ||
        event.altKey ||
        event.shiftKey ||
        useUiStore.getState().isCanvasFullscreen ||
        isTypingTarget(event) ||
        document.querySelector('[data-previewv-modal="true"], [role="dialog"]')
      ) return

      event.preventDefault()
      event.stopImmediatePropagation()
      setTitleBarVisible((visible) => !visible)
    }
    window.addEventListener('keydown', toggleTitleBarOnTab, true)
    return () => window.removeEventListener('keydown', toggleTitleBarOnTab, true)
  }, [])

  useEffect(() => {
    const onSettings = () => setSettingsOpen(true)
    window.addEventListener('app-open-settings', onSettings)
    return () => window.removeEventListener('app-open-settings', onSettings)
  }, [])

  useEffect(() => {
    const onRequestUnsavedClose = (e: Event) => {
      const d = (e as CustomEvent).detail as { fileLabel?: string }
      setClosePrompt({ fileLabel: d?.fileLabel ?? fileLabelFromStore(), busy: false })
    }
    window.addEventListener('app-request-unsaved-close', onRequestUnsavedClose)
    return () => window.removeEventListener('app-request-unsaved-close', onRequestUnsavedClose)
  }, [])

  useEffect(() => {
    const onRequestProxyPrompt = (
      e: CustomEvent<{ count: number; unsavedProject: boolean; resolve: (value: boolean) => void }>,
    ) => {
      setProxyPrompt(e.detail)
    }
    window.addEventListener(
      'previewv-request-generate-proxy-confirmation',
      onRequestProxyPrompt as EventListener,
    )
    return () =>
      window.removeEventListener(
        'previewv-request-generate-proxy-confirmation',
        onRequestProxyPrompt as EventListener,
      )
  }, [])

  useEffect(() => {
    const wa = window.electronAPI?.windowAPI
    if (!wa) return
    void wa.getAlwaysOnTop().then((v) => useUiStore.getState().setAlwaysOnTop(v))
    void wa.getFullscreen?.().then((v) => useUiStore.getState().setCanvasFullscreen(v))
    const onAlwaysOnTopChange = (e: Event) => {
      const d = (e as CustomEvent).detail as { value: boolean }
      useUiStore.getState().setAlwaysOnTop(d.value)
    }
    const onFullscreenChange = (e: Event) => {
      const d = (e as CustomEvent).detail as { value: boolean }
      useUiStore.getState().setCanvasFullscreen(d.value)
    }
    window.addEventListener('previewv-always-on-top', onAlwaysOnTopChange)
    window.addEventListener('previewv-fullscreen-changed', onFullscreenChange)
    return () => {
      window.removeEventListener('previewv-always-on-top', onAlwaysOnTopChange)
      window.removeEventListener('previewv-fullscreen-changed', onFullscreenChange)
    }
  }, [])

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme)
  }, [theme])

  useEffect(() => {
    const onVideoColorKeyDown = (event: KeyboardEvent) => {
      const command = videoColorCommandForKey(event.code)
      if (
        !command || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey ||
        isTypingTarget(event) || document.querySelector('[data-previewv-modal="true"]')
      ) return
      event.preventDefault()
      event.stopImmediatePropagation()
      useVideoColorStore.getState().applyCommand(command)
    }
    window.addEventListener('keydown', onVideoColorKeyDown, true)
    return () => window.removeEventListener('keydown', onVideoColorKeyDown, true)
  }, [])

  useEffect(() => {
    syncWindowProjectState()
    syncDocumentTitle()
    let prevDirty = useCanvasStore.getState().isDirty
    let prevPath = useCanvasStore.getState().currentProjectPath
    const unsub = useCanvasStore.subscribe((state) => {
      if (state.isDirty === prevDirty && state.currentProjectPath === prevPath) return
      prevDirty = state.isDirty
      prevPath = state.currentProjectPath
      syncWindowProjectState()
      syncDocumentTitle()
    })
    return unsub
  }, [])

  useEffect(() => {
    const handler = async (e: Event) => {
      const detail = (e as CustomEvent).detail as { action: string; path?: string }
      const projectAPI = window.electronAPI?.projectAPI
      if (!projectAPI) return

      try {
        if (detail.action === 'open') {
          const ok = await ensureCanLeaveProject(projectAPI)
          if (!ok) return
          const res = await openProjectWithProgress('Opening project...', () =>
            projectAPI.openProjectDialog(),
          )
          if (!res) return
          return
        }
        if (detail.action === 'add-folder') {
          if (!projectAPI.pickFolderDialog || !projectAPI.enumerateFolderMedia) {
            alert('Add folder is only available in the desktop app.')
            return
          }
          const folder = await projectAPI.pickFolderDialog()
          if (!folder) return
          const paths = await projectAPI.enumerateFolderMedia(folder)
          if (paths.length === 0) {
            alert('No supported video or image files in this folder.')
            return
          }
          const items = useCanvasStore.getState().items
          const existing = collectExistingSourcePaths(items)
          const duplicates = paths.filter((p) => existing.has(normalizePathKey(p)))
          let toImport = paths
          if (duplicates.length > 0) {
            const choice = await projectAPI.duplicateMediaImportDialog({
              count: duplicates.length,
            })
            if (choice === 'cancel') return
            if (choice === 'skip') {
              toImport = paths.filter((p) => !existing.has(normalizePathKey(p)))
              if (toImport.length === 0) {
                alert('Nothing new to add - all files were already on the canvas.')
                return
              }
            }
          }
          const el = document.getElementById('previewv-canvas-root')
          const rect = el?.getBoundingClientRect()
          const vp = useCanvasStore.getState().viewport
          const cw = rect?.width ?? 800
          const ch = rect?.height ?? 600
          const sx = cw / 2
          const sy = ch / 2
          const wx = (sx - vp.x) / vp.scale
          const wy = (sy - vp.y) / vp.scale
          await importMediaPathsToCanvas(toImport, { x: wx, y: wy })
          return
        }
        if (detail.action === 'save') {
          flushImageAnnotations()
          const projectData = getProjectDataForSave()
          const res = await projectAPI.saveProject({
            projectData,
            path: useCanvasStore.getState().currentProjectPath,
          })
          if (!res) return
          syncSavedProjectState(res.project, res.path)
          return
        }
        if (detail.action === 'save-as') {
          flushImageAnnotations()
          const projectData = getProjectDataForSave()
          const res = await projectAPI.saveProjectAs({
            projectData,
            currentPath: useCanvasStore.getState().currentProjectPath,
          })
          if (!res) return
          syncSavedProjectState(res.project, res.path)
          return
        }
        if (detail.action === 'save-and-close') {
          flushImageAnnotations()
          const projectData = getProjectDataForSave()
          const res = await projectAPI.saveProject({
            projectData,
            path: useCanvasStore.getState().currentProjectPath,
          })
          if (!res) return
          syncSavedProjectState(res.project, res.path)
          await projectAPI.confirmCloseWindow()
          return
        }
        if (detail.action === 'close-project') {
          const ok = await ensureCanLeaveProject(projectAPI)
          if (!ok) return
          cancelProjectVideoHydration()
          loadProjectState(createEmptyProject(), null)
          return
        }
        if (detail.action === 'open-recent' && detail.path) {
          const ok = await ensureCanLeaveProject(projectAPI)
          if (!ok) return
          const res = await openProjectWithProgress(
            `Opening ${fileLabelFromPath(detail.path)}...`,
            () => projectAPI.openProjectByPath(detail.path!),
          )
          if (!res) return
          return
        }
      } catch (err: any) {
        alert(err?.message ?? String(err))
      }
    }

    window.addEventListener('project-menu-action', handler)
    return () => window.removeEventListener('project-menu-action', handler)
  }, [
    cancelProjectVideoHydration,
    getProjectDataForSave,
    loadProjectState,
    openProjectWithProgress,
    startProjectVideoHydration,
    syncSavedProjectState,
  ])

  useEffect(() => {
    const openByPath = async (path: string) => {
      const projectAPI = window.electronAPI?.projectAPI
      if (!projectAPI) return
      try {
        const ok = await ensureCanLeaveProject(projectAPI)
        if (!ok) return
        const res = await openProjectWithProgress(
          `Opening ${fileLabelFromPath(path)}...`,
          () => projectAPI.openProjectByPath(path),
        )
        if (!res) return
      } catch (err: any) {
        alert(err?.message ?? String(err))
      }
    }

    const pending = window.__previewvPendingProjectPath
    if (pending) {
      window.__previewvPendingProjectPath = undefined
      void openByPath(pending)
    }

    const onOpen = (e: Event) => {
      const detail = (e as CustomEvent).detail as { path: string }
      if (detail?.path) void openByPath(detail.path)
    }

    window.addEventListener('app-open-project-by-path', onOpen as any)
    return () => window.removeEventListener('app-open-project-by-path', onOpen as any)
  }, [openProjectWithProgress])

  return (
    <div className="relative w-full h-full min-h-[100dvh]" style={{ background: 'var(--app-bg)' }}>
      <svg aria-hidden="true" width="0" height="0" className="absolute pointer-events-none">
        <filter id="previewv-video-color" colorInterpolationFilters="sRGB">
          <feComponentTransfer>
            <feFuncR type="gamma" amplitude={brightness} exponent={1 / gamma} offset="0" />
            <feFuncG type="gamma" amplitude={brightness} exponent={1 / gamma} offset="0" />
            <feFuncB type="gamma" amplitude={brightness} exponent={1 / gamma} offset="0" />
          </feComponentTransfer>
        </filter>
      </svg>
      <ProjectLoadingOverlay />
      <VideoAudioNotice />
      <SceneReview key={projectGeneration} blocked={!!(closePrompt || proxyPrompt)} />
      <MediaVersionShortcuts blocked={!!(closePrompt || proxyPrompt)} />
      <WhatsNew />
      {helpOpen && <HelpGuideModal onClose={() => setHelpOpen(false)} />}
      {importantHotkeysOpen && (
        <ImportantHotkeysModal onClose={() => setImportantHotkeysOpen(false)} />
      )}
      {settingsOpen && <SettingsModal onClose={() => setSettingsOpen(false)} />}
      {isDailiesModalOpen && <DailiesImportModal />}
      {isPrmModalOpen && <PrmImportModal />}
      {closePrompt && (
        <div className="fixed inset-0 z-[6500] flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm">
          <div
            className="w-[min(92vw,500px)] rounded-xl border p-4"
            style={{ background: 'var(--menu-bg)', borderColor: 'var(--menu-border)' }}
          >
            <h3 className="text-base font-semibold text-themeText-100">
              Save changes before closing?
            </h3>
            <p className="mt-1 text-sm text-themeText-300">{closePrompt.fileLabel}</p>
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                disabled={closePrompt.busy}
                className="rounded border border-[var(--menu-border)] px-3 py-1.5 text-themeText-200 hover:bg-themeBg-hover disabled:opacity-50"
                onClick={() => setClosePrompt(null)}
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={closePrompt.busy}
                className="rounded border border-[var(--menu-border)] px-3 py-1.5 text-themeText-100 hover:bg-themeBg-hover disabled:opacity-50"
                onClick={async () => {
                  const projectAPI = window.electronAPI?.projectAPI
                  if (!projectAPI) return
                  setClosePrompt((p) => (p ? { ...p, busy: true } : p))
                  try {
                    await projectAPI.confirmCloseWindow()
                  } catch {
                    setClosePrompt((p) => (p ? { ...p, busy: false } : p))
                  }
                }}
              >
                Don't save
              </button>
              <button
                type="button"
                disabled={closePrompt.busy}
                className="rounded bg-emerald-700 px-3 py-1.5 text-white hover:bg-emerald-600 disabled:opacity-50"
                onClick={async () => {
                  const projectAPI = window.electronAPI?.projectAPI
                  if (!projectAPI) return
                  setClosePrompt((p) => (p ? { ...p, busy: true } : p))
                  try {
                    flushImageAnnotations()
                    const projectData = useCanvasStore.getState().getProjectDataForSave()
                    const path = useCanvasStore.getState().currentProjectPath
                    const res = await projectAPI.saveProject({ projectData, path })
                    if (!res) {
                      setClosePrompt((p) => (p ? { ...p, busy: false } : p))
                      return
                    }
                    useCanvasStore.getState().syncSavedProjectState(res.project, res.path)
                    await projectAPI.confirmCloseWindow()
                  } catch (err: any) {
                    alert(err?.message ?? String(err))
                    setClosePrompt((p) => (p ? { ...p, busy: false } : p))
                  }
                }}
              >
                Save
              </button>
            </div>
          </div>
        </div>
      )}
      {proxyPrompt && (
        <div className="fixed inset-0 z-[6600] flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm">
          <div
            className="w-[min(92vw,540px)] rounded-xl border p-4"
            style={{ background: 'var(--menu-bg)', borderColor: 'var(--menu-border)' }}
          >
            <h3 className="text-base font-semibold text-themeText-100">
              Generate lightweight proxies?
            </h3>
            <p className="mt-2 text-sm text-themeText-300">
              {proxyPrompt.count > 1
                ? `${proxyPrompt.count} imported files are ProRes or MJPEG-in-MOV (e.g. Nuke proxies). Chromium often cannot play them and shows a black frame.`
                : 'This file is ProRes or MJPEG-in-MOV. It may not play in the viewer without a lightweight proxy.'}
            </p>
            <p className="mt-2 text-sm text-themeText-300">
              {proxyPrompt.unsavedProject
                ? 'The project is not saved yet, so generated proxies will be stored on the Desktop in `Prores_proxy_temp`.'
                : 'Proxies are saved next to your project file in `Prores_proxy_temp`. Generate them now?'}
            </p>
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                className="rounded border border-[var(--menu-border)] px-3 py-1.5 text-themeText-200 hover:bg-themeBg-hover"
                onClick={() => {
                  proxyPrompt.resolve(false)
                  setProxyPrompt(null)
                }}
              >
                Import without proxies
              </button>
              <button
                type="button"
                className="rounded bg-fuchsia-700 px-3 py-1.5 text-white hover:bg-fuchsia-600"
                onClick={() => {
                  proxyPrompt.resolve(true)
                  setProxyPrompt(null)
                }}
              >
                Generate proxies
              </button>
            </div>
          </div>
        </div>
      )}
      {showTitleBar && <WindowTitleBar title={windowTitle} />}
      <div className="absolute inset-x-0 bottom-0 min-h-0" style={{ top: showTitleBar ? 32 : 0 }}>
        <Canvas />
      </div>
    </div>
  )
}

export default App
