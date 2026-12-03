import { spawn } from 'node:child_process'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import type { VideoAudioResult } from '../../src/utils/videoAudio'

const spawnOptions = process.platform === 'win32' ? { windowsHide: true } : {}
async function run(binary: string, args: string[], timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(binary, args, spawnOptions)
    let stdout = '', stderr = '', finished = false
    const finish = (error?: Error) => {
      if (finished) return; finished = true; clearTimeout(timer)
      if (error) reject(error); else resolve(stdout)
    }
    const timer = setTimeout(() => { child.kill(); finish(new Error('Video audio operation timed out')) }, timeoutMs)
    child.stdout?.on('data', data => { stdout += data.toString(); if (stdout.length > 1048576) { child.kill(); finish(new Error('Unexpected probe output')) } })
    child.stderr?.on('data', data => { stderr = (stderr + data.toString()).slice(-4096) })
    child.once('error', error => finish(error))
    child.once('close', code => finish(code === 0 ? undefined : new Error(stderr || 'Video audio operation failed')))
  })
}
/** Audio-only probe: no frame decoding and no change to source media. */
export async function hasAudioStream(filePath: string, ffprobe: string): Promise<boolean> {
  const output = await run(ffprobe, ['-v', 'error', '-select_streams', 'a:0', '-show_entries', 'stream=index', '-of', 'json', filePath], 20000)
  const streams = JSON.parse(output).streams
  return Array.isArray(streams) && streams.length > 0
}
/** Decode only the sound from the PRM; the daily stays on its own video decoder. */
export function createPrmAudioCache(ffmpegPath: () => Promise<string>, directory: () => string) {
  const pending = new Map<string, Promise<string>>()
  return async (source: string) => {
    if (typeof source !== 'string' || !path.isAbsolute(source)) return null
    const stat = await fs.stat(source)
    const key = createHash('sha256').update(JSON.stringify([source,stat.size,stat.mtimeMs])).digest('hex')
    const output = path.join(directory(), key + '.mp4')
    if (await fs.stat(output).then(s => s.isFile() && s.size > 0, () => false)) return output
    const existing = pending.get(key)
    if (existing) return existing
    const prepare = async () => {
      await fs.mkdir(directory(), {recursive:true})
      const temporary = path.join(directory(), randomUUID() + '.mp4')
      try {
        await run(await ffmpegPath(), ['-nostdin','-v','error','-i',source,'-map','0:a:0','-vn',
          '-af','aresample=48000:async=1:first_pts=0','-c:a','aac','-ac','2','-b:a','192k','-movflags','+faststart',temporary], 300000)
        await fs.rename(temporary, output)
        return output
      } finally { await fs.rm(temporary, {force:true}).catch(() => {}) }
    }
    const job = prepare()
    pending.set(key,job)
    try { return await job } finally { pending.delete(key) }
  }
}

/** Repair old silent proxies into a local cached copy; original and shared proxy are read-only. */
export function createVideoAudioRepair(ffmpegPath: () => Promise<string>, ffprobePath: () => Promise<string>, cacheDirectory: () => string) {
  const pending = new Map<string, Promise<VideoAudioResult>>()
  let queue: Promise<unknown> = Promise.resolve()
  const prepare = async (source: string, proxy: string): Promise<VideoAudioResult> => {
    const probe = await ffprobePath()
    if (await hasAudioStream(proxy, probe)) return { status: 'ready', path: proxy }
    if (path.resolve(source).toLowerCase() === path.resolve(proxy).toLowerCase()) return { status: 'no-audio' }
    const [sourceStat, proxyStat] = await Promise.all([fs.stat(source), fs.stat(proxy)])
    const key = createHash('sha256').update(JSON.stringify([source, sourceStat.size, sourceStat.mtimeMs, proxy, proxyStat.size, proxyStat.mtimeMs])).digest('hex')
    const directory = cacheDirectory()
    const output = path.join(directory, key + '.mp4')
    try { if ((await fs.stat(output)).isFile() && await hasAudioStream(output, probe)) return { status: 'ready', path: output } } catch { /* Build a verified local copy. */ }
    if (!await hasAudioStream(source, probe)) return { status: 'no-audio' }
    await fs.mkdir(directory, { recursive: true })
    const temporary = path.join(directory, key + '.partial.mp4')
    try {
      await run(await ffmpegPath(), ['-y', '-v', 'error', '-i', proxy, '-i', source, '-map', '0:v:0', '-map', '1:a:0', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '160k', '-ac', '2', '-movflags', '+faststart', temporary], 300000)
      if (!await hasAudioStream(temporary, probe)) throw new Error('Audio is missing after repair')
      await fs.rm(output, { force: true })
      await fs.rename(temporary, output)
      return { status: 'ready', path: output }
    } finally { await fs.rm(temporary, { force: true }).catch(() => {}) }
  }
  return (source: string, proxy: string): Promise<VideoAudioResult> => {
    if (!path.isAbsolute(source) || !path.isAbsolute(proxy)) return Promise.resolve({ status: 'error' })
    const key = JSON.stringify([source, proxy])
    const existing = pending.get(key)
    if (existing) return existing
    // Avoid a burst of FFmpeg processes when the pointer crosses many tiles.
    const operation = queue.then(() => prepare(source, proxy)).catch((): VideoAudioResult => ({ status: 'error' }))
    queue = operation
    pending.set(key, operation)
    void operation.then(() => { if (pending.get(key) === operation) pending.delete(key) })
    return operation
  }
}
