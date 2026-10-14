import { promises as fs } from 'fs'
import { spawn } from 'child_process'
import path from 'path'
import { parseFrameRate, type VideoFrameInfo } from '../../src/utils/videoFrames'

interface ProbeResult {
  streams?: Array<{ avg_frame_rate?: string; r_frame_rate?: string; nb_frames?: string; duration?: string }>
  format?: { duration?: string }
  packets?: Array<{ pts_time?: string }>
}

function runProbe(binary: string, args: string[]): Promise<ProbeResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(binary, ['-v', 'error', '-threads', '1', '-select_streams', 'V:0', ...args], { windowsHide: true })
    let stdout = ''
    let stderr = ''
    let settled = false
    const finish = (error?: Error) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (error) reject(error)
      else { try { resolve(JSON.parse(stdout)) } catch { reject(new Error('Invalid video frame metadata')) } }
    }
    const timer = setTimeout(() => { child.kill(); finish(new Error('Video frame metadata timeout')) }, 30000)
    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString()
      if (stdout.length > 32 * 1024 * 1024) { child.kill(); finish(new Error('Video frame metadata is too large')) }
    })
    child.stderr.on('data', (chunk: Buffer) => { if (stderr.length < 4096) stderr += chunk.toString() })
    child.on('error', error => finish(error))
    child.on('close', code => finish(code === 0 ? undefined : new Error(stderr || 'Could not read video frame metadata')))
  })
}

export function createVideoFrameProbe(getBinary: () => Promise<string>) {
  const cache = new Map<string, Promise<VideoFrameInfo | null>>()
  let running = 0
  const waiting: Array<() => void> = []
  const acquire = async () => {
    if (running < 2) { running++; return }
    await new Promise<void>(resolve => waiting.push(resolve))
  }
  const release = () => { const next = waiting.shift(); if (next) next(); else running-- }

  return async (filePath: string): Promise<VideoFrameInfo | null> => {
    if (!path.isAbsolute(filePath)) return null
    try {
      const stat = await fs.stat(filePath)
      if (!stat.isFile()) return null
      const key = `${path.normalize(filePath)}|${stat.size}|${stat.mtimeMs}`
      const cached = cache.get(key)
      if (cached) return cached
      const job = (async () => {
        await acquire()
        try {
          const binary = await getBinary()
          const basic = await runProbe(binary, ['-show_entries', 'stream=avg_frame_rate,r_frame_rate,nb_frames,duration:format=duration', '-of', 'json', '-i', filePath])
          const stream = basic.streams?.[0]
          if (!stream) return null
          const fps = parseFrameRate(stream.avg_frame_rate) || parseFrameRate(stream.r_frame_rate)
          const nominalFps = parseFrameRate(stream.r_frame_rate)
          const duration = Number(stream.duration || basic.format?.duration)
          const frameCount = Number(stream.nb_frames)
          if (fps > 0 && Number.isSafeInteger(frameCount) && frameCount > 0 && nominalFps > 0 && Math.abs(fps - nominalFps) < 0.0001) {
            return { fps, frameCount, duration: Number.isFinite(duration) && duration > 0 ? duration : frameCount / fps }
          }
          // Containers without a count, and variable-rate clips: count presentation timestamps
          // by reading packets, without decoding frames or creating proxies.
          const packets = await runProbe(binary, ['-show_packets', '-show_entries', 'packet=pts_time', '-of', 'json', '-i', filePath])
          const times = (packets.packets ?? []).map(packet => Number(packet.pts_time)).filter(Number.isFinite).sort((a, b) => a - b)
          if (times.length === 0) return null
          const first = times[0]!
          const timestamps = times.map(time => time - first)
          const inferredFps = fps || (timestamps.length > 1 && timestamps[timestamps.length - 1]! > 0 ? (timestamps.length - 1) / timestamps[timestamps.length - 1]! : 1)
          return { fps: inferredFps, frameCount: timestamps.length, duration: Number.isFinite(duration) && duration > 0 ? duration : timestamps[timestamps.length - 1]! + 1 / inferredFps, timestamps }
        } catch {
          return null
        } finally { release() }
      })()
      cache.set(key, job)
      if (cache.size > 512) cache.delete(cache.keys().next().value!)
      void job.then(result => { if (!result && cache.get(key) === job) cache.delete(key) })
      return job
    } catch { return null }
  }
}