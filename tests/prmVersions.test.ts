import test from 'node:test'
import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { selectLatestPrmVersions } from '../src/utils/prmVersions'
import { scanMediaVersions } from '../electron/main/mediaVersionScanner'
import { scanPrmDirectory } from '../electron/main/prmScanner'

test('PRM picks numeric versions and matches a version marker in the middle of a real studio name', () => {
  const paths = [
    'C:/prm/ARN_1420_prm_rec709.mov',
    'C:/prm/ARN_1420_prm_v02_rec709.mov',
    'C:/prm/ARN_1420_prm_v010_rec709.mov',
    'C:/prm/ARN_1420_prm_v2_rec709_PROMO.mov',
    'C:/prm/ARN_1290_prm_rec709.mov',
  ]
  assert.deepEqual(selectLatestPrmVersions(paths).sort(), [paths[2], paths[3], paths[4]].sort())
  assert.equal(paths.length, 5)
})

test('PRM keeps independent shots, variants and formats and understands versioned folders', () => {
  const paths = [
    'C:/prm/animatic_v002/SH_0010.mov',
    'C:/prm/animatic_v010/SH_0010.mov',
    'C:/prm/without_bg/SH_0010.mov',
    'C:/prm/from_postvis/SH_0010.mov',
    'C:/prm/SH_0010_v02.mp4',
    'C:/prm/SH_0010_v01.mp4',
    'C:/prm/SH_0010_v02.mov',
    'C:/prm/SH_0020.mov',
  ]
  assert.deepEqual(selectLatestPrmVersions(paths).sort(), paths.filter((_, i) => i !== 0 && i !== 5).sort())
})

test('PRM does not mistake shot numbers or numeric suffixes for explicit versions', () => {
  const paths = ['C:/prm/JMP_0010.mov', 'C:/prm/JMP_0020.mov', 'C:/prm/JMP_0140_2_prm.mov', 'C:/prm/JMP_0140.mov']
  assert.deepEqual(selectLatestPrmVersions(paths).sort(), paths.slice().sort())
  assert.deepEqual(selectLatestPrmVersions(['C:\\prm\\SH_V1.mov', 'C:\\prm\\SH_v10.mov']), ['C:\\prm\\SH_v10.mov'])
})

test('board refresh follows numbered PRM batches and version folders, reports offline directories, and preserves comparison history', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'previewv-refresh-'))
  try {
    const batch = (date: string) => path.join(root, 'temp_prm_' + date)
    const takes = (ver: number) => path.join(root, 'animatic_v' + ver)
    const dirs = [batch('20261116_02'), batch('20261116_10'), batch('20261118_01'), takes(2), takes(10), path.join(root, 'other')]
    await Promise.all(dirs.map(dir => fs.mkdir(dir)))
    const clips = dirs.map(dir => path.join(dir, 'SH_0100_prm.mov'))
    await Promise.all(clips.map(clip => fs.writeFile(clip, '')))
    const missing = path.join(root, 'offline', 'SH_0100_prm.mov')
    const result = await scanMediaVersions([clips[0], clips[1], clips[3], clips[5], missing])
    assert.deepEqual(result.updates, [
      { sourcePaths: [clips[1]], latestPath: clips[2] },
      { sourcePaths: [clips[3]], latestPath: clips[4] },
    ])
    assert.equal(result.unavailableDirectories, 1)
    assert.deepEqual((await scanMediaVersions(clips)).updates, [])
    await fs.unlink(clips[2])
    assert.deepEqual((await scanMediaVersions(clips)).updates, [], 'never downgrade even if newest file is missing')
    const base = path.join(dirs[5], 'ABC_0030_prm_rec709.mov')
    const v10 = path.join(dirs[5], 'ABC_0030_prm_v10_rec709.mov')
    await fs.writeFile(v10, '')
    assert.deepEqual((await scanMediaVersions([base])).updates, [{ sourcePaths: [base], latestPath: v10 }])
  } finally {
    assert.equal(path.dirname(root), os.tmpdir())
    assert.ok(path.basename(root).startsWith('previewv-refresh-'))
    await fs.rm(root, { recursive: true, force: true })
  }
})

test('PRM scan applies the checkbox to real local files and skips non-media files', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'previewv-prm-'))
  try {
    await fs.mkdir(path.join(root, 'shot'))
    for (const name of ['SH_0010_v001.mov', 'SH_0010_v010.mov', 'SH_0020.mov', 'readme.txt']) {
      await fs.writeFile(path.join(root, name), '')
    }
    await fs.writeFile(path.join(root, 'shot', 'SH_0030_v01.mp4'), '')
    await fs.writeFile(path.join(root, 'shot', 'SH_0030_v02.mp4'), '')
    const all = await scanPrmDirectory(root, false)
    const latest = await scanPrmDirectory(root, true)
    assert.equal(all.length, 5)
    assert.deepEqual(latest.map(p => path.basename(p)).sort(), ['SH_0010_v010.mov', 'SH_0020.mov', 'SH_0030_v02.mp4'])
    assert.deepEqual(await scanPrmDirectory(root), all)
  } finally {
    assert.equal(path.dirname(root), os.tmpdir())
    assert.ok(path.basename(root).startsWith('previewv-prm-'))
    await fs.rm(root, { recursive: true, force: true })
  }
})