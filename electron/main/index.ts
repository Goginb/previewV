import {
  app,
  BrowserWindow,
  shell,
  protocol,
  dialog,
  ipcMain,
  Menu,
  nativeImage,
} from 'electron'
import { spawn } from 'child_process'
import { createHash, randomUUID } from 'crypto'
import { tmpdir } from 'os'
import ffmpegStatic from 'ffmpeg-static'
import { join, basename, dirname, extname, normalize } from 'path'
import { createReadStream } from 'fs'
import { promises as fs } from 'fs'
import { Readable } from 'stream'

import { imageTileViewSize } from '../../src/utils/tileSizing'
import { createVideoFrameProbe } from './videoFrameProbe'
import { createVideoCodecProbe } from './videoCodecProbe'
import type { VideoInspectionProgress } from '../../src/utils/videoInspection'
import { createVideoAudioRepair, createPrmAudioCache, hasAudioStream } from './videoAudio'
import { isSupportedNoteUrl } from '../../src/utils/noteLinks'
import {
  deserializeProject,
  isDataUrl,
  localPathToMediaUrl,
  mediaUrlToLocalPath,
  serializeProject,
} from '../../src/utils/projectSerializer'
import type { CanvasItem, ImageItem } from '../../src/types'
import type { DeserializedProject, ProjectFile } from '../../src/types/project'
import { installSceneExport } from './sceneExport'
import { assembleScene, comparisonSources } from './sceneReview'
import { listComparisonVersions, scanMediaVersions } from './mediaVersionScanner'
import { scanDailiesFolder, getDailiesYears, getDailiesProjects, getDailiesScenes } from './dailiesScanner'
import { scanPrmFolder, scanPrmProject, getPrmYears, getPrmProjects, getPrmScenes } from './prmScanner'
import { importPrmBriefs, importPrmProjectBriefs } from './cerebroPrmBriefs'
import { getStudioImportLayout } from './studioImportPaths'
import { mapConcurrent } from '../../src/utils/mapConcurrent'
import { acknowledgeReleaseVersion, readLastSeenVersion } from './releaseNotice'

const PROJECT_EXT = '.previewv'

const FFMPEG_BIN_NAME = process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg'
const SPAWN_OPTS = process.platform === 'win32' ? ({ windowsHide: true } as const) : {}

const PROJECT_OPEN_CHANNEL = 'app-open-project-by-path'
const VERSION_MARKER_FILE = 'version'
const LEGACY_VERSION_MARKER_PREFIX = 'PreviewV version '
const LEGACY_VERSION_MARKER_SUFFIX = '.txt'
const VIDEO_DEBUG_LOG_FILE = 'video-debug.log'

function videoDebugLogPath(): string {
  return join(app.getPath('userData'), VIDEO_DEBUG_LOG_FILE)
}

async function appendVideoDebugLog(message: string): Promise<void> {
  try {
    const line = `[${new Date().toISOString()}] ${message}\n`
    await fs.appendFile(videoDebugLogPath(), line, 'utf8')
    if (app.isPackaged) {
      const installLogPath = join(dirname(process.execPath), VIDEO_DEBUG_LOG_FILE)
      await fs.appendFile(installLogPath, line, 'utf8').catch(() => {})
    }
  } catch {
    // ignore log write errors
  }
}

async function syncVersionMarker(targetDir: string, version: string): Promise<string | null> {
  const markerPath = join(targetDir, VERSION_MARKER_FILE)
  const markerContent = `${version}\n`

  try {
    const entries = await fs.readdir(targetDir, { withFileTypes: true })
    await Promise.all(
      entries
        .filter(
          (entry) =>
            entry.isFile() &&
            (entry.name === VERSION_MARKER_FILE ||
              (entry.name.startsWith(LEGACY_VERSION_MARKER_PREFIX) &&
                entry.name.endsWith(LEGACY_VERSION_MARKER_SUFFIX))) &&
            entry.name !== VERSION_MARKER_FILE,
        )
        .map((entry) => fs.rm(join(targetDir, entry.name), { force: true })),
    )

    let currentContent: string | null = null
    try {
      currentContent = await fs.readFile(markerPath, 'utf8')
    } catch {
      currentContent = null
    }

    if (currentContent !== markerContent) {
      await fs.writeFile(markerPath, markerContent, 'utf8')
    }

    return markerPath
  } catch (error) {
    console.warn('[PreviewV] Failed to sync version marker:', error)
    return null
  }
}

async function syncInstalledVersionMarker(): Promise<string | null> {
  if (!app.isPackaged) return null
  return syncVersionMarker(dirname(process.execPath), app.getVersion())
}

function isKnownWebStreamCloseError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  const e = error as { code?: unknown; message?: unknown; stack?: unknown }
  const code = typeof e.code === 'string' ? e.code : ''
  const message = typeof e.message === 'string' ? e.message : ''
  const stack = typeof e.stack === 'string' ? e.stack : ''
  return (
    code === 'ERR_INVALID_STATE' &&
    message.includes('Controller is already closed') &&
    stack.includes('node:internal/webstreams')
  )
}

process.on('uncaughtException', (error) => {
  if (isKnownWebStreamCloseError(error)) {
    // Avoid hard-crashing packaged app on known Node stream adapter edge-case.
    console.warn('[PreviewV] Ignored known webstream close error:', (error as Error).message)
    return
  }
  throw error
})

function findPreviewVPathFromArgv(argv: string[]): string | null {
  const found = argv.find((a) => typeof a === 'string' && a.toLowerCase().endsWith(PROJECT_EXT))
  if (!found) return null
  try {
    return decodeURIComponent(found)
  } catch {
    return found
  }
}

function mimeFromMediaExt(filePath: string): string {
  const ext = extname(filePath).toLowerCase()
  const map: Record<string, string> = {
    '.mp4': 'video/mp4',
    '.webm': 'video/webm',
    // Many H.264 MOV files decode reliably in Chromium when served as mp4 video.
    '.mov': 'video/mp4',
    '.mkv': 'video/x-matroska',
    '.avi': 'video/x-msvideo',
    '.m4v': 'video/x-m4v',
    '.ogv': 'video/ogg',
  }
  return map[ext] ?? 'application/octet-stream'
}

/**
 * MP4 seeking uses byte-range requests. net.fetch(file://) under a custom scheme often does not
 * return 206 + Content-Range; without that, video.currentTime seeks fail or snap back.
 */
async function serveMediaProtocolRequest(request: Request): Promise<Response> {
  const filePath = normalize(mediaUrlToLocalPath(request.url))
  if (!filePath) {
    return new Response(null, { status: 404, statusText: 'Not Found' })
  }

  try {
    await fs.access(filePath)
  } catch {
    return new Response(null, { status: 404, statusText: 'Not Found' })
  }

  const st = await fs.stat(filePath)
  const fileSize = st.size
  const mime = mimeFromMediaExt(filePath)
  const rangeHeader = request.headers.get('range')

  if (rangeHeader) {
    const m = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader.trim())
    if (m) {
      let start = m[1] === '' ? 0 : parseInt(m[1], 10)
      let end = m[2] === '' ? fileSize - 1 : parseInt(m[2], 10)
      if (Number.isNaN(start)) start = 0
      if (Number.isNaN(end)) end = fileSize - 1
      if (start >= fileSize) {
        return new Response(null, {
          status: 416,
          headers: { 'Content-Range': `bytes */${fileSize}` },
        })
      }
      end = Math.min(end, fileSize - 1)
      const chunkSize = end - start + 1
      const nodeStream = createReadStream(filePath, { start, end })
      const body = Readable.toWeb(nodeStream) as unknown as ReadableStream<Uint8Array>
      return new Response(body, {
        status: 206,
        headers: {
          'Content-Type': mime,
          'Content-Length': String(chunkSize),
          'Content-Range': `bytes ${start}-${end}/${fileSize}`,
          'Accept-Ranges': 'bytes',
        },
      })
    }
  }

  const nodeStream = createReadStream(filePath)
  const body = Readable.toWeb(nodeStream) as unknown as ReadableStream<Uint8Array>
  return new Response(body, {
    status: 200,
    headers: {
      'Content-Type': mime,
      'Content-Length': String(fileSize),
      'Accept-Ranges': 'bytes',
    },
  })
}

let pendingOpenPath: string | null = findPreviewVPathFromArgv(process.argv)

if (process.platform === 'darwin') {
  app.on('open-file', (event, filePath) => {
    event.preventDefault()
    if (!filePath.toLowerCase().endsWith(PROJECT_EXT)) return
    if (app.isReady()) {
      sendOpenProjectToRenderer(filePath)
      if (activeWindow) revealWindow(activeWindow)
    } else {
      pendingOpenPath = filePath
    }
  })
}

app.commandLine.appendSwitch('no-sandbox')
// Keep default Chromium video pipeline on Windows.
// For some H.264 MOV sources, forcing decode/overlay disable can result
// in black frames even when playback state advances.

// Intentionally allow multiple independent PreviewV processes/windows.
// This lets users open unrelated projects side-by-side without reusing a single app instance.

// Must be called before app is ready.
// Registers a privileged "media://" scheme that the renderer can use
// to stream local video files without any webSecurity or CORS issues.
protocol.registerSchemesAsPrivileged([
  {
    scheme: 'media',
    privileges: {
      secure: true,
      supportFetchAPI: true,
      stream: true,       // essential for <video> seeking / range requests
      bypassCSP: true,
    },
  },
])

const RECENTS_FILE = 'recent-projects.json'
const PROJECT_ASSET_DIR_SUFFIX = '.assets'
const PREVIEW_CACHE_DIR = join(tmpdir(), 'previewv-raster-cache')
const PREVIEW_IMAGE_EXT = new Set(['.tif', '.tiff', '.dpx', '.exr'])
const DIRECT_IMAGE_EXT = new Set(['.jpg', '.jpeg', '.png', '.webp', '.gif', '.bmp'])
// Keep runtime proxying for containers that frequently fail in Chromium,
// but do not auto-proxy generic .mov files: they should stay direct unless
// explicitly handled by the ProRes branch above.
const VIDEO_PROXY_EXT = new Set(['.mkv', '.avi', '.m4v'])
const PRORES_PROXY_DIR_NAME = 'Prores_proxy_temp'
const rasterPreviewCache = new Map<
  string,
  { mtimeMs: number; size: number; previewPath: string; width: number; height: number }
>()
const videoProxyCache = new Map<string, { mtimeMs: number; size: number; proxyPath: string }>()

/** Recursive folder import: same extensions as the canvas (video + raster). */
const FOLDER_VIDEO_EXT = new Set(['.mp4', '.webm', '.mov', '.mkv', '.avi', '.m4v', '.ogv'])
const FOLDER_IMAGE_EXT = new Set([
  '.jpg',
  '.jpeg',
  '.png',
  '.webp',
  '.gif',
  '.bmp',
  '.tif',
  '.tiff',
  '.dpx',
  '.exr',
])

function isMediaFileExt(ext: string): boolean {
  const e = ext.toLowerCase()
  return FOLDER_VIDEO_EXT.has(e) || FOLDER_IMAGE_EXT.has(e)
}

