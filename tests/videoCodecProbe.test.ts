import test from 'node:test'
import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { createVideoCodecProbe } from '../electron/main/videoCodecProbe'

const ffmpeg = require('ffmpeg-static') as string
const ffprobe = (require('ffprobe-static') as { path: string }).path

test('codec inspection distinguishes H264, ProRes and MJPEG and reuses concurrent probes', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'previewv-codec-'))
  try {
    for (const [codec, encoder] of [['h264', 'libx264'], ['prores', 'prores_ks'], ['mjpeg', 'mjpeg']]) {
      const file = path.join(dir, codec + '.mov')
      execFileSync(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'color=size=32x32:rate=1', '-frames:v', '1', '-c:v', encoder!, file], { windowsHide: true })
      let calls = 0
      const probe = createVideoCodecProbe(async () => { calls++; return ffprobe })
      assert.deepEqual(await Promise.all([probe(file), probe(file), probe(file)]), [codec, codec, codec])
      assert.equal(await probe(file), codec)
      assert.equal(calls, 1, 'only one process per unchanged file, including concurrent requests')
      const stat = await fs.stat(file)
      await fs.utimes(file, stat.atime, new Date(stat.mtimeMs + 1000))
      assert.equal(await probe(file), codec)
      assert.equal(calls, 2, 'changed media must be inspected again')
    }
  } finally { await fs.rm(dir, { recursive: true, force: true }) }
})

test('unreadable or corrupt files do not poison codec inspection cache', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'previewv-codec-failure-'))
  try {
    const file = path.join(dir, 'bad.mov')
    await fs.writeFile(file, 'invalid video')
    let calls = 0
    const probe = createVideoCodecProbe(async () => { calls++; return ffprobe })
    assert.equal(await probe(path.join(dir, 'missing.mov')), null)
    assert.equal(await probe(file), null)
    assert.equal(await probe(file), null)
    assert.equal(calls, 2, 'a failed probe can be retried')
    assert.equal(await probe(dir), null)
  } finally { await fs.rm(dir, { recursive: true, force: true }) }
})
