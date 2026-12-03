import type { DeliveryPlan, DeliveryChoice, DeliveryResult } from './utils/reviewDelivery'
import type { SceneExport, ExportKind } from './utils/sceneDrawings'
import type { SceneAssembly } from './utils/sceneReview'
import type { MediaVersionScan } from './utils/mediaVersionTypes'
import type { ReleaseNoticeInfo } from './utils/releaseNotes'
import type { VideoAudioResult } from './utils/videoAudio'
import type { ImageStorage } from './types'
import type { DeserializedProject } from './types/project'
import type { VideoFrameInfo } from './utils/videoFrames'
import type { PrmBriefRequest, PrmBriefResult, PrmProjectBriefRequest } from './utils/cerebroBrief'
import type { StudioImportKind, StudioImportLayout, PrmProjectScanOptions, PrmSceneFiles } from './utils/studioImportPath'

/** Window-level helpers from main (always-on-top, etc.). */
export interface ElectronWindowAPI {
  openExternalLink: (url: string) => Promise<boolean>
  getRuntimeInfo: () => Promise<AppRuntimeInfo>
  getReleaseNoticeInfo: () => Promise<ReleaseNoticeInfo>
  acknowledgeReleaseNotice: () => Promise<void>
  getAlwaysOnTop: () => Promise<boolean>
  getFullscreen: () => Promise<boolean>
  setFullscreen: (enabled: boolean) => Promise<void>
  minimize: () => Promise<void>
  toggleMaximize: () => Promise<void>
  close: () => Promise<void>
  moveBy: (deltaX: number, deltaY: number) => void
}

export interface AppRuntimeInfo {
  version: string
  isPackaged: boolean
  installDirectory: string | null
  versionMarkerPath: string | null
}

/** Типы API, проброшенные из electron/preload (см. contextBridge). */
export interface ElectronProjectAPI {
  readClipboardText: () => string
  writeClipboardText: (text: string) => void
  revealFileInFolder: (path: string) => Promise<boolean>
  /** Opens `Prores_proxy_temp` next to the project, or on the Desktop if the project is unsaved. */
  openProxiesFolder: (projectPath: string | null) => Promise<boolean>
  openProjectDialog: () => Promise<{ path: string; project: DeserializedProject } | null>
  openProjectByPath: (path: string) => Promise<{ path: string; project: DeserializedProject } | null>
  saveProject: (payload: {
    projectData: unknown
    path: string | null
  }) => Promise<{ path: string; project: DeserializedProject } | null>
  saveProjectAs: (payload: {
    projectData: unknown
    currentPath?: string | null
  }) => Promise<{ path: string; project: DeserializedProject } | null>
  getRecentProjects: () => Promise<string[]>
  showUnsavedDialog: (opts?: { fileLabel?: string }) => Promise<'save' | 'discard' | 'cancel'>
  confirmCloseWindow: () => Promise<void>
  resolveImageSource: (path: string) => Promise<ResolvedImageImport>
  resolveVideoSource: (
    path: string,
    options?: { projectPath?: string | null; existingProxyPath?: string | null; generateProxy?: boolean | 'if-needed' },
  ) => Promise<ResolvedVideoImport>
  generateVideoProxies: (payload: {
    paths: string[]
    projectPath?: string | null
  }) => Promise<Array<{ path: string; resolved: ResolvedVideoImport }>>
  prepareVideoAudio: (sourcePath: string, playbackPath: string) => Promise<VideoAudioResult>
  getVideoFrameInfo: (path: string) => Promise<VideoFrameInfo | null>
  inspectVideoSources: (payload: {
    paths: string[]
    projectPath?: string | null
    parallel?: boolean
    requestId?: string
  }) => Promise<Array<{ path: string; isProres: boolean; isMjpeg: boolean; hasProxy: boolean }>>
  confirmGenerateProxies: (payload: { count: number; unsavedProject: boolean }) => Promise<boolean>
  pickMontageFiles: () => Promise<string[]>
  montageImagePath: (data: string) => Promise<string>
  pickFolderDialog: () => Promise<string | null>
  enumerateFolderMedia: (folderPath: string) => Promise<string[]>
  duplicateMediaImportDialog: (payload: {
    count: number
  }) => Promise<'add' | 'skip' | 'cancel'>
  getStudioImportLayout: (year: string, project: string, kind?: StudioImportKind) => Promise<StudioImportLayout>
  prepareReviewDelivery: (directory:string,scene:SceneExport,targets?:Record<string,number>) => Promise<DeliveryPlan>
  sendReviewDelivery: (token:string,choices:DeliveryChoice[]) => Promise<DeliveryResult[]>
  exportScene: (kind: ExportKind, scene: SceneExport, id: string) => Promise<string | null>
  cancelSceneExport: (id: string) => void
  resolvePrmAudio: (source: string) => Promise<string | null>
  assembleScene: (source: string, priorities: string[]) => Promise<SceneAssembly>
  comparisonSources: (source: string) => Promise<{ paths: string[]; initial: string | null; prm: boolean }>
  stepMediaVersion: (path: string, direction: 'up' | 'down') => Promise<string | null>
  scanMediaVersions: (paths: string[]) => Promise<MediaVersionScan>
  scanDailies: (payload: {
    year: string
    project: string
    episode?: string
    scene: string
    priorities: string[]
    lastVersionOnly?: boolean
  }) => Promise<string[]>
  getDailiesYears: () => Promise<string[]>
  getDailiesProjects: (year: string) => Promise<string[]>
  getDailiesScenes: (year: string, project: string, episode?: string) => Promise<string[]>
  scanPrm: (payload: {
    year: string
    project: string
    episode?: string
    scene: string
    priorities: string[]
    lastVersionOnly?: boolean
  }) => Promise<string[]>
  scanPrmProject: (payload: PrmProjectScanOptions) => Promise<PrmSceneFiles[]>
  importPrmBriefs: (payload: PrmBriefRequest) => Promise<PrmBriefResult>
  importPrmProjectBriefs: (payload: PrmProjectBriefRequest) => Promise<PrmBriefResult[]>
  getPrmYears: () => Promise<string[]>
  getPrmProjects: (year: string) => Promise<string[]>
  getPrmScenes: (year: string, project: string, episode?: string) => Promise<string[]>
}

export interface ResolvedImageImport {
  srcUrl: string
  storage: ImageStorage
  naturalWidth: number
  naturalHeight: number
  width: number
  height: number
  sourceFilePath?: string
  projectAssetPath?: string
}

export interface ResolvedVideoImport {
  srcUrl: string
  sourceFilePath: string
  transcoded: boolean
  proxyFilePath?: string
  proxyForSourcePath?: string
}