function normalizePathKey(filePath: string): string {
  return normalize(filePath).replace(/\\/g, '/').toLowerCase()
}

function projectAssetDir(projectPath: string): string {
  return `${projectPath}${PROJECT_ASSET_DIR_SUFFIX}`
}

function resolveProjectAssetPath(projectPath: string, relativePath: string): string {
  const parts = relativePath.split('/').filter(Boolean)
  return join(projectAssetDir(projectPath), ...parts)
}

function projectVideoSnapshotDir(projectPath: string): string {
  return `${projectPath}.video-proxy-cache`
}

function sanitizeAssetSegment(value: string): string {
  const trimmed = value.trim().replace(/\.[^.]+$/, '')
  const cleaned = trimmed.replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/-+/g, '-')
  return cleaned.replace(/^-|-$/g, '') || 'image'
}

function buildProjectAssetRelativePath(item: ImageItem, kind: 'asset' | 'preview'): string {
  const base = sanitizeAssetSegment(item.fileName ?? item.id)
  const suffix = kind === 'preview' ? 'preview' : 'image'
  return `images/${base}-${item.id}-${suffix}.png`
}

function dataUrlToBuffer(dataUrl: string): Buffer {
  const match = /^data:.*?;base64,(.+)$/i.exec(dataUrl)
  if (!match) {
    throw new Error('Unsupported data URL payload')
  }
  return Buffer.from(match[1], 'base64')
}

async function loadNativeImageSize(filePath: string): Promise<{ width: number; height: number }> {
  let img = nativeImage.createFromPath(filePath)
  if (img.isEmpty()) {
    const buf = await fs.readFile(filePath)
    img = nativeImage.createFromBuffer(buf)
  }
  const size = img.getSize()
  if (!size.width || !size.height) {
    throw new Error(`Failed to read image dimensions for "${basename(filePath)}"`)
  }
  return size
}

async function getUtifModule() {
  const mod = await import('utif')
  return (mod as { default?: typeof mod }).default ?? mod
}

async function ensurePreviewCacheDir(): Promise<void> {
  await fs.mkdir(PREVIEW_CACHE_DIR, { recursive: true })
}

async function ensureVideoProxyCacheDir(): Promise<void> {
  await fs.mkdir(getVideoProxyCacheDir(), { recursive: true })
}

async function ensureFfmpegRuntimeCacheDir(): Promise<void> {
  await fs.mkdir(getFfmpegRuntimeCacheDir(), { recursive: true })
}

function previewCacheFilePath(filePath: string): string {
  const hash = createHash('sha1').update(normalizePathKey(filePath)).digest('hex').slice(0, 16)
  return join(PREVIEW_CACHE_DIR, `${hash}.png`)
}

function videoProxyCacheFilePath(filePath: string): string {
  const hash = createHash('sha1')
    .update(`v3:${normalizePathKey(filePath)}`)
    .digest('hex')
    .slice(0, 16)
  return join(getVideoProxyCacheDir(), `${hash}.mp4`)
}

function projectVideoSnapshotProxyPath(projectPath: string, sourceFilePath: string): string {
  const hash = createHash('sha1').update(normalizePathKey(sourceFilePath)).digest('hex').slice(0, 16)
  return join(projectVideoSnapshotDir(projectPath), `${hash}.mp4`)
}

function getVideoProxyCacheDir(): string {
  // Runtime-only proxy folder: ephemeral, not persisted as project cache.
  return join(tmpdir(), 'previewv-video-runtime-proxy')
}

function getDesktopProresProxyDir(): string {
  return join(app.getPath('desktop'), PRORES_PROXY_DIR_NAME)
}

function getProjectProresProxyDir(projectPath: string): string {
  return join(dirname(projectPath), PRORES_PROXY_DIR_NAME)
}

/** Sanitize source file stem for a proxy filename (keep letters including Cyrillic; strip Windows-invalid chars). */
function sanitizeWindowsFileStem(stem: string): string {
  let s = stem.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
  s = s.replace(/[. ]+$/g, '').trim()
  return s || 'video'
}

/**
 * Persistent H.264 proxies in `Prores_proxy_temp`: `<sourceStem>_proxy_<8hex>.mp4`.
 * Short hash keeps names unique when different sources share the same basename.
 */
function persistentProxyFileNameForSource(sourcePath: string): string {
  const ext = extname(sourcePath)
  const stem = basename(sourcePath, ext)
  const safe = sanitizeWindowsFileStem(stem)
  const id = createHash('sha1').update(normalizePathKey(sourcePath)).digest('hex').slice(0, 8)
  return `${safe}_proxy_${id}.mp4`
}

/** @deprecated — discover only; new proxies use {@link persistentProxyFileNameForSource} */
function legacyProresProxyFileName(normalizedPath: string): string {
  const ext = extname(normalizedPath)
  return `${basename(normalizedPath, ext)}-${createHash('sha1')
    .update(normalizePathKey(normalizedPath))
    .digest('hex')
    .slice(0, 10)}.mp4`
}

/** @deprecated — discover only */
function legacyPlaybackProxyFileName(normalizedPath: string): string {
  const ext = extname(normalizedPath)
  const base = basename(normalizedPath, ext)
  const hash = createHash('sha1')
    .update(`playback:${normalizePathKey(normalizedPath)}`)
    .digest('hex')
    .slice(0, 10)
  return `${base}-${hash}-playback.mp4`
}

async function findPersistentProxyInDirs(
  dirs: string[],
  normalizedPath: string,
  sourceMtimeMs: number,
  kind: 'prores' | 'mjpeg',
): Promise<string | null> {
  const names: string[] = [persistentProxyFileNameForSource(normalizedPath)]
  if (kind === 'prores') names.push(legacyProresProxyFileName(normalizedPath))
  if (kind === 'mjpeg') names.push(legacyPlaybackProxyFileName(normalizedPath))
  for (const dir of dirs) {
    for (const name of names) {
      const candidate = join(dir, name)
      try {
        const proxyStat = await fs.stat(candidate)
        if (proxyStat.isFile() && proxyStat.mtimeMs >= sourceMtimeMs) return candidate
      } catch {
        // keep scanning
      }
    }
  }
  return null
}

function isLegacyTempProxyPath(filePath: string): boolean {
  const n = normalizePathKey(filePath)
  return n.includes('previewv-video-proxy-cache/')
}

async function resolveExistingVideoPath(filePath: string): Promise<string> {
  const normalizedPath = normalize(filePath)
  try {
    await fs.access(normalizedPath)
    return normalizedPath
  } catch {
    // continue to compatibility fallback
  }

  if (isLegacyTempProxyPath(normalizedPath) && app.isPackaged) {
    const migratedPath = join(getVideoProxyCacheDir(), basename(normalizedPath))
    await appendVideoDebugLog(`migrated legacy temp proxy path "${normalizedPath}" -> "${migratedPath}"`)
    return migratedPath
  }

  return normalizedPath
}

function getFfmpegRuntimeCacheDir(): string {
  // Keep runtime ffmpeg in userData to avoid endpoint policies that often block
  // execution from temp/network locations.
  return join(app.getPath('userData'), 'ffmpeg-runtime')
}

async function renderTiffPreview(filePath: string, outputPath: string): Promise<{ width: number; height: number }> {
  const UTIF = await getUtifModule()
  const input = await fs.readFile(filePath)
  const ab = input.buffer.slice(input.byteOffset, input.byteOffset + input.byteLength)
  const ifds = UTIF.decode(ab)
  if (!ifds.length) throw new Error('TIFF: no frames')
  UTIF.decodeImage(ab, ifds[0])
  const ifd = ifds[0]
  const width = ifd.width
  const height = ifd.height
  if (!width || !height) throw new Error('TIFF: invalid dimensions')
  const rgba = UTIF.toRGBA8(ifd)
  const bitmap = Buffer.from(rgba.buffer, rgba.byteOffset, rgba.byteLength)
  const png = nativeImage.createFromBitmap(bitmap, { width, height }).toPNG()
  await fs.writeFile(outputPath, png)
  return { width, height }
}

let _cachedFfmpegPath: string | null = null

async function getFfmpegPath(): Promise<string> {
  if (_cachedFfmpegPath) return _cachedFfmpegPath

  const canExecuteFfmpeg = async (bin: string): Promise<boolean> => {
    return await new Promise<boolean>((resolve) => {
      const p = spawn(bin, ['-version'], SPAWN_OPTS)
      const timer = setTimeout(() => {
        try {
          p.kill()
        } catch {
          // ignore
        }
        resolve(false)
      }, 6000)
      p.on('error', () => {
        clearTimeout(timer)
        resolve(false)
      })
      p.on('close', (code) => {
        clearTimeout(timer)
        resolve(code === 0)
      })
    })
  }

  const candidates: string[] = [join(process.resourcesPath, 'ffmpeg', FFMPEG_BIN_NAME)]
  if (ffmpegStatic) candidates.push(ffmpegStatic)

  let ff: string | null = null
  for (const candidate of candidates) {
    try {
      await fs.access(candidate)
      if (await canExecuteFfmpeg(candidate)) {
        ff = candidate
        break
      }
    } catch {
      // try next candidate
    }
  }

  // Some endpoints block execution from Program Files/resources paths.
  // Mirror bundled binary to userData and run from there as a robust fallback.
  if (!ff) {
    const bundled = join(process.resourcesPath, 'ffmpeg', FFMPEG_BIN_NAME)
    try {
      await fs.access(bundled)
      await ensureFfmpegRuntimeCacheDir()
      const runtimeFfmpeg = join(getFfmpegRuntimeCacheDir(), FFMPEG_BIN_NAME)
      await fs.copyFile(bundled, runtimeFfmpeg)
      if (process.platform !== 'win32') {
        await fs.chmod(runtimeFfmpeg, 0o755)
      }
      if (await canExecuteFfmpeg(runtimeFfmpeg)) {
        ff = runtimeFfmpeg
      }
    } catch {
      // ignore, continue to PATH fallback
    }
  }

  if (!ff) ff = 'ffmpeg'
  _cachedFfmpegPath = ff
  return ff
}

