import type { SceneExport, ExportKind } from '../../src/utils/sceneDrawings'
import type { PrmProjectScanOptions } from '../../src/utils/studioImportPath'
import type { PrmProjectBriefRequest } from '../../src/utils/cerebroBrief'
import { clipboard, contextBridge, ipcRenderer } from 'electron'
import type { VideoInspectionProgress } from '../../src/utils/videoInspection'

contextBridge.exposeInMainWorld('electronAPI', {
  platform: process.platform,
  windowAPI: {
    openExternalLink: (url: string) => ipcRenderer.invoke('note:open-external-link', url),
    getRuntimeInfo: () => ipcRenderer.invoke('app:get-runtime-info'),
    getReleaseNoticeInfo: () => ipcRenderer.invoke('app:get-release-notice'),
    acknowledgeReleaseNotice: () => ipcRenderer.invoke('app:acknowledge-release-notice'),
    getAlwaysOnTop: () => ipcRenderer.invoke('window:get-always-on-top'),
    getFullscreen: () => ipcRenderer.invoke('window:get-fullscreen'),
    setFullscreen: (enabled: boolean) => ipcRenderer.invoke('window:set-fullscreen', enabled),
    minimize: () => ipcRenderer.invoke('window:minimize'),
    toggleMaximize: () => ipcRenderer.invoke('window:toggle-maximize'),
    close: () => ipcRenderer.invoke('window:close'),
    moveBy: (deltaX: number, deltaY: number) =>
      ipcRenderer.send('window:move-by', { deltaX, deltaY }),
  },
  projectAPI: {
    readClipboardText: () => clipboard.readText(),
    writeClipboardText: (text: string) => clipboard.writeText(text),
    revealFileInFolder: (path: string) => ipcRenderer.invoke('reveal-file-in-folder', { path }),
    openProxiesFolder: (projectPath: string | null) =>
      ipcRenderer.invoke('open-proxies-folder', { projectPath }),
    openProjectDialog: () => ipcRenderer.invoke('open-project-dialog'),
    openProjectByPath: (path: string) =>
      ipcRenderer.invoke('open-project-by-path', { path }),
    saveProject: (payload: { projectData: unknown; path: string | null }) =>
      ipcRenderer.invoke('save-project', payload),
    saveProjectAs: (payload: { projectData: unknown; currentPath?: string | null }) =>
      ipcRenderer.invoke('save-project-as', payload),
    getRecentProjects: () => ipcRenderer.invoke('get-recent-projects'),
    showUnsavedDialog: (opts?: { fileLabel?: string }) =>
      ipcRenderer.invoke('show-unsaved-dialog', opts ?? {}),
    confirmCloseWindow: () => ipcRenderer.invoke('window:confirm-close'),
    resolveImageSource: (path: string) =>
      ipcRenderer.invoke('resolve-image-source', path),
    resolveVideoSource: (
      path: string,
      options?: { projectPath?: string | null; existingProxyPath?: string | null; generateProxy?: boolean | 'if-needed' },
    ) =>
      ipcRenderer.invoke('resolve-video-source', { path, ...(options ?? {}) }),
    generateVideoProxies: (payload: { paths: string[]; projectPath?: string | null }) =>
      ipcRenderer.invoke('generate-video-proxies', payload),
    getVideoFrameInfo: (path: string) => ipcRenderer.invoke('video:get-frame-info', path),
    prepareVideoAudio: (sourcePath: string, playbackPath: string) => ipcRenderer.invoke('video:prepare-audio', { sourcePath, playbackPath }),
    inspectVideoSources: (payload: { paths: string[]; projectPath?: string | null; parallel?: boolean; requestId?: string }) =>
      ipcRenderer.invoke('inspect-video-sources', payload),
    confirmGenerateProxies: (payload: { count: number; unsavedProject: boolean }) =>
      ipcRenderer.invoke('confirm-generate-proxies', payload),
    pickMontageFiles: () => ipcRenderer.invoke('review:pick-files'),
    montageImagePath: (data: string) => ipcRenderer.invoke('review:image-path', data),
    pickFolderDialog: () => ipcRenderer.invoke('pick-folder-dialog'),
    enumerateFolderMedia: (folderPath: string) =>
      ipcRenderer.invoke('enumerate-folder-media', folderPath),
    duplicateMediaImportDialog: (payload: { count: number }) =>
      ipcRenderer.invoke('duplicate-media-import-dialog', payload),
    getStudioImportLayout: (year: string, project: string, kind?: 'prm' | 'dailies') => ipcRenderer.invoke('studio:get-import-layout', { year, project, kind }),
    prepareReviewDelivery: (directory:string,scene:SceneExport,targets?:Record<string,number>) => ipcRenderer.invoke('review:prepare-delivery',directory,scene,targets),
    sendReviewDelivery: (token:string,choices:unknown[]) => ipcRenderer.invoke('review:send-delivery',token,choices),
    exportScene: (kind: ExportKind, scene: SceneExport, id: string) => ipcRenderer.invoke('review:export', kind, scene, id),
    cancelSceneExport: (id: string) => ipcRenderer.send('review:cancel-export', id),
    resolvePrmAudio: (source: string) => ipcRenderer.invoke('review:prm-audio', source),
    assembleScene: (source: string, priorities: string[]) => ipcRenderer.invoke('review:assemble-scene', source, priorities),
    comparisonSources: (source: string) => ipcRenderer.invoke('review:comparison-sources', source),
    stepMediaVersion: (path: string, direction: string) => ipcRenderer.invoke('media:step-version',path,direction),
    scanMediaVersions: (paths: string[]) => ipcRenderer.invoke('media:scan-versions', paths),
    scanDailies: (payload: { year: string; project: string; episode?: string; scene: string; priorities: string[] }) =>
      ipcRenderer.invoke('scan-dailies', payload),
    getDailiesYears: () => ipcRenderer.invoke('dailies:get-years'),
    getDailiesProjects: (year: string) => ipcRenderer.invoke('dailies:get-projects', { year }),
    getDailiesScenes: (year: string, project: string, episode?: string) => ipcRenderer.invoke('dailies:get-scenes', { year, project, episode }),
    scanPrm: (payload: { year: string; project: string; episode?: string; scene: string; priorities: string[]; lastVersionOnly?: boolean }) =>
      ipcRenderer.invoke('scan-prm', payload),
    scanPrmProject: (payload: PrmProjectScanOptions) => ipcRenderer.invoke('scan-prm-project', payload),
    importPrmProjectBriefs: (payload: PrmProjectBriefRequest) => ipcRenderer.invoke('prm:import-project-briefs', payload),
    importPrmBriefs: (payload: { project: string; episode?: string; scene: string; fileNames: string[] }) => ipcRenderer.invoke('prm:import-briefs', payload),
    getPrmYears: () => ipcRenderer.invoke('prm:get-years'),
    getPrmProjects: (year: string) => ipcRenderer.invoke('prm:get-projects', { year }),
    getPrmScenes: (year: string, project: string, episode?: string) => ipcRenderer.invoke('prm:get-scenes', { year, project, episode }),
  },
})

