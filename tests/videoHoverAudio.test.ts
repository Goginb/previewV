import test from 'node:test'
import assert from 'node:assert/strict'

import { videoRegistry } from '../src/utils/videoRegistry'
import {
  beginVideoHoverAudio,
  endVideoHoverAudio,
  toggleVideoHoverAudioEnabled,
  getVideoHoverAudioEnabled,
  setVideoHoverAudioEnabled,
  subscribeVideoHoverAudio,
} from '../src/utils/videoHoverAudio'

function fakeVideo(): HTMLVideoElement {
  return { muted: true } as HTMLVideoElement
}

test('hover audio keeps one video audible and supports the tilde toggle', () => {
  const first = fakeVideo()
  const second = fakeVideo()
  videoRegistry.set('first', first)
  videoRegistry.set('second', second)

  try {
    beginVideoHoverAudio(first)
    assert.equal(first.muted, false)
    assert.equal(second.muted, true)

    beginVideoHoverAudio(second)
    assert.equal(first.muted, true)
    assert.equal(second.muted, false)

    assert.equal(toggleVideoHoverAudioEnabled(), false)
    assert.equal(first.muted, true)
    assert.equal(second.muted, true)

    assert.equal(toggleVideoHoverAudioEnabled(), true)
    assert.equal(first.muted, true)
    assert.equal(second.muted, false)

    endVideoHoverAudio(second)
    assert.equal(second.muted, true)
  } finally {
    videoRegistry.clear()
  }
})

test('explicit audio restore notifies controls, unmutes the hovered player and restores zero volume', () => {
  const video = { muted: true, volume: 0 } as HTMLVideoElement
  videoRegistry.set('audio', video)
  let notifications = 0
  const unsubscribe = subscribeVideoHoverAudio(() => notifications++)
  try {
    setVideoHoverAudioEnabled(false)
    beginVideoHoverAudio(video)
    assert.equal(video.muted, true)
    setVideoHoverAudioEnabled(true)
    assert.equal(getVideoHoverAudioEnabled(), true)
    assert.equal(video.muted, false); assert.equal(video.volume, 1)
    assert.equal(notifications, 2)
    endVideoHoverAudio(video); assert.equal(video.muted, true)
    beginVideoHoverAudio(video); assert.equal(video.muted, false)
    unsubscribe(); setVideoHoverAudioEnabled(true); assert.equal(notifications, 2)
  } finally { unsubscribe(); endVideoHoverAudio(video); videoRegistry.clear(); setVideoHoverAudioEnabled(true) }
})