let ffprobePathPromise: Promise<string> | null = null
async function canExecuteFfprobe(binary: string): Promise<boolean> {
  return new Promise(resolve => {
    const child = spawn(binary, ['-version'], { ...SPAWN_OPTS, stdio: 'ignore' })
    const timer = setTimeout(() => { child.kill(); resolve(false) }, 6000)
    child.on('error', () => { clearTimeout(timer); resolve(false) })
    child.on('close', code => { clearTimeout(timer); resolve(code === 0) })
  })
}
function getFfprobePath(): Promise<string> {
  if (ffprobePathPromise) return ffprobePathPromise
  ffprobePathPromise = (async () => {
    const name = process.platform === 'win32' ? 'ffprobe.exe' : 'ffprobe'
    const candidates = [
      join(process.resourcesPath, 'ffprobe', name),
      join(__dirname, '..', '..', 'node_modules', 'ffprobe-static', 'bin', process.platform, process.arch, name),
    ]
    for (const candidate of candidates) {
      try {
        await fs.access(candidate)
        if (await canExecuteFfprobe(candidate)) return candidate
        await ensureFfmpegRuntimeCacheDir()
        const runtime = join(getFfmpegRuntimeCacheDir(), name)
        await fs.copyFile(candidate, runtime)
        if (process.platform !== 'win32') await fs.chmod(runtime, 0o755)
        if (await canExecuteFfprobe(runtime)) return runtime
      } catch { /* Try the next local binary. */ }
    }
    throw new Error('Bundled FFprobe is unavailable')
  })().catch(error => { ffprobePathPromise = null; throw error })
  return ffprobePathPromise
}
const getVideoFrameInfo = createVideoFrameProbe(getFfprobePath)
const detectPrimaryVideoCodec = createVideoCodecProbe(getFfprobePath)
const preparePrmAudio = createPrmAudioCache(getFfmpegPath, () => join(app.getPath('userData'), 'PreviewV-prm-audio'))
const prepareVideoAudio = createVideoAudioRepair(getFfmpegPath, getFfprobePath, () => join(app.getPath('userData'), 'audio-proxies'))

async function renderViaFfmpegPreview(filePath: string, outputPath: string): Promise<{ width: number; height: number }> {
  const ff = await getFfmpegPath()

  await new Promise<void>((resolve, reject) => {
    const p = spawn(ff, ['-y', '-i', filePath, '-frames:v', '1', outputPath], SPAWN_OPTS)
    let err = ''
    let settled = false
    const finish = (fn: () => void) => {
      if (settled) return
      settled = true
      clearTimeout(timeoutId)
      fn()
    }
    const timeoutId = setTimeout(() => {
      try {
        p.kill()
      } catch {
        // ignore
      }
      finish(() => reject(new Error(`ffmpeg preview timeout for "${basename(filePath)}"`)))
    }, 45_000)
    p.stderr?.on('data', (d: Buffer) => {
      err += d.toString()
    })
    p.on('error', (error) => finish(() => reject(error)))
    p.on('close', (code) => {
      if (settled) return
      finish(() => {
        if (code === 0) resolve()
        else reject(new Error(err.trim() || `ffmpeg exited with code ${code}`))
      })
    })
  })

  return loadNativeImageSize(outputPath)
}

async function transcodeVideoProxy(filePath: string, outputPath: string): Promise<void> {
  const ff = await getFfmpegPath()

  await new Promise<void>((resolve, reject) => {
    const p = spawn(
      ff,
      [
        '-y',
        '-i',
        filePath,
        '-map',
        '0:v:0',
        '-c:v',
        'libx264',
        '-preset',
        'ultrafast',
        '-crf',
        '23',
        '-vf',
        'scale=trunc(min(1280\\,iw)/2)*2:trunc((min(1280\\,iw)/a)/2)*2',
        '-pix_fmt',
        'yuv420p',
        '-movflags',
        '+faststart',
        '-map',
        '0:a:0?',
        '-c:a',
        'aac',
        '-b:a',
        '160k',
        '-ac',
        '2',
        outputPath,
      ],
      SPAWN_OPTS,
    )
    let err = ''
    let settled = false
    const finish = (fn: () => void) => {
      if (settled) return
      settled = true
      clearTimeout(timeoutId)
      fn()
    }
    const timeoutId = setTimeout(() => {
      try {
        p.kill()
      } catch {
        // ignore
      }
      finish(() => reject(new Error(`ffmpeg proxy timeout for "${basename(filePath)}"`)))
    }, 900_000)
    p.stderr?.on('data', (d: Buffer) => {
      err += d.toString()
    })
    p.on('error', (error) => finish(() => reject(error)))
    p.on('close', (code) => {
      if (settled) return
      finish(() => {
        if (code === 0) resolve()
        else reject(new Error(err.trim() || `ffmpeg exited with code ${code}`))
      })
    })
  })
}

async function transcodeProresPersistentProxy(filePath: string, outputPath: string): Promise<void> {
  const ff = await getFfmpegPath()
  await new Promise<void>((resolve, reject) => {
    const p = spawn(
      ff,
      [
        '-y',
        '-i',
        filePath,
        '-map',
        '0:v:0',
        '-c:v',
        'libx264',
        '-preset',
        'veryfast',
        '-crf',
        '30',
        '-vf',
        'scale=trunc(min(960\\,iw)/2)*2:trunc((min(960\\,iw)/a)/2)*2',
        '-pix_fmt',
        'yuv420p',
        '-movflags',
        '+faststart',
        '-map',
        '0:a:0?',
        '-c:a',
        'aac',
        '-b:a',
        '160k',
        '-ac',
        '2',
        outputPath,
      ],
      SPAWN_OPTS,
    )
    let err = ''
    let settled = false
    const finish = (fn: () => void) => {
      if (settled) return
      settled = true
      clearTimeout(timeoutId)
      fn()
    }
    const timeoutId = setTimeout(() => {
      try {
        p.kill()
      } catch {
        // ignore
      }
      finish(() => reject(new Error(`ffmpeg prores proxy timeout for "${basename(filePath)}"`)))
    }, 900_000)
    p.stderr?.on('data', (d: Buffer) => {
      err += d.toString()
    })
    p.on('error', (error) => finish(() => reject(error)))
    p.on('close', (code) => {
      if (settled) return
      finish(() => {
        if (code === 0) resolve()
        else reject(new Error(err.trim() || `ffmpeg exited with code ${code}`))
      })
    })
  })
}