// Menu actions: main process sends IPC -> preload dispatches DOM event.
ipcRenderer.on('project:menu-action', (_event, payload) => {
  window.dispatchEvent(
    new CustomEvent('project-menu-action', {
      detail: payload,
    }),
  )
})

ipcRenderer.on('app:edit-command', (_event, payload: { command: string }) => {
  window.dispatchEvent(
    new CustomEvent('app-edit-command', {
      detail: payload,
    }),
  )
})

ipcRenderer.on('app:show-help', () => {
  window.dispatchEvent(new CustomEvent('app-show-help'))
})

ipcRenderer.on('app:open-settings', () => {
  window.dispatchEvent(new CustomEvent('app-open-settings'))
})

ipcRenderer.on('app:request-unsaved-close', (_event, payload: { fileLabel?: string }) => {
  window.dispatchEvent(
    new CustomEvent('app-request-unsaved-close', {
      detail: payload ?? {},
    }),
  )
})

ipcRenderer.on('window:always-on-top-changed', (_event, payload: { value: boolean }) => {
  window.dispatchEvent(
    new CustomEvent('previewv-always-on-top', {
      detail: payload,
    }),
  )
})

ipcRenderer.on('window:fullscreen-changed', (_event, payload: { value: boolean }) => {
  window.dispatchEvent(
    new CustomEvent('previewv-fullscreen-changed', {
      detail: payload,
    }),
  )
})

ipcRenderer.on(
  'video-proxy-progress',
  (
    _event,
    payload: { stage: 'start' | 'progress' | 'done'; completed: number; total: number; line: string },
  ) => {
    window.dispatchEvent(
      new CustomEvent('video-proxy-progress', {
        detail: payload,
      }),
    )
  },
)

ipcRenderer.on('review:export-progress', (_event, detail) => window.dispatchEvent(new CustomEvent('review-export-progress', {detail})))
ipcRenderer.on('video-inspection-progress', (_event, payload: VideoInspectionProgress) => {
  window.dispatchEvent(new CustomEvent('video-inspection-progress', { detail: payload }))
})

// Open a project by file path (Windows double click / file association)
ipcRenderer.on('app-open-project-by-path', (_event, payload: { path: string }) => {
  ;(window as any).__previewvPendingProjectPath = payload.path
  window.dispatchEvent(
    new CustomEvent('app-open-project-by-path', {
      detail: payload,
    }),
  )
})
