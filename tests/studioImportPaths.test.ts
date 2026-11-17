import test from 'node:test'
import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { getStudioImportLayout, getStudioScenes, getStudioYears, resolveStudioMediaDirectories, studioMediaDirectory } from '../electron/main/studioImportPaths'
import { scanDailiesFolder } from '../electron/main/dailiesScanner'
import { scanPrmFolder, scanPrmProject } from '../electron/main/prmScanner'
import { formatStudioImportPath } from '../src/utils/studioImportPath'

async function fixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'previewv-studio-paths-'))
  async function scene(project: string, relative: string) {
    const base = path.join(root, '2026', project, 'episodes', relative)
    await fs.mkdir(path.join(base, '_dailies', 'SH_0010'), { recursive: true })
    await fs.mkdir(path.join(base, '_prm'), { recursive: true })
    for (const file of ['SH_0010_comp_v001.mov', 'SH_0010_comp_v010.mov', 'SH_0010_cln_v020.mov']) await fs.writeFile(path.join(base, '_dailies', 'SH_0010', file), '')
    for (const file of ['SH_0010_prm_v001.mov', 'SH_0010_prm_v010.mov']) await fs.writeFile(path.join(base, '_prm', file), '')
  }
  await scene('Film', 'JMP')
  await scene('Show', path.join('ep_15', 'NRV'))
  await scene('Show', path.join('ep_15', 'TTL'))
  await scene('Show', path.join('ep_02', 'NRV'))
  await fs.mkdir(path.join(root, '2026', 'Show', 'episodes', '_archive', 'OLD', '_prm'), { recursive: true })
  await fs.mkdir(path.join(root, '2026', 'Show', 'episodes', 'unused'), { recursive: true })
  return { root, scene, async cleanup() {
    const absolute = path.resolve(root)
    assert.equal(path.dirname(absolute), path.resolve(os.tmpdir()))
    assert.ok(path.basename(absolute).startsWith('previewv-studio-paths-'))
    await fs.rm(absolute, { recursive: true, force: true })
  } }
}
test('studio layout detects film and series from real folders, skips support folders and sorts naturally', async () => {
  const f = await fixture()
  try {
    assert.deepEqual(await getStudioImportLayout('2026', 'Film', f.root), { scenes: ['JMP'], episodes: [] })
    assert.deepEqual(await getStudioImportLayout('2026', 'Show', f.root), { scenes: [], episodes: [{ name: 'ep_02', scenes: ['NRV'] }, { name: 'ep_15', scenes: ['NRV', 'TTL'] }] })
    assert.deepEqual(await getStudioScenes('2026', 'Show', 'ep_15', f.root), ['NRV', 'TTL'])
    // Directory structure is authoritative even when episode names have no ep_ prefix.
    await f.scene('AnyName', path.join('chapterB', 'ABC'))
    assert.deepEqual(await getStudioImportLayout('2026', 'AnyName', f.root), { scenes: [], episodes: [{ name: 'chapterB', scenes: ['ABC'] }] })
    await fs.mkdir(path.join(f.root, '2025')); await fs.mkdir(path.join(f.root, 'reference'))
    assert.deepEqual(await getStudioYears(f.root), ['2026', '2025'])
  } finally { await f.cleanup() }
})
test('both importers use film paths directly and the correct episode/scene for series', async () => {
  const f = await fixture()
  try {
    const film = { year: '2026', project: 'Film', scene: 'JMP', priorities: ['comp', 'cln'], lastVersionOnly: true }
    const serial = { ...film, project: 'Show', episode: 'ep_15', scene: 'NRV' }
    const expected = path.join(f.root, '2026', 'Show', 'episodes', 'ep_15', 'NRV')
    assert.equal(studioMediaDirectory(serial, 'dailies', f.root), path.join(expected, '_dailies'))
    assert.equal(studioMediaDirectory(serial, 'prm', f.root), path.join(expected, '_prm'))
    const movieDailies = await scanDailiesFolder(film, f.root), moviePrm = await scanPrmFolder(film, f.root)
    assert.equal(movieDailies.length, 1); assert.equal(moviePrm.length, 1)
    assert.equal(path.basename(movieDailies[0]), 'SH_0010_comp_v010.mov')
    assert.equal(path.basename(moviePrm[0]), 'SH_0010_prm_v010.mov')
    const daily = await scanDailiesFolder(serial, f.root), prm = await scanPrmFolder(serial, f.root)
    assert.equal(daily.length, 1); assert.equal(prm.length, 1)
    assert.ok(daily[0].startsWith(expected + path.sep)); assert.ok(prm[0].startsWith(expected + path.sep))
    assert.equal((await scanDailiesFolder({ ...serial, lastVersionOnly: false }, f.root)).length, 2)
    assert.equal((await scanPrmFolder({ ...serial, lastVersionOnly: false }, f.root)).length, 2)
    assert.equal(formatStudioImportPath(serial, 'dailies'), 'Z:\\_Projects\\2026\\Show\\episodes\\ep_15\\NRV\\_dailies')
    assert.equal(formatStudioImportPath(film, 'prm'), 'Z:\\_Projects\\2026\\Film\\episodes\\JMP\\_prm')
  } finally { await f.cleanup() }
})
test('when direct import path is missing, both importers automatically check the next level of the selected episode', async () => {
  const f = await fixture()
  try {
    const oldSelection = { year: '2026', project: 'Show', scene: 'ep_15', priorities: ['comp'], lastVersionOnly: true }
    const roots = await resolveStudioMediaDirectories(oldSelection, 'prm', f.root)
    assert.deepEqual(roots, ['NRV', 'TTL'].map(scene => path.join(f.root, '2026', 'Show', 'episodes', 'ep_15', scene, '_prm')))
    const daily = await scanDailiesFolder(oldSelection, f.root), prm = await scanPrmFolder(oldSelection, f.root)
    assert.equal(daily.length, 2); assert.equal(prm.length, 2)
    for (const file of [...daily, ...prm]) assert.ok(file.includes(path.sep + 'ep_15' + path.sep))
    await assert.rejects(scanPrmFolder({ ...oldSelection, scene: 'ep_missing' }, f.root), /Папка импорта не найдена/)
    // Existing film scene wins: do not search shot subfolders when its own aggregate folder exists.
    await fs.mkdir(path.join(f.root, '2026', 'Film', 'episodes', 'JMP', 'SH_0010', '_prm'), { recursive: true })
    assert.equal((await resolveStudioMediaDirectories({ ...oldSelection, project: 'Film', scene: 'JMP' }, 'prm', f.root)).length, 1)
  } finally { await f.cleanup() }
})
test('studio import rejects traversal in every user selected path segment', async () => {
  for (const invalid of [ { year: '2026', project: '../Other', scene: 'JMP' }, { year: '2026', project: 'Show', episode: '..', scene: 'NRV' }, { year: '2026', project: 'Show', episode: 'ep_15', scene: 'NRV/else' } ]) {
    assert.throws(() => studioMediaDirectory(invalid, 'prm'), /Некорректный/)
    await assert.rejects(getStudioImportLayout(invalid.year, invalid.project === '../Other' ? invalid.project : '..'), /Некорректный/)
  }
})