async function resolveVideoSourceFromPath(
  filePath: string,
  options?: { projectPath?: string | null; existingProxyPath?: string | null; generateProxy?: boolean | 'if-needed' },
): Promise<{
  srcUrl: string
  sourceFilePath: string
  transcoded: boolean
  proxyFilePath?: string
  proxyForSourcePath?: string
}> {
  const requestedPath = normalize(filePath)
  const normalizedPath = await resolveExistingVideoPath(requestedPath)
  await appendVideoDebugLog(`resolve-video-source request "${requestedPath}" -> "${normalizedPath}"`)
  const stat = await fs.stat(normalizedPath)
  if (!stat.isFile()) throw new Error('Not a file')

  const ext = extname(normalizedPath).toLowerCase()
  const preferredProjectPath = options?.projectPath ?? null
  const existingProxyPath = options?.existingProxyPath ? normalize(options.existingProxyPath) : null
  const shouldCheckProres = ext === '.mov'
  const codec = shouldCheckProres ? await detectPrimaryVideoCodec(normalizedPath) : null
  const isProres = codec === 'prores'
  const isMovMjpeg = codec === 'mjpeg'
  const generateProxy = options?.generateProxy === true || (options?.generateProxy === 'if-needed' && (isProres || isMovMjpeg))

  if (isProres) {
    const proxyDirs = preferredProjectPath
      ? [getProjectProresProxyDir(preferredProjectPath), getDesktopProresProxyDir()]
      : [getDesktopProresProxyDir()]
    const proxyFileName = persistentProxyFileNameForSource(normalizedPath)
    const proxyPath = join(proxyDirs[0], proxyFileName)

    const resolveExistingPersistentProxy = async (): Promise<string | null> => {
      return findPersistentProxyInDirs(proxyDirs, normalizedPath, stat.mtimeMs, 'prores')
    }

    if (existingProxyPath) {
      try {
        const existingStat = await fs.stat(existingProxyPath)
        if (existingStat.isFile()) {
          await appendVideoDebugLog(`using saved prores proxy "${existingProxyPath}"`)
          return {
            srcUrl: localPathToMediaUrl(existingProxyPath),
            sourceFilePath: normalizedPath,
            transcoded: true,
            proxyFilePath: existingProxyPath,
            proxyForSourcePath: normalizedPath,
          }
        }
      } catch {
        // continue with target proxy path
      }
    }

    const discoveredProxyPath = await resolveExistingPersistentProxy()
    if (discoveredProxyPath) {
      await appendVideoDebugLog(`using discovered prores proxy "${discoveredProxyPath}"`)
      return {
        srcUrl: localPathToMediaUrl(discoveredProxyPath),
        sourceFilePath: normalizedPath,
        transcoded: true,
        proxyFilePath: discoveredProxyPath,
        proxyForSourcePath: normalizedPath,
      }
    }

    if (!generateProxy) {
      await appendVideoDebugLog(`prores detected, keeping direct source until explicit proxy generation "${normalizedPath}"`)
      return {
        srcUrl: localPathToMediaUrl(normalizedPath),
        sourceFilePath: normalizedPath,
        transcoded: false,
      }
    }

    await fs.mkdir(proxyDirs[0], { recursive: true })
    try {
      const proxyStat = await fs.stat(proxyPath)
      if (proxyStat.isFile() && proxyStat.mtimeMs >= stat.mtimeMs) {
        await appendVideoDebugLog(`using persistent prores proxy "${proxyPath}"`)
        return {
          srcUrl: localPathToMediaUrl(proxyPath),
          sourceFilePath: normalizedPath,
          transcoded: true,
          proxyFilePath: proxyPath,
          proxyForSourcePath: normalizedPath,
        }
      }
    } catch {
      // proxy does not exist yet
    }

    await appendVideoDebugLog(`transcoding persistent prores proxy "${normalizedPath}" -> "${proxyPath}"`)
    try {
      await transcodeProresPersistentProxy(normalizedPath, proxyPath)
      return {
        srcUrl: localPathToMediaUrl(proxyPath),
        sourceFilePath: normalizedPath,
        transcoded: true,
        proxyFilePath: proxyPath,
        proxyForSourcePath: normalizedPath,
      }
    } catch (error) {
      await appendVideoDebugLog(
        `persistent prores transcode failed for "${normalizedPath}": ${
          error instanceof Error ? error.message : String(error)
        }`,
      )
      return {
        srcUrl: localPathToMediaUrl(normalizedPath),
        sourceFilePath: normalizedPath,
        transcoded: false,
      }
    }
  }

  if (isMovMjpeg) {
    const proxyDirs = preferredProjectPath
      ? [getProjectProresProxyDir(preferredProjectPath), getDesktopProresProxyDir()]
      : [getDesktopProresProxyDir()]
    const proxyFileName = persistentProxyFileNameForSource(normalizedPath)
    const proxyPath = join(proxyDirs[0], proxyFileName)

    const resolveExistingPlaybackProxy = async (): Promise<string | null> => {
      return findPersistentProxyInDirs(proxyDirs, normalizedPath, stat.mtimeMs, 'mjpeg')
    }

    if (existingProxyPath) {
      try {
        const existingStat = await fs.stat(existingProxyPath)
        if (existingStat.isFile()) {
          await appendVideoDebugLog(`using saved mjpeg playback proxy "${existingProxyPath}"`)
          return {
            srcUrl: localPathToMediaUrl(existingProxyPath),
            sourceFilePath: normalizedPath,
            transcoded: true,
            proxyFilePath: existingProxyPath,
            proxyForSourcePath: normalizedPath,
          }
        }
      } catch {
        // continue
      }
    }

    const discoveredPlayback = await resolveExistingPlaybackProxy()
    if (discoveredPlayback) {
      await appendVideoDebugLog(`using discovered mjpeg playback proxy "${discoveredPlayback}"`)
      return {
        srcUrl: localPathToMediaUrl(discoveredPlayback),
        sourceFilePath: normalizedPath,
        transcoded: true,
        proxyFilePath: discoveredPlayback,
        proxyForSourcePath: normalizedPath,
      }
    }

    if (!generateProxy) {
      await appendVideoDebugLog(
        `mjpeg mov detected, keeping direct source until proxy generation "${normalizedPath}"`,
      )
      return {
        srcUrl: localPathToMediaUrl(normalizedPath),
        sourceFilePath: normalizedPath,
        transcoded: false,
      }
    }

    await fs.mkdir(proxyDirs[0], { recursive: true })
    try {
      const proxyStat = await fs.stat(proxyPath)
      if (proxyStat.isFile() && proxyStat.mtimeMs >= stat.mtimeMs) {
        await appendVideoDebugLog(`using persistent mjpeg playback proxy "${proxyPath}"`)
        return {
          srcUrl: localPathToMediaUrl(proxyPath),
          sourceFilePath: normalizedPath,
          transcoded: true,
          proxyFilePath: proxyPath,
          proxyForSourcePath: normalizedPath,
        }
      }
    } catch {
      // proxy does not exist yet
    }

    await appendVideoDebugLog(`transcoding mjpeg playback proxy "${normalizedPath}" -> "${proxyPath}"`)
    try {
      await transcodeVideoProxy(normalizedPath, proxyPath)
      return {
        srcUrl: localPathToMediaUrl(proxyPath),
        sourceFilePath: normalizedPath,
        transcoded: true,
        proxyFilePath: proxyPath,
        proxyForSourcePath: normalizedPath,
      }
    } catch (error) {
      await appendVideoDebugLog(
        `mjpeg playback transcode failed for "${normalizedPath}": ${
          error instanceof Error ? error.message : String(error)
        }`,
      )
      return {
        srcUrl: localPathToMediaUrl(normalizedPath),
        sourceFilePath: normalizedPath,
        transcoded: false,
      }
    }
  }

  // An explicit Generate Proxy action should honor the user's request for any
  // supported video, including otherwise directly playable H.264 MOV/MP4 files.
  if (generateProxy) {
    const proxyDirs = preferredProjectPath
      ? [getProjectProresProxyDir(preferredProjectPath), getDesktopProresProxyDir()]
      : [getDesktopProresProxyDir()]
    const proxyFileName = persistentProxyFileNameForSource(normalizedPath)
    const proxyPath = join(proxyDirs[0], proxyFileName)
    const existingProxyPath = await findPersistentProxyInDirs(
      proxyDirs,
      normalizedPath,
      stat.mtimeMs,
      'mjpeg',
    )
    if (existingProxyPath) {
      await appendVideoDebugLog(`using explicit persistent proxy "${existingProxyPath}"`)
      return {
        srcUrl: localPathToMediaUrl(existingProxyPath),
        sourceFilePath: normalizedPath,
        transcoded: true,
        proxyFilePath: existingProxyPath,
        proxyForSourcePath: normalizedPath,
      }
    }

    await fs.mkdir(proxyDirs[0], { recursive: true })
    await appendVideoDebugLog(`transcoding explicit persistent proxy "${normalizedPath}" -> "${proxyPath}"`)
    try {
      await transcodeVideoProxy(normalizedPath, proxyPath)
      return {
        srcUrl: localPathToMediaUrl(proxyPath),
        sourceFilePath: normalizedPath,
        transcoded: true,
        proxyFilePath: proxyPath,
        proxyForSourcePath: normalizedPath,
      }
    } catch (error) {
      await appendVideoDebugLog(
        `explicit persistent transcode failed for "${normalizedPath}": ${
          error instanceof Error ? error.message : String(error)
        }`,
      )
      return {
        srcUrl: localPathToMediaUrl(normalizedPath),
        sourceFilePath: normalizedPath,
        transcoded: false,
      }
    }
  }

  const shouldUseRuntimeProxy = VIDEO_PROXY_EXT.has(ext)
  if (!shouldUseRuntimeProxy) {
    await appendVideoDebugLog(`using direct media url for "${normalizedPath}"`)
    return {
      srcUrl: localPathToMediaUrl(normalizedPath),
      sourceFilePath: normalizedPath,
      transcoded: false,
    }
  }

  const cacheKey = normalizePathKey(normalizedPath)
  const proxyPath = videoProxyCacheFilePath(normalizedPath)
  const cached = videoProxyCache.get(cacheKey)
  if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
    try {
      await fs.access(cached.proxyPath)
      await appendVideoDebugLog(`using runtime in-memory proxy "${cached.proxyPath}"`)
      return {
        srcUrl: localPathToMediaUrl(cached.proxyPath),
        sourceFilePath: normalizedPath,
        transcoded: true,
      }
    } catch {
      videoProxyCache.delete(cacheKey)
    }
  }

  await ensureVideoProxyCacheDir()
  try {
    const proxyStat = await fs.stat(proxyPath)
    if (proxyStat.isFile() && proxyStat.mtimeMs >= stat.mtimeMs) {
      videoProxyCache.set(cacheKey, {
        mtimeMs: stat.mtimeMs,
        size: stat.size,
        proxyPath,
      })
      await appendVideoDebugLog(`using runtime proxy "${proxyPath}"`)
      return {
        srcUrl: localPathToMediaUrl(proxyPath),
        sourceFilePath: normalizedPath,
        transcoded: true,
      }
    }
  } catch {
    // no runtime proxy yet
  }

  try {
    await appendVideoDebugLog(`transcoding runtime proxy "${normalizedPath}" -> "${proxyPath}"`)
    await transcodeVideoProxy(normalizedPath, proxyPath)
    videoProxyCache.set(cacheKey, {
      mtimeMs: stat.mtimeMs,
      size: stat.size,
      proxyPath,
    })
    return {
      srcUrl: localPathToMediaUrl(proxyPath),
      sourceFilePath: normalizedPath,
      transcoded: true,
    }
  } catch (error) {
    await appendVideoDebugLog(
      `runtime transcode failed for "${normalizedPath}": ${error instanceof Error ? error.message : String(error)}`,
    )
    await appendVideoDebugLog(`fallback to direct media url for "${normalizedPath}"`)
    return {
      srcUrl: localPathToMediaUrl(normalizedPath),
      sourceFilePath: normalizedPath,
      transcoded: false,
    }
  }
}

async function inspectVideoSourcePath(
  filePath: string,
  options?: { projectPath?: string | null },
): Promise<{ path: string; isProres: boolean; isMjpeg: boolean; hasProxy: boolean }> {
  const requestedPath = normalize(filePath)
  const normalizedPath = await resolveExistingVideoPath(requestedPath)
  const ext = extname(normalizedPath).toLowerCase()
  if (ext !== '.mov') {
    return { path: normalizedPath, isProres: false, isMjpeg: false, hasProxy: false }
  }

  const projectPath = options?.projectPath ?? null
  const proxyDirs = projectPath
    ? [getProjectProresProxyDir(projectPath), getDesktopProresProxyDir()]
    : [getDesktopProresProxyDir()]

  const codec = await detectPrimaryVideoCodec(normalizedPath)
  if (!codec) throw new Error(`Could not read video codec: ${basename(normalizedPath)}`)
  const isProres = codec === 'prores'
  const isMjpeg = codec === 'mjpeg'
  if (!isProres && !isMjpeg) {
    return { path: normalizedPath, isProres: false, isMjpeg: false, hasProxy: false }
  }

  let hasProxy = false
  try {
    const sourceStat = await fs.stat(normalizedPath)
    hasProxy = (await findPersistentProxyInDirs(proxyDirs, normalizedPath, sourceStat.mtimeMs, isProres ? 'prores' : 'mjpeg')) != null
  } catch {
    hasProxy = false
  }
  return { path: normalizedPath, isProres, isMjpeg, hasProxy }
}

async function ensureSpecialImagePreview(filePath: string): Promise<{
  previewPath: string
  width: number
  height: number
}> {
  const stat = await fs.stat(filePath)
  const cacheKey = normalizePathKey(filePath)
  const cached = rasterPreviewCache.get(cacheKey)
  if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
    try {
      await fs.access(cached.previewPath)
      return {
        previewPath: cached.previewPath,
        width: cached.width,
        height: cached.height,
      }
    } catch {
      rasterPreviewCache.delete(cacheKey)
    }
  }

  await ensurePreviewCacheDir()
  const previewPath = previewCacheFilePath(filePath)
  const ext = extname(filePath).toLowerCase()
  const rendered =
    ext === '.tif' || ext === '.tiff'
      ? await renderTiffPreview(filePath, previewPath)
      : await renderViaFfmpegPreview(filePath, previewPath)

  rasterPreviewCache.set(cacheKey, {
    mtimeMs: stat.mtimeMs,
    size: stat.size,
    previewPath,
    width: rendered.width,
    height: rendered.height,
  })

  return {
    previewPath,
    width: rendered.width,
    height: rendered.height,
  }
}

async function resolveImageSourceFromPath(filePath: string) {
  const normalizedPath = normalize(filePath)
  const st = await fs.stat(normalizedPath)
  if (!st.isFile()) {
    throw new Error('Not a file')
  }

  const ext = extname(normalizedPath).toLowerCase()
  if (DIRECT_IMAGE_EXT.has(ext)) {
    const natural = await loadNativeImageSize(normalizedPath)
    const view = imageTileViewSize(natural.width, natural.height)
    return {
      srcUrl: localPathToMediaUrl(normalizedPath),
      storage: 'linked' as const,
      naturalWidth: natural.width,
      naturalHeight: natural.height,
      width: view.width,
      height: view.height,
      sourceFilePath: normalizedPath,
    }
  }

  if (PREVIEW_IMAGE_EXT.has(ext)) {
    const preview = await ensureSpecialImagePreview(normalizedPath)
    const view = imageTileViewSize(preview.width, preview.height)
    return {
      srcUrl: localPathToMediaUrl(preview.previewPath),
      storage: 'linked' as const,
      naturalWidth: preview.width,
      naturalHeight: preview.height,
      width: view.width,
      height: view.height,
      sourceFilePath: normalizedPath,
      projectAssetPath: preview.previewPath,
    }
  }

  throw new Error(`Unsupported format: ${ext || 'unknown'}`)
}

async function walkDirCollectMediaFiles(dir: string): Promise<string[]> {
  const out: string[] = []
  let entries: import('fs').Dirent[]
  try {
    entries = await fs.readdir(dir, { withFileTypes: true })
  } catch {
    return out
  }
  for (const ent of entries) {
    const full = join(dir, ent.name)
    if (ent.isDirectory()) {
      out.push(...(await walkDirCollectMediaFiles(full)))
    } else if (ent.isFile()) {
      const x = extname(ent.name)
      if (isMediaFileExt(x)) out.push(full)
    }
  }
  return out
}

