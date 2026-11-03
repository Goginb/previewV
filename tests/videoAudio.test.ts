import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import ffmpeg from 'ffmpeg-static'
import { createVideoAudioRepair, hasAudioStream } from '../electron/main/videoAudio'

const probe = path.resolve('node_modules/ffprobe-static/bin', process.platform, process.arch, process.platform === 'win32' ? 'ffprobe.exe' : 'ffprobe')
test('old silent proxy gets cached AAC audio while original and proxy stay byte-identical; silent sources and failures are reported', async () => {
  assert.ok(ffmpeg)
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'previewv-audio-'))
  const source = path.join(root, 'source.mov'), proxy = path.join(root, 'silent.mp4')
  const run = (args: string[]) => execFileSync(ffmpeg!, ['-hide_banner', '-loglevel', 'error', '-y', ...args], { windowsHide: true, timeout: 20000 }).toString()
  try {
    run(['-f', 'lavfi', '-i', 'testsrc2=size=160x90:rate=24', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000', '-t', '2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'pcm_s16le', source])
    run(['-i', source, '-map', '0:v:0', '-c:v', 'copy', '-an', proxy])
    const hash = async (file: string) => createHash('sha256').update(await fs.readFile(file)).digest('hex')
    const sourceHash = await hash(source), proxyHash = await hash(proxy)
    const repair = createVideoAudioRepair(async () => ffmpeg!, async () => probe, () => path.join(root, 'cache'))
    assert.equal(await hasAudioStream(source, probe), true); assert.equal(await hasAudioStream(proxy, probe), false)
    const [a, b] = await Promise.all([repair(source, proxy), repair(source, proxy)])
    assert.equal(a.status, 'ready'); assert.deepEqual(a, b); assert.notEqual(a.path, proxy); assert.ok(a.path)
    assert.equal(await hasAudioStream(a.path, probe), true)
    assert.equal(await hash(source), sourceHash); assert.equal(await hash(proxy), proxyHash)
    const videoHash = (file: string) => run(['-i', file, '-map', '0:v:0', '-c:v', 'copy', '-f', 'hash', '-hash', 'sha256', '-']).trim()
    assert.equal(videoHash(a.path), videoHash(proxy))
    const stat = await fs.stat(a.path)
    assert.deepEqual(await repair(source, proxy), a); assert.equal((await fs.stat(a.path)).mtimeMs, stat.mtimeMs)
    assert.deepEqual(await repair(proxy, proxy), { status: 'no-audio' })
    assert.deepEqual(await repair('https://example.test/source.mov', proxy), { status: 'error' })
    assert.deepEqual(await repair(path.join(root, 'missing.mov'), proxy), { status: 'error' })
  } finally {
    assert.equal(path.dirname(path.resolve(root)), path.resolve(os.tmpdir())); assert.ok(path.basename(root).startsWith('previewv-audio-'))
    await fs.rm(root, { recursive: true, force: true })
  }
})
