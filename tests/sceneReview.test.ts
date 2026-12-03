import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import os from 'node:os'
import { promises as fs } from 'node:fs'
import { assembleScene, comparisonSources } from '../electron/main/sceneReview'
import { orderedShots } from '../src/utils/sceneReview'

test('one shot assembles the whole episode scene, including PRM-only shots; F5 upgrades PRM and retains cuts', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'previewv-cut-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const scene = path.join(root, '2026', 'Show', 'episodes', 'ep_15', 'SH')
  async function put(name: string, dir = scene) {
    const file = path.join(dir, name)
    await fs.mkdir(path.dirname(file), { recursive: true })
    await fs.writeFile(file, '')
    return file
  }
  const older = await put('_dailies/SH_2/SH_2_comp_v2.mov')
  const current = await put('_dailies/SH_2/SH_2_comp_v10.mov')
  await put('_dailies/SH_2/SH_2_comp_v10_ViewInCut.mov')
  await put('_dailies/SH_2/SH_2_cln_v70.mov')
  await put('_dailies/SH_12/SH_12_precomp_v1.mov')
  const prm = await put('_prm/SH_0002_prm_v3.mov')
  await put('_prm/SH_10_prm.mov')
  const batch = await put('temp/temp_prm/temp_prm_20261116_02/SH_0002_prm.mov', path.join(root, '2026', 'Show'))
  const start = await assembleScene(batch, ['comp', 'cln'])
  assert.equal(start.directory, scene)
  assert.deepEqual(start.shots.map(s => [s.id, s.kind]), [['sh_2','daily'],['sh_10','prm'],['sh_12','daily']])
  assert.equal(start.shots[0].path, current)
  assert.deepEqual(await comparisonSources(current), { paths: [older], initial: older, prm: false })
  assert.equal((await comparisonSources(older)).initial, prm)
  assert.equal((await comparisonSources(prm)).initial, null, 'never compare PRM to itself')
  await put('_prm/15_SH_12_prm_v001.mov')
  const serialBatch = await put('temp/temp_prm/15_SH_0012_prm.mov', path.join(root, '2026', 'Show'))
  assert.deepEqual((await assembleScene(serialBatch, [])).shots.map(s => s.id), ['sh_2', 'sh_10', 'sh_12'])
  const firstDaily = path.join(scene, '_dailies/SH_12/SH_12_precomp_v1.mov')
  assert.equal((await comparisonSources(firstDaily)).initial, path.join(scene, '_prm/15_SH_12_prm_v001.mov'))
  const updated = await put('_dailies/SH_10/SH_10_anim_v01.mov')
  await put('_prm/SH_14_prm.mov')
  const refreshed = await assembleScene(older, ['comp', 'cln'])
  const cut = orderedShots(refreshed.shots, { scene, order: ['sh_10','sh_2'], hidden: ['sh_12'] })
  assert.deepEqual(cut.map(s => s.id), ['sh_10','sh_2','sh_14'])
  assert.equal(cut[0].path, updated)
  await put('_prm/SH_2_prm.mov', path.join(root, '2026', 'Show', 'episodes', 'ep_16', 'SH'))
  await assert.rejects(assembleScene(batch, []), /нескольких сериях/)
  assert.equal((await assembleScene(older, [])).directory, scene)
})
