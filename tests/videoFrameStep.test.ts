import test from 'node:test'
import assert from 'node:assert/strict'
import { frameStepDirectionForKey } from '../src/utils/videoFrameStep'

const base = { ctrlKey: false, metaKey: false, altKey: false, isComposing: false }
test('frame shortcuts use Comma/Period for English, Russian and shifted symbols', () => {
  for (const key of [',', 'б', 'Б', '<']) {
    const event = { ...base, code: 'Comma', key, shiftKey: ['Б', '<'].includes(key) }
    assert.equal(frameStepDirectionForKey(event), -1)
  }
  for (const key of ['.', 'ю', 'Ю', '>']) {
    const event = { ...base, code: 'Period', key, shiftKey: ['Ю', '>'].includes(key) }
    assert.equal(frameStepDirectionForKey(event), 1)
  }
})
test('frame shortcuts leave the separate Slash search key and modifier/IME combinations alone', () => {
  assert.equal(frameStepDirectionForKey({ ...base, code: 'Slash', key: '.' } as KeyboardEvent), null)
  assert.equal(frameStepDirectionForKey({ ...base, code: 'NumpadDecimal' }), null)
  assert.equal(frameStepDirectionForKey({ ...base, code: 'KeyB' }), null)
  for (const flag of ['ctrlKey', 'metaKey', 'altKey', 'isComposing']) {
    for (const code of ['Comma', 'Period']) assert.equal(frameStepDirectionForKey({ ...base, code, [flag]: true }), null)
  }
})