test('whole project PRM scan walks film and series scopes, includes nested media, and filters versions per scene', async () => {
  const f = await fixture()
  try {
    const { root } = f
    await f.scene('Film', 'TTL')
    const film = await scanPrmProject({ year: '2026', project: 'Film', lastVersionOnly: true }, root)
    assert.deepEqual(film.map(({ episode, scene, paths }) => [episode, scene, path.basename(paths[0])]), [
      [undefined, 'JMP', 'SH_0010_prm_v010.mov'], [undefined, 'TTL', 'SH_0010_prm_v010.mov'],
    ])

    const nested = path.join(root, '2026', 'Show', 'episodes', 'ep_15', 'NRV', '_prm', 'shot', 'renders')
    await fs.mkdir(nested, { recursive: true })
    await fs.writeFile(path.join(nested, 'still.png'), '')
    await fs.writeFile(path.join(nested, 'notes.txt'), '')
    const archive = path.join(root, '2026', 'Show', 'episodes', '_archive', 'OLD', '_prm')
    await fs.writeFile(path.join(archive, 'outside.mov'), '')
    const scope = { year: '2026', project: 'Show', lastVersionOnly: true }
    const series = await scanPrmProject(scope, root)
    assert.deepEqual(series.map(({ episode, scene, paths }) => [episode, scene, paths.length]), [
      ['ep_02', 'NRV', 1], ['ep_15', 'NRV', 2], ['ep_15', 'TTL', 1],
    ])
    const paths = series.flatMap(group => group.paths)
    assert.ok(paths.includes(path.join(nested, 'still.png')))
    assert.equal(paths.filter(file => path.basename(file) === 'SH_0010_prm_v010.mov').length, 3)
    assert.equal((await scanPrmProject({ ...scope, lastVersionOnly: false }, root)).flatMap(group => group.paths).length, 7)
    assert.deepEqual(await scanPrmProject({ ...scope, project: 'NoPrm' }, root), [])
    await assert.rejects(scanPrmProject({ ...scope, project: '..' }, root), /Некорректный/)
  } finally { await f.cleanup() }
})
