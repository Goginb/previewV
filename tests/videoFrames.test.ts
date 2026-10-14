import test from 'node:test'
import assert from 'node:assert/strict'
import { frameAtTime, parseFrameRate, timeForFrame, type VideoFrameInfo } from '../src/utils/videoFrames'

test('video frame rates retain rational precision and reject invalid metadata', () => {
  assert.equal(parseFrameRate('25/1'), 25)
  assert.equal(parseFrameRate('24000/1001'), 24000 / 1001)
  for (const value of ['0/0', 'N/A', '25/0', '', undefined, -1]) assert.equal(parseFrameRate(value), 0)
})

test('frame numbers start at one, honor actual FPS and stop at the last frame', () => {
  const info: VideoFrameInfo = { fps: 25, frameCount: 60, duration: 2.4 }
  assert.equal(frameAtTime(0, info), 1)
  assert.equal(frameAtTime(0.039, info), 1)
  assert.equal(frameAtTime(0.04, info), 2)
  assert.equal(frameAtTime(1, info), 26)
  assert.equal(frameAtTime(2.36, info), 60)
  assert.equal(frameAtTime(2.4, info), 60)
  assert.equal(frameAtTime(-1, info), 1)
  assert.equal(frameAtTime(Number.NaN, info), 1)
})

test('seeking and stepping map every frame exactly at 24, 25 and fractional 29.97 FPS', () => {
  for (const fps of [24, 25, 30000 / 1001]) {
    const info: VideoFrameInfo = { fps, frameCount: 300, duration: 300 / fps }
    for (let frame = 1; frame <= info.frameCount; frame++) assert.equal(frameAtTime(timeForFrame(frame, info), info), frame)
    assert.equal(frameAtTime(timeForFrame(999, info), info), 300)
  }
})

test('variable-rate presentation timestamps support exact numbering, seeks and steps', () => {
  const info: VideoFrameInfo = { fps: 20, frameCount: 4, duration: 0.2, timestamps: [0, 0.04, 0.12, 0.15] }
  assert.equal(frameAtTime(0.119, info), 2)
  assert.equal(frameAtTime(0.12, info), 3)
  assert.equal(frameAtTime(0.199, info), 4)
  for (let frame = 1; frame <= 4; frame++) assert.equal(frameAtTime(timeForFrame(frame, info), info), frame)
})