async function readRecentProjects(userDataDir: string): Promise<string[]> {
  const filePath = join(userDataDir, RECENTS_FILE)
  try {
    const raw = await fs.readFile(filePath, 'utf8')
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    const unique: string[] = []
    for (const p of parsed) {
      if (typeof p !== 'string') continue
      if (!unique.includes(p)) unique.push(p)
    }
    // Filter non-existing
    const existing: string[] = []
    for (const p of unique) {
      try {
        await fs.access(p)
        existing.push(p)
      } catch {
        // ignore
      }
    }
    return existing.slice(0, 10)
  } catch {
    return []
  }
}

async function writeRecentProjects(userDataDir: string, paths: string[]) {
  const filePath = join(userDataDir, RECENTS_FILE)
  await fs.writeFile(filePath, JSON.stringify(paths, null, 2), 'utf8')
}

async function touchRecentProject(userDataDir: string, projectPath: string) {
  await fs.access(projectPath)
  const existing = await readRecentProjects(userDataDir)
  const filtered = existing.filter((p) => p !== projectPath)
  return [projectPath, ...filtered].slice(0, 10)
}

function tokenizeVideoName(value: string): string[] {
  const base = basename(value, extname(value))
  return base
    .toLowerCase()
    .replace(/[\u0400-\u04ff]/g, ' ')
    .replace(/[^a-z0-9;]+/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
}

function extractTimecodes(value: string): string[] {
  const normalized = value.toLowerCase()
  const matches = normalized.match(/\d{2};\d{2};\d{2};\d{2}/g)
  if (!matches) return []
  return Array.from(new Set(matches))
}

function scoreCandidateName(targetName: string, candidateName: string): number {
  const targetTokens = tokenizeVideoName(targetName)
  const candidateTokens = tokenizeVideoName(candidateName)
  const targetSet = new Set(targetTokens)
  const candidateSet = new Set(candidateTokens)

  let score = 0
  for (const token of targetSet) {
    if (candidateSet.has(token)) score += 10
  }

  const targetTimecodes = extractTimecodes(targetName)
  const candidateTimecodes = new Set(extractTimecodes(candidateName))
  for (const tc of targetTimecodes) {
    if (candidateTimecodes.has(tc)) score += 120
  }

  const targetBase = basename(targetName, extname(targetName)).toLowerCase()
  const candidateBase = basename(candidateName, extname(candidateName)).toLowerCase()
  const commonPrefixLen = Math.min(
    targetBase.length,
    candidateBase.length,
    (() => {
      let i = 0
      while (i < targetBase.length && i < candidateBase.length && targetBase[i] === candidateBase[i]) i += 1
      return i
    })(),
  )
  score += Math.min(40, commonPrefixLen)
  score -= Math.abs(targetBase.length - candidateBase.length)

  return score
}

async function findBestVideoFilenameMatch(
  dirs: Set<string>,
  fileName: string,
): Promise<string | null> {
  const wantedExt = extname(fileName).toLowerCase()
  let best: { path: string; score: number; size: number } | null = null

  for (const dir of dirs) {
    let entries: Awaited<ReturnType<typeof fs.readdir>>
    try {
      entries = await fs.readdir(dir, { withFileTypes: true })
    } catch {
      continue
    }

    for (const entry of entries) {
      if (!entry.isFile()) continue
      if (wantedExt && extname(entry.name).toLowerCase() !== wantedExt) continue
      const fullPath = join(dir, entry.name)
      let st: Awaited<ReturnType<typeof fs.stat>>
      try {
        st = await fs.stat(fullPath)
      } catch {
        continue
      }
      if (!st.isFile()) continue
      const score = scoreCandidateName(fileName, entry.name)
      if (best === null || score > best.score || (score === best.score && st.size > best.size)) {
        best = { path: fullPath, score, size: st.size }
      }
    }
  }

  if (!best) return null
  // Guard against random mismatches: require at least some meaningful overlap.
  return best.score >= 30 ? best.path : null
}

async function readProjectFromDisk(
  projectPath: string,
  options?: { resolveVideoSources?: boolean },
): Promise<{ project: DeserializedProject; rawItemsCount: number | null }> {
  const raw = await fs.readFile(projectPath, 'utf8')
  const parsed: unknown = JSON.parse(raw)
  const rawItemsCount = isRecord(parsed) && Array.isArray((parsed as any).items) ? (parsed as any).items.length : null
  const project = deserializeProject(parsed, {
    resolveAssetPath: (relativePath) => resolveProjectAssetPath(projectPath, relativePath),
  })

  // Keep video src bound to source files; avoid proxy path stickiness from older builds.
  for (const item of project.items) {
    if (item.type !== 'video') continue
    const sourcePath = item.sourceFilePath ?? mediaUrlToLocalPath(item.srcUrl)
    if (!sourcePath) continue
    const proxyPath = item.proxyFilePath
    item.srcUrl = localPathToMediaUrl(proxyPath || sourcePath)
  }

  if (options?.resolveVideoSources !== false) {
    const knownVideoDirs = new Set<string>()
    for (const item of project.items) {
      if (item.type !== 'video') continue
      if (!item.sourceFilePath || isLegacyTempProxyPath(item.sourceFilePath)) continue
      knownVideoDirs.add(dirname(item.sourceFilePath))
    }

    const tryResolveByFilename = async (fileName: string): Promise<string | null> => {
      for (const dir of knownVideoDirs) {
        const candidate = join(dir, fileName)
        try {
          const st = await fs.stat(candidate)
          if (st.isFile()) return candidate
        } catch {
          // continue
        }
      }
      return null
    }

    for (const item of project.items) {
      if (item.type !== 'video') continue
      const primarySourcePath = item.sourceFilePath ?? mediaUrlToLocalPath(item.srcUrl)
      if (!primarySourcePath) continue
      try {
        const resolved = await resolveVideoSourceFromPath(primarySourcePath, {
          projectPath,
          existingProxyPath:
            item.proxyFilePath &&
            item.proxyForSourcePath &&
            normalizePathKey(item.proxyForSourcePath) === normalizePathKey(primarySourcePath)
              ? item.proxyFilePath
              : null,
        })
        item.srcUrl = resolved.srcUrl
        item.sourceFilePath = resolved.sourceFilePath
        item.proxyFilePath = resolved.proxyFilePath
        item.proxyForSourcePath = resolved.proxyForSourcePath
        if (!isLegacyTempProxyPath(resolved.sourceFilePath)) {
          knownVideoDirs.add(dirname(resolved.sourceFilePath))
        }
      } catch {
        await appendVideoDebugLog(`resolve-video-source failed for "${primarySourcePath}"`)
        if (item.fileName) {
          let repaired = await tryResolveByFilename(item.fileName)
          if (!repaired) {
            repaired = await findBestVideoFilenameMatch(knownVideoDirs, item.fileName)
          }
          if (repaired) {
            try {
              const resolved = await resolveVideoSourceFromPath(repaired, { projectPath })
              item.srcUrl = resolved.srcUrl
              item.sourceFilePath = resolved.sourceFilePath
              item.proxyFilePath = resolved.proxyFilePath
              item.proxyForSourcePath = resolved.proxyForSourcePath
              knownVideoDirs.add(dirname(resolved.sourceFilePath))
              await appendVideoDebugLog(
                `repaired missing video by fuzzy filename match "${item.fileName}" -> "${resolved.sourceFilePath}"`,
              )
              continue
            } catch {
              // keep fallback below
            }
          }
        }
        // Keep original source URL if proxy generation/repair failed.
      }
    }
  }
  return { project, rawItemsCount }
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null
}

async function writeProjectToDisk(projectPath: string, project: ProjectFile) {
  const pending = projectPath + '.' + randomUUID() + '.tmp'
  try {
    await fs.writeFile(pending, JSON.stringify(project, null, 2), {flag:'wx',encoding:'utf8'})
    await fs.rename(pending, projectPath)
  } finally { await fs.rm(pending,{force:true}).catch(()=>{}) }
}

async function persistProjectVideoSnapshot(projectPath: string, items: CanvasItem[]): Promise<void> {
  void projectPath
  void items
  // Video preview disk cache is intentionally disabled.
}

async function cloneProjectVideoSnapshotIfNeeded(
  sourceProjectPath: string | null | undefined,
  targetProjectPath: string,
): Promise<void> {
  void sourceProjectPath
  void targetProjectPath
  // Video preview disk cache is intentionally disabled.
}

let activeWindow: BrowserWindow | null = null

/** Mirrors BrowserWindow always-on-top; used for menu checkbox + IPC (avoids relying on platform-specific getters). */
let alwaysOnTopEnabled = false

/** Mirrors BrowserWindow fullscreen; used for F11 canvas-only mode + IPC. */
let canvasFullscreenEnabled = false

function revealWindow(win: BrowserWindow): void {
  if (win.isMinimized()) {
    win.restore()
  }
  if (!win.isVisible()) {
    win.show()
  } else {
    win.show()
  }
  win.focus()
}

function applyAlwaysOnTop(win: BrowserWindow, enabled: boolean): void {
  alwaysOnTopEnabled = enabled
  // 'floating' is a good default on Windows/Linux; macOS accepts the same level names in Electron.
  if (enabled) {
    win.setAlwaysOnTop(true, 'floating')
  } else {
    win.setAlwaysOnTop(false)
  }
  win.webContents.send('window:always-on-top-changed', { value: enabled })
  void refreshApplicationMenu()
}

function applyCanvasFullscreen(win: BrowserWindow, enabled: boolean): void {
  canvasFullscreenEnabled = enabled
  win.setFullScreen(enabled)
  win.webContents.send('window:fullscreen-changed', { value: enabled })
}

/** When true, skip unsaved prompt on BrowserWindow.close() */
const allowWindowClose = new WeakMap<BrowserWindow, boolean>()

function setupWindowCloseGuard(win: BrowserWindow): void {
  win.on('close', async (e) => {
    if (allowWindowClose.get(win)) return
    e.preventDefault()
    let state: { dirty?: boolean; path?: string | null } = {}
    try {
      state = await win.webContents.executeJavaScript(
        `window.__previewvProjectState ?? { dirty: false, path: null }`,
      )
    } catch {
      state = {}
    }
    const dirty = Boolean(state.dirty)
    if (!dirty) {
      allowWindowClose.set(win, true)
      win.close()
      return
    }
    const fileLabel = state.path ? basename(state.path) : 'Untitled'
    // Ask renderer to show themed close confirmation modal.
    win.webContents.send('app:request-unsaved-close', { fileLabel })
  })
}

function sendOpenProjectToRenderer(projectPath: string) {
  pendingOpenPath = null
  if (!activeWindow) {
    pendingOpenPath = projectPath
    return
  }
  // Preload will buffer the path, so it won't be lost even if renderer isn't ready yet.
  activeWindow.webContents.send(PROJECT_OPEN_CHANNEL, { path: projectPath })
}

async function refreshApplicationMenu() {
  if (!activeWindow) return
  const recentPaths = await readRecentProjects(app.getPath('userData'))

  const sendEdit = (command: string) => {
    activeWindow?.webContents.send('app:edit-command', { command })
  }

  const openRecentSubmenu =
    recentPaths.length === 0
      ? [
          {
            label: '(empty)',
            enabled: false,
          },
        ]
      : recentPaths.map((p) => ({
          label: basename(p),
          click: () => {
            activeWindow?.webContents.send('project:menu-action', {
              action: 'open-recent',
              path: p,
            })
          },
        }))

  const template: any[] = [
    {
      label: 'File',
      submenu: [
        {
          label: 'Open...',
          accelerator: 'CmdOrCtrl+O',
          click: () => activeWindow?.webContents.send('project:menu-action', { action: 'open' }),
        },
        {
          label: 'Add folder…',
          click: () =>
            activeWindow?.webContents.send('project:menu-action', { action: 'add-folder' }),
        },
        {
          label: 'Save',
          accelerator: 'CmdOrCtrl+S',
          click: () =>
            activeWindow?.webContents.send('project:menu-action', { action: 'save' }),
        },
        {
          label: 'Save As...',
          accelerator: 'CmdOrCtrl+Shift+S',
          click: () =>
            activeWindow?.webContents.send('project:menu-action', { action: 'save-as' }),
        },
        { type: 'separator' },
        {
          label: 'Close project',
          accelerator: 'CmdOrCtrl+W',
          click: () =>
            activeWindow?.webContents.send('project:menu-action', { action: 'close-project' }),
        },
        { type: 'separator' },
        {
          label: 'Open Recent',
          submenu: openRecentSubmenu,
        },
        { type: 'separator' },
        {
          label: 'Quit',
          accelerator: 'CmdOrCtrl+Q',
          click: () => app.quit(),
        },
      ],
    },
    {
      label: 'Edit',
      submenu: [
        {
          label: 'Undo',
          accelerator: 'CmdOrCtrl+Z',
          click: () => sendEdit('undo'),
        },
        {
          label: 'Redo',
          accelerator: 'CmdOrCtrl+Shift+Z',
          click: () => sendEdit('redo'),
        },
        { type: 'separator' },
        {
          label: 'Cut',
          accelerator: 'CmdOrCtrl+X',
          click: () => sendEdit('cut'),
        },
        {
          label: 'Copy',
          accelerator: 'CmdOrCtrl+C',
          click: () => sendEdit('copy'),
        },
        {
          label: 'Paste',
          accelerator: 'CmdOrCtrl+V',
          click: () => sendEdit('paste'),
        },
        { type: 'separator' },
        {
          label: 'Select All',
          accelerator: 'CmdOrCtrl+A',
          click: () => sendEdit('select-all'),
        },
        { type: 'separator' },
        {
          label: 'Delete',
          accelerator: 'Delete',
          click: () => sendEdit('delete'),
        },
        { type: 'separator' },
        {
          label: 'Settings',
          accelerator: 'CmdOrCtrl+,',
          click: () => activeWindow?.webContents.send('app:open-settings'),
        },
      ],
    },
    {
      label: 'View',
      submenu: [
        {
          label: 'Always on top',
          type: 'checkbox',
          checked: alwaysOnTopEnabled,
          click: (menuItem: any) => {
            if (!activeWindow) return
            applyAlwaysOnTop(activeWindow, menuItem.checked)
          },
        },
        { type: 'separator' },
        {
          label: 'Toggle always on top',
          accelerator: 'CmdOrCtrl+Shift+A',
          click: () => {
            if (!activeWindow) return
            applyAlwaysOnTop(activeWindow, !alwaysOnTopEnabled)
          },
        },
      ],
    },
    {
      label: 'Help',
      submenu: [
        {
          label: 'Инструкция',
          accelerator: 'F1',
          click: () => activeWindow?.webContents.send('app:show-help'),
        },
      ],
    },
  ]

  const menu = Menu.buildFromTemplate(template)
  Menu.setApplicationMenu(menu)
}

function createWindow(): void {
  alwaysOnTopEnabled = false
  canvasFullscreenEnabled = false
  const showImmediately = !app.isPackaged

  const mainWindow = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 800,
    minHeight: 600,
    frame: false,
    autoHideMenuBar: true,
    show: showImmediately,
    backgroundColor: '#09090b',
    webPreferences: {
      preload: join(__dirname, '../preload/index.mjs'),
      sandbox: false,
    },
  })

  if (!showImmediately) {
    mainWindow.on('ready-to-show', () => {
      revealWindow(mainWindow)
    })
  } else {
    const devShowFallback = setTimeout(() => {
      if (!mainWindow.isDestroyed()) {
        revealWindow(mainWindow)
      }
    }, 1200)
    mainWindow.once('ready-to-show', () => {
      clearTimeout(devShowFallback)
      revealWindow(mainWindow)
    })
  }

  activeWindow = mainWindow
  setupWindowCloseGuard(mainWindow)
  refreshApplicationMenu()
    .then(() => mainWindow.setMenuBarVisibility(false))
    .catch(() => {})

  // Global hotkeys handled in main so they work over canvas/video.
  // Ignores auto-repeat. Physical key codes for layout-stable bindings.
  mainWindow.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return
    if (input.isAutoRepeat) return

    if (input.code === 'F11') {
      event.preventDefault()
      applyCanvasFullscreen(mainWindow, !canvasFullscreenEnabled)
      return
    }

    if (!input.shift) return
    if (!(input.control || input.meta)) return
    if (input.alt) return
    if (input.code !== 'KeyA') return
    event.preventDefault()
    applyAlwaysOnTop(mainWindow, !alwaysOnTopEnabled)
  })

  mainWindow.on('enter-full-screen', () => {
    if (canvasFullscreenEnabled) return
    canvasFullscreenEnabled = true
    mainWindow.webContents.send('window:fullscreen-changed', { value: true })
  })

  mainWindow.on('leave-full-screen', () => {
    if (!canvasFullscreenEnabled) return
    canvasFullscreenEnabled = false
    mainWindow.webContents.send('window:fullscreen-changed', { value: false })
  })

  mainWindow.webContents.once('did-finish-load', () => {
    if (pendingOpenPath) {
      sendOpenProjectToRenderer(pendingOpenPath)
    }
  })

  mainWindow.webContents.setWindowOpenHandler((details) => {
    shell.openExternal(details.url)
    return { action: 'deny' }
  })

  const rendererDevUrl = process.env['ELECTRON_RENDERER_URL']

  // Do NOT require NODE_ENV === 'development'. Under `electron-vite dev`, the main bundle
  // often runs with NODE_ENV=production, so the old check always fell through to
  // loadFile(out/renderer/...) — the user saw a stale build no matter what changed in src/.
  if (!app.isPackaged && rendererDevUrl) {
    // eslint-disable-next-line no-console
    console.log('[PreviewV] Loading renderer from Vite dev server:', rendererDevUrl)
    mainWindow.loadURL(rendererDevUrl)
  } else {
    mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

app.whenReady().then(() => {
  // Handle media:///<path> requests by forwarding them to the real file system.
  // URL example: media:///C:/Users/user/video.mp4
  protocol.handle('media', (request) => serveMediaProtocolRequest(request))

  void syncInstalledVersionMarker()

  ipcMain.handle('window:get-always-on-top', () => alwaysOnTopEnabled)

  ipcMain.handle('note:open-external-link', async (_event, url: unknown) => {
    if (!isSupportedNoteUrl(url)) return false
    try {
      await shell.openExternal(url)
      return true
    } catch (error) {
      console.warn('[PreviewV] Failed to open note link:', error)
      return false
    }
  })

  ipcMain.handle('window:get-fullscreen', () => canvasFullscreenEnabled)

  ipcMain.handle('window:set-fullscreen', (_e, enabled: unknown) => {
    if (!activeWindow) return
    applyCanvasFullscreen(activeWindow, Boolean(enabled))
  })

  ipcMain.handle('window:minimize', (event) => {
    BrowserWindow.fromWebContents(event.sender)?.minimize()
  })

  ipcMain.handle('window:toggle-maximize', (event) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    if (!win || win.isDestroyed()) return
    if (win.isFullScreen()) applyCanvasFullscreen(win,false)
    else if (win.isMaximized()) win.unmaximize()
    else win.maximize()
  })

  ipcMain.handle('window:close', (event) => {
    BrowserWindow.fromWebContents(event.sender)?.close()
  })

  ipcMain.on(
    'window:move-by',
    (event, payload: { deltaX?: unknown; deltaY?: unknown }) => {
      const win = BrowserWindow.fromWebContents(event.sender)
      if (!win || win.isDestroyed() || win.isFullScreen() || win.isMaximized()) return
      const rawDeltaX = typeof payload?.deltaX === 'number' ? payload.deltaX : 0
      const rawDeltaY = typeof payload?.deltaY === 'number' ? payload.deltaY : 0
      if (!Number.isFinite(rawDeltaX) || !Number.isFinite(rawDeltaY)) return
      const deltaX = Math.max(-240, Math.min(240, Math.round(rawDeltaX)))
      const deltaY = Math.max(-240, Math.min(240, Math.round(rawDeltaY)))
      if (deltaX === 0 && deltaY === 0) return
      const [x, y] = win.getPosition()
      win.setPosition(x + deltaX, y + deltaY, false)
    },
  )

  ipcMain.handle('app:get-release-notice', async () => ({
    version: app.getVersion(),
    lastSeenVersion: await readLastSeenVersion(app.getPath('userData')),
  }))
  ipcMain.handle('app:acknowledge-release-notice', () =>
    acknowledgeReleaseVersion(app.getPath('userData'), app.getVersion()))

  ipcMain.handle('app:get-runtime-info', async () => {
    const versionMarkerPath = await syncInstalledVersionMarker()
    return {
      version: app.getVersion(),
      isPackaged: app.isPackaged,
      installDirectory: app.isPackaged ? dirname(process.execPath) : null,
      versionMarkerPath,
    }
  })

  ipcMain.handle('window:set-always-on-top', (_e, enabled: unknown) => {
    if (!activeWindow) return
    applyAlwaysOnTop(activeWindow, Boolean(enabled))
  })

  ipcMain.handle('reveal-file-in-folder', async (_e, payload: { path?: unknown }) => {
    const rawPath = typeof payload?.path === 'string' ? payload.path.trim() : ''
    if (!rawPath) return false
    const normalizedPath = normalize(rawPath)
    try {
      const st = await fs.stat(normalizedPath)
      if (!st.isFile()) return false
      shell.showItemInFolder(normalizedPath)
      return true
    } catch {
      return false
    }
  })

  ipcMain.handle('open-proxies-folder', async (_e, payload: { projectPath?: unknown }) => {
    const projectPath =
      typeof payload?.projectPath === 'string' && payload.projectPath.trim().length > 0
        ? normalize(payload.projectPath.trim())
        : null
    const dir = projectPath ? getProjectProresProxyDir(projectPath) : getDesktopProresProxyDir()
    try {
      await fs.mkdir(dir, { recursive: true })
      const err = await shell.openPath(dir)
      return !err
    } catch {
      return false
    }
  })

  ipcMain.handle('pick-folder-dialog', async () => {
    if (!activeWindow) return null
    const result = await dialog.showOpenDialog(activeWindow, {
      title: 'Select folder with media',
      properties: ['openDirectory'],
    })
    if (result.canceled || result.filePaths.length === 0) return null
    return result.filePaths[0]!
  })

  ipcMain.handle('enumerate-folder-media', async (_e, folderPath: unknown) => {
    if (typeof folderPath !== 'string' || !folderPath.trim()) return []
    const dir = normalize(folderPath.trim())
    try {
      const st = await fs.stat(dir)
      if (!st.isDirectory()) return []
    } catch {
      return []
    }
    const files = await walkDirCollectMediaFiles(dir)
    files.sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }))
    return files
  })

  ipcMain.handle('resolve-image-source', async (_e, filePath: unknown) => {
    if (typeof filePath !== 'string' || !filePath.trim()) {
      throw new Error('Invalid path')
    }
    return resolveImageSourceFromPath(filePath)
  })

  ipcMain.handle('resolve-video-source', async (_e, payload: unknown) => {
    const filePath =
      typeof payload === 'string'
        ? payload
        : isRecord(payload) && typeof payload.path === 'string'
          ? payload.path
          : ''
    const projectPath =
      isRecord(payload) && typeof payload.projectPath === 'string' ? payload.projectPath : null
    const existingProxyPath =
      isRecord(payload) && typeof payload.existingProxyPath === 'string'
        ? payload.existingProxyPath
        : null
    const generateProxy = isRecord(payload) && payload.generateProxy === 'if-needed' ? 'if-needed' : isRecord(payload) && payload.generateProxy === true
    if (!filePath.trim()) {
      throw new Error('Invalid path')
    }
    try {
      return await resolveVideoSourceFromPath(filePath, { projectPath, existingProxyPath, generateProxy })
    } catch (error) {
      await appendVideoDebugLog(
        `resolve-video-source failed for "${String(filePath)}": ${error instanceof Error ? error.message : String(error)}`,
      )
      throw error
    }
  })

  ipcMain.handle('inspect-video-sources', async (event, payload: { paths?: unknown; projectPath?: unknown; parallel?: unknown; requestId?: unknown }) => {
    const incoming =
      Array.isArray(payload?.paths)
        ? payload.paths.filter((p): p is string => typeof p === 'string' && p.trim().length > 0)
        : []
    const uniquePaths = Array.from(new Set(incoming.map((p) => normalize(p.trim()))))
    const projectPath =
      typeof payload?.projectPath === 'string' && payload.projectPath.trim().length > 0
        ? normalize(payload.projectPath.trim())
        : null
    let completed = 0
    const requestId = typeof payload?.requestId === 'string' ? payload.requestId : ''
    const progress = (path = '', failed = false) => {
      if (!requestId || event.sender.isDestroyed()) return
      const data: VideoInspectionProgress = { requestId, completed, total: uniquePaths.length, path, failed }
      event.sender.send('video-inspection-progress', data)
    }
    progress()
    const results = await mapConcurrent(uniquePaths, payload?.parallel === false ? 1 : 4, async path => {
      let failed = false
      try {
        return await inspectVideoSourcePath(path, { projectPath })
      } catch (error) {
        failed = true
        void appendVideoDebugLog(`video inspection failed "${path}": ${String(error)}`)
        return null
      } finally {
        completed++
        progress(path, failed)
      }
    })
    return results.filter(result => result !== null)
  })

  ipcMain.handle(
    'confirm-generate-proxies',
    async (event, payload: { count?: unknown; unsavedProject?: unknown }) => {
      const win = BrowserWindow.fromWebContents(event.sender)
      if (!win) return false
      const count = typeof payload?.count === 'number' ? payload.count : 0
      const unsavedProject = payload?.unsavedProject === true
      const { response } = await dialog.showMessageBox(win, {
        type: 'question',
        buttons: ['Generate proxies', 'Import without proxies'],
        defaultId: 0,
        cancelId: 1,
        title: 'PreviewV',
        message:
          count > 1
            ? `${count} imported videos need lightweight proxies (ProRes or MJPEG in MOV) or they may play as black frames.`
            : 'This video needs a lightweight proxy (ProRes or MJPEG in MOV) or it may play as a black frame.',
        detail: unsavedProject
          ? 'Generate lightweight proxies now? The project is not saved yet, so proxies will be stored on the Desktop in Prores_proxy_temp.'
          : 'Generate lightweight proxies now? They are saved next to the project in Prores_proxy_temp.',
      })
      return response === 0
    },
  )

  ipcMain.handle(
    'generate-video-proxies',
    async (
      event,
      payload: { paths?: unknown; projectPath?: unknown },
    ): Promise<Array<{ path: string; resolved: Awaited<ReturnType<typeof resolveVideoSourceFromPath>> }>> => {
      const incoming =
        Array.isArray(payload?.paths)
          ? payload.paths.filter((p): p is string => typeof p === 'string' && p.trim().length > 0)
          : []
      const uniquePaths = Array.from(new Set(incoming.map((p) => normalize(p.trim()))))
      const total = uniquePaths.length
      const projectPath =
        typeof payload?.projectPath === 'string' && payload.projectPath.trim().length > 0
          ? normalize(payload.projectPath.trim())
          : null
      const sendProgress = (stage: 'start' | 'progress' | 'done', completed: number, line: string) => {
        event.sender.send('video-proxy-progress', { stage, completed, total, line })
      }

      sendProgress('start', 0, total > 0 ? 'Preparing proxy generation...' : 'No video paths provided.')
      const out: Array<{ path: string; resolved: Awaited<ReturnType<typeof resolveVideoSourceFromPath>> }> = []
      let completed = 0
      for (const path of uniquePaths) {
        const file = basename(path)
        sendProgress('progress', completed, `Processing ${file}...`)
        const resolved = await resolveVideoSourceFromPath(path, {
          projectPath,
          generateProxy: true,
        })
        out.push({ path, resolved })
        completed += 1
        sendProgress('progress', completed, `Processed ${file}`)
      }
      sendProgress('done', completed, total > 0 ? 'Proxy generation finished.' : 'Nothing to process.')
      return out
    },
  )

  ipcMain.handle('scan-dailies', async (_e, payload: any) => {
    return await scanDailiesFolder(payload)
  })

  ipcMain.handle('studio:get-import-layout', async (_e, { year, project, kind }) => getStudioImportLayout(year, project, undefined, kind === 'prm' || kind === 'dailies' ? kind : undefined))

  ipcMain.handle('dailies:get-years', async () => getDailiesYears())
  ipcMain.handle('dailies:get-projects', async (_e, { year }) => getDailiesProjects(year))
  ipcMain.handle('dailies:get-scenes', async (_e, { year, project, episode }) => getDailiesScenes(year, project, episode))

  ipcMain.handle('video:prepare-audio', async (_event, payload) => {
    if (typeof payload?.sourcePath !== 'string' || typeof payload?.playbackPath !== 'string' ||
        !payload.sourcePath || !payload.playbackPath) return { status: 'error' }
    return prepareVideoAudio(payload.sourcePath, payload.playbackPath)
  })

  ipcMain.handle('video:get-frame-info', async (_event, filePath: unknown) => {
    return typeof filePath === 'string' ? getVideoFrameInfo(filePath) : null
  })

  ipcMain.handle('scan-prm', async (_e, payload: any) => {
    return await scanPrmFolder(payload)
  })

  installSceneExport({ getFfmpegPath, getFfprobePath, getVideoFrameInfo, resolveImageSourceFromPath })
  ipcMain.handle('review:pick-files', async event => {
    const owner = BrowserWindow.fromWebContents(event.sender)
    if (!owner) return []
    const result = await dialog.showOpenDialog(owner, { title: 'Добавить в монтаж', properties: ['openFile', 'multiSelections'],
      filters: [{ name: 'Видео и изображения', extensions: ['mp4','mov','m4v','webm','mkv','avi','ogv','png','jpg','jpeg','webp','gif','bmp','tif','tiff','exr','dpx'] }] })
    return result.canceled ? [] : result.filePaths
  })
  ipcMain.handle('review:image-path', async (_event, data: string) => {
    if (typeof data !== 'string' || !data.startsWith('data:image/')) throw Error('Некорректное изображение монтажа.')
    const folder = join(app.getPath('userData'), 'montage-images')
    const file = join(folder, createHash('sha256').update(data).digest('hex') + '.png')
    try { await fs.access(file); return file } catch { /* Materialize embedded image for external tools. */ }
    const image = nativeImage.createFromDataURL(data)
    if (image.isEmpty()) throw Error('Не удалось прочитать изображение монтажа.')
    await fs.mkdir(folder, { recursive: true })
    const temp = file + '.' + randomUUID() + '.tmp'
    try {
      await fs.writeFile(temp, image.toPNG())
      await fs.rename(temp, file)
    } finally { await fs.rm(temp, {force:true}) }
    return file
  })
  ipcMain.handle('review:assemble-scene', (_event, source: string, priorities: string[]) => assembleScene(source, priorities, async file => hasAudioStream(file, await getFfprobePath())))
  ipcMain.handle('review:prm-audio', async (_event, source: string) => {
    const file = await preparePrmAudio(source)
    return file ? localPathToMediaUrl(file) : null
  })
  ipcMain.handle('review:comparison-sources', (_event, source: string) => comparisonSources(source))
  ipcMain.handle('media:step-version', async (_event, path: string, direction: string) => {
    if (typeof path !== 'string' || !['up','down'].includes(direction)) return null
    const versions = await listComparisonVersions(path)
    return direction === 'up' ? versions.next : versions.previous
  })
  ipcMain.handle('media:scan-versions', (_event, paths: unknown) => {
    if (!Array.isArray(paths)) throw new Error('Expected source paths')
    return scanMediaVersions(paths)
  })

  ipcMain.handle('scan-prm-project', async (_event, payload) => scanPrmProject(payload))
  ipcMain.handle('prm:import-briefs', async (_event, payload) => importPrmBriefs(payload))
  ipcMain.handle('prm:import-project-briefs', async (_event, payload) => importPrmProjectBriefs(payload))

  ipcMain.handle('prm:get-years', async () => getPrmYears())
  ipcMain.handle('prm:get-projects', async (_e, { year }) => getPrmProjects(year))
  ipcMain.handle('prm:get-scenes', async (_e, { year, project, episode }) => getPrmScenes(year, project, episode))

  ipcMain.handle(
    'duplicate-media-import-dialog',
    async (event, payload: { count?: number }) => {
      const win = BrowserWindow.fromWebContents(event.sender)
      if (!win) return 'cancel'
      const n = typeof payload?.count === 'number' ? payload.count : 0
      const { response } = await dialog.showMessageBox(win, {
        type: 'question',
        buttons: ['Добавить ещё раз', 'Пропустить дубликаты', 'Отмена'],
        defaultId: 1,
        cancelId: 2,
        title: 'PreviewV',
        message:
          n > 0
            ? `Часть файлов из папки (${n}) уже есть на холсте.`
            : 'Часть файлов из папки уже есть на холсте.',
        detail:
          'Добавить копии ещё раз, не добавлять уже существующие файлы или отменить импорт?',
      })
      return (['add', 'skip', 'cancel'] as const)[response] ?? 'cancel'
    },
  )

  // ── Project IPC ──────────────────────────────────────────────────────────
  ipcMain.handle('get-recent-projects', async () => {
    return readRecentProjects(app.getPath('userData'))
  })

  ipcMain.handle('show-unsaved-dialog', async (event, payload: { fileLabel?: string }) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    if (!win) return 'cancel'
    const label = typeof payload?.fileLabel === 'string' ? payload.fileLabel : 'Untitled'
    const { response } = await dialog.showMessageBox(win, {
      type: 'warning',
      buttons: ['Save', 'Don’t save', 'Cancel'],
      defaultId: 0,
      cancelId: 2,
      title: 'PreviewV',
      message: 'Save changes to the project?',
      detail: label,
    })
    return (['save', 'discard', 'cancel'] as const)[response]
  })

  ipcMain.handle('window:confirm-close', (event) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    if (win) {
      allowWindowClose.set(win, true)
      win.close()
    }
  })

  ipcMain.handle('open-project-dialog', async () => {
    if (!activeWindow) return null
    const result = await dialog.showOpenDialog(activeWindow, {
      title: 'Open project',
      properties: ['openFile'],
      filters: [{ name: 'PreviewV project', extensions: ['previewv'] }],
    })
    if (result.canceled || result.filePaths.length === 0) return null
    const projectPath = result.filePaths[0]
    const { project, rawItemsCount } = await readProjectFromDisk(projectPath, {
      resolveVideoSources: false,
    })
    if (rawItemsCount !== null && rawItemsCount > 0 && project.items.length === 0) {
      throw new Error('Project file is valid JSON but contains no items after validation')
    }
    const nextRecents = await touchRecentProject(app.getPath('userData'), projectPath)
    await writeRecentProjects(app.getPath('userData'), nextRecents)
    refreshApplicationMenu().catch(() => {})
    return { path: projectPath, project }
  })

  ipcMain.handle('open-project-by-path', async (_e, payload: { path: string }) => {
    const projectPath = payload.path
    await fs.access(projectPath)
    const { project, rawItemsCount } = await readProjectFromDisk(projectPath, {
      resolveVideoSources: false,
    })
    if (rawItemsCount !== null && rawItemsCount > 0 && project.items.length === 0) {
      throw new Error('Project file is valid JSON but contains no items after validation')
    }
    const nextRecents = await touchRecentProject(app.getPath('userData'), projectPath)
    await writeRecentProjects(app.getPath('userData'), nextRecents)
    refreshApplicationMenu().catch(() => {})
    return { path: projectPath, project }
  })

  function linkedImageNeedsPreviewAsset(item: ImageItem): boolean {
    if (!item.sourceFilePath) return false
    if (item.projectAssetPath) return true
    if (isDataUrl(item.srcUrl)) return true
    const srcPath = mediaUrlToLocalPath(item.srcUrl)
    if (!srcPath) return false
    return normalizePathKey(srcPath) !== normalizePathKey(item.sourceFilePath)
  }

  async function materializeImageBuffer(item: ImageItem): Promise<Buffer> {
    if (isDataUrl(item.srcUrl)) {
      return dataUrlToBuffer(item.srcUrl)
    }

    const localSrcPath = mediaUrlToLocalPath(item.srcUrl)
    const filePath = item.projectAssetPath ?? localSrcPath
    if (!filePath) {
      throw new Error(`Can't persist image "${item.fileName ?? item.id}": unsupported source URL`)
    }
    return fs.readFile(filePath)
  }

  async function writeProjectAssets(
    finalProjectPath: string,
    items: CanvasItem[],
  ): Promise<{
    assetPathByImageId: Map<string, string>
    previewAssetPathByImageId: Map<string, string>
  }> {
    const assetPathByImageId = new Map<string, string>()
    const previewAssetPathByImageId = new Map<string, string>()
    const imagesDir = join(projectAssetDir(finalProjectPath),'images')
    async function saveAsset(item: ImageItem, kind: 'asset'|'preview') {
      const name = buildProjectAssetRelativePath({...item,id:sanitizeAssetSegment(item.id)},kind)
      const disk = mediaUrlToLocalPath(item.srcUrl)
      if (disk && normalizePathKey(dirname(disk)) === normalizePathKey(imagesDir)) {
        await fs.access(disk)
        return 'images/'+basename(disk)
      }
      const buffer = await materializeImageBuffer(item)
      const hash = createHash('sha256').update(buffer).digest('hex')
      const relative = name.replace(/\.png$/, '-'+hash+'.png')
      const path = resolveProjectAssetPath(finalProjectPath,relative)
      try { await fs.access(path); return relative } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
      }
      await fs.mkdir(imagesDir,{recursive:true})
      const temp = path+'.'+randomUUID()+'.tmp'
      try { await fs.writeFile(temp,buffer); await fs.rename(temp,path) }
      finally { await fs.rm(temp,{force:true}).catch(()=>{}) }
      return relative
    }

    for (const item of items) {
      if (item.type !== 'image') continue

      if (item.storage === 'linked' && item.sourceFilePath) {
        if (!linkedImageNeedsPreviewAsset(item)) continue
        previewAssetPathByImageId.set(item.id, await saveAsset(item,'preview'))
        continue
      }

      assetPathByImageId.set(item.id, await saveAsset(item,'asset'))
    }

    return { assetPathByImageId, previewAssetPathByImageId }
  }

  const projectWrites = new Map<string,Promise<unknown>>()
  function saveToPath(projectPath:string, projectData:unknown, sourceProjectPath?:string|null) {
    const key = normalizePathKey(extname(projectPath).toLowerCase()===PROJECT_EXT ? projectPath : projectPath+PROJECT_EXT)
    const previous = projectWrites.get(key) ?? Promise.resolve()
    const write = previous.catch(()=>{}).then(()=>writeProject(projectPath,projectData,sourceProjectPath))
    projectWrites.set(key,write)
    return write.finally(()=>{if(projectWrites.get(key)===write)projectWrites.delete(key)})
  }

  async function writeProject(
    projectPath: string,
    projectData: any,
    sourceProjectPath?: string | null,
  ): Promise<{ path: string; project: DeserializedProject }> {
    const now = new Date().toISOString()
    if (!projectData || !Array.isArray(projectData.items)) {
      throw new Error('Cannot save: projectData.items is not an array')
    }

    const items = projectData.items as CanvasItem[]

    const finalPath =
      extname(projectPath).toLowerCase() === PROJECT_EXT
        ? projectPath
        : `${projectPath}${PROJECT_EXT}`

    const imagesDir = join(projectAssetDir(finalPath),'images')
    const oldImages = await fs.readdir(imagesDir).catch(():string[]=>[])
    const { assetPathByImageId, previewAssetPathByImageId } = await writeProjectAssets(
      finalPath,
      items,
    )

    const project = serializeProject({
      items,
      viewport: projectData.viewport,
      canvasLocked: projectData.canvasLocked === true,
      sceneEdits: projectData.sceneEdits,
      meta: {
        createdAt: projectData.meta.createdAt,
        updatedAt: projectData.meta.updatedAt ?? now,
      },
      assetPathForImage: (item) => {
        const relativePath = assetPathByImageId.get(item.id)
        if (!relativePath) {
          throw new Error(`Missing project asset path for image "${item.fileName ?? item.id}"`)
        }
        return relativePath
      },
      previewAssetPathForImage: (item) => previewAssetPathByImageId.get(item.id),
    })
    if (project.items.length !== items.length) {
      throw new Error('Cannot save: serialized items count mismatch')
    }

    await cloneProjectVideoSnapshotIfNeeded(sourceProjectPath, finalPath)
    await writeProjectToDisk(finalPath, project)
    // Reclaim obsolete generated images only after committing the new document.
    const used = new Set([...assetPathByImageId.values(),...previewAssetPathByImageId.values()].map(p=>normalizePathKey(resolveProjectAssetPath(finalPath,p))))
    for (const item of items) if ((item.type==='video' || item.type==='image') && item.sourceFilePath) used.add(normalizePathKey(item.sourceFilePath))
    for (const edit of project.sceneEdits ?? []) for (const shot of edit.assembly?.shots ?? []) used.add(normalizePathKey(shot.path))
    for (const file of oldImages) {
      const path = join(imagesDir,file)
      if (/(?:-image|-preview)(?:-[a-f0-9]{64})?\.png$/i.test(file) && !used.has(normalizePathKey(path))) await fs.unlink(path).catch(()=>{})
    }
    // Snapshot generation is an optimization only; do not block Save/Exit UX.
    void persistProjectVideoSnapshot(finalPath, items).catch(async (error) => {
      await appendVideoDebugLog(
        `persist project snapshot failed for "${finalPath}": ${
          error instanceof Error ? error.message : String(error)
        }`,
      )
    })
    const { project: reopened } = await readProjectFromDisk(finalPath, {
      resolveVideoSources: false,
    })
    if (reopened.items.length !== project.items.length) {
      throw new Error('Project save verification failed (items mismatch after reload)')
    }
    const nextRecents = await touchRecentProject(app.getPath('userData'), finalPath)
    await writeRecentProjects(app.getPath('userData'), nextRecents)
    await refreshApplicationMenu()
    return { path: finalPath, project: reopened }
  }

  ipcMain.handle('save-project', async (_e, payload: { projectData: any; path: string | null }) => {
    const projectPath = payload.path
    if (!activeWindow) return null
    if (projectPath) {
      return saveToPath(projectPath, payload.projectData)
    }
    const result = await dialog.showSaveDialog(activeWindow, {
      title: 'Save project as',
      // Папка по умолчанию без имени файла (иначе Windows мог показывать «PreviewV.previewv»).
      defaultPath: app.getPath('documents'),
      filters: [{ name: 'PreviewV project', extensions: ['previewv'] }],
    })
    if (result.canceled || !result.filePath) return null
    return saveToPath(result.filePath, payload.projectData)
  })

  ipcMain.handle('save-project-as', async (_e, payload: { projectData: any; currentPath?: string | null }) => {
    if (!activeWindow) return null
    const fallbackDir = app.getPath('documents')
    const startDir = payload.currentPath ? dirname(normalize(payload.currentPath)) : fallbackDir
    const result = await dialog.showSaveDialog(activeWindow, {
      title: 'Save project as',
      // Open directly in current project's folder when available.
      defaultPath: startDir,
      filters: [{ name: 'PreviewV project', extensions: ['previewv'] }],
    })
    if (result.canceled || !result.filePath) return null
    return saveToPath(result.filePath, payload.projectData, payload.currentPath)
  })

  createWindow()

  // second-instance open flow
  app.on('second-instance', (_event, commandLine) => {
    const args = commandLine.map((a) => String(a))
    const projectPath = findPreviewVPathFromArgv(args)
    if (projectPath) {
      sendOpenProjectToRenderer(projectPath)
    }
    if (activeWindow) revealWindow(activeWindow)
  })

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
