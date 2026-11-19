import { execFile } from 'child_process'
import { promises as fs } from 'fs'
import path from 'path'

/** Inspect only the primary video codec; share both pending and completed probes. */
export function createVideoCodecProbe(getBinary: () => Promise<string>) {
  const cache = new Map<string, { stamp: string; job: Promise<string | null> }>()
  return async (filePath: string): Promise<string | null> => {
    if (!path.isAbsolute(filePath)) return null
    try {
      const stat = await fs.stat(filePath)
      if (!stat.isFile()) return null
      const normalized = path.normalize(filePath)
      const key = process.platform === 'win32' ? normalized.toLowerCase() : normalized
      const stamp = `${stat.mtimeMs}|${stat.size}`
      const cached = cache.get(key)
      if (cached?.stamp === stamp) return cached.job
      const job = getBinary().then(binary => new Promise<string | null>(resolve => {
        execFile(binary, [
          '-v', 'error', '-select_streams', 'V:0',
          '-show_entries', 'stream=codec_name', '-of', 'csv=p=0', '-i', normalized,
        ], { windowsHide: true, timeout: 15000, maxBuffer: 1024 * 1024 }, (error, stdout) => {
          const codec = stdout.trim().toLowerCase()
          resolve(!error && /^[a-z0-9_]+$/.test(codec) ? codec : null)
        })
      })).catch(() => null)
      cache.set(key, { stamp, job })
      if (cache.size > 1024) cache.delete(cache.keys().next().value!)
      void job.then(codec => { if (!codec && cache.get(key)?.job === job) cache.delete(key) })
      return job
    } catch { return null }
  }
}
