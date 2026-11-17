import { app, ipcMain } from 'electron'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { execFileSync } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const dir = path.join(repo, '.tmp-studio-import-test'); fs.mkdirSync(dir, { recursive: true })
const require = createRequire(import.meta.url)
const { getStudioImportLayout } = require(path.join(repo, '.tmp-tests/electron/main/studioImportPaths.js'))
const { scanDailiesFolder } = require(path.join(repo, '.tmp-tests/electron/main/dailiesScanner.js'))
const { scanPrmFolder, scanPrmProject } = require(path.join(repo, '.tmp-tests/electron/main/prmScanner.js'))
const { importPrmBriefs, importPrmProjectBriefs } = require(path.join(repo, '.tmp-tests/electron/main/cerebroPrmBriefs.js'))
const ffmpeg = require('ffmpeg-static')
const source = path.join(dir, 'source.mov')
execFileSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=24', '-frames:v', '24', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-an', source], { windowsHide: true, timeout: 15000 })
const root = path.join(dir, 'projects')
function scene(project, episode, name) {
  const base = path.join(root, '2026', project, 'episodes', ...(episode ? [episode] : []), name)
  fs.mkdirSync(path.join(base, '_dailies', name + '_0010'), { recursive: true })
  fs.mkdirSync(path.join(base, '_prm'), { recursive: true })
  for (const version of ['v001', 'v002']) {
    fs.copyFileSync(source, path.join(base, '_dailies', name + '_0010', name + '_0010_comp_' + version + '.mov'))
    fs.copyFileSync(source, path.join(base, '_prm', name + '_0010_prm_' + version + '.mov'))
  }
}
scene('Film', '', 'JMP'); scene('Show', 'ep_15', 'NRV'); scene('Show', 'ep_15', 'TTL'); scene('Show', 'ep_16', 'NRV')
for (let i = 2; i <= 7; i++) {
  fs.copyFileSync(source, path.join(root, '2026', 'Show', 'episodes', 'ep_16', 'NRV', '_prm', 'NRV_00' + i + '0_prm.mov'))
}
app.setPath('userData', path.join(dir, 'profile-' + Date.now()))
const scans = [], briefPaths = [], wholeScans = []
let hideFilmFromList = false
const handlers = {
  'dailies:get-years': async () => ['2026'], 'prm:get-years': async () => ['2026'],
  'dailies:get-projects': async () => ['Film', 'Show'], 'prm:get-projects': async () => hideFilmFromList ? ['Show'] : ['Film', 'Show'],
  'studio:get-import-layout': async (_event, { year, project, kind }) => {
    await new Promise(resolve => setTimeout(resolve, project === 'Film' ? 250 : 20))
    return getStudioImportLayout(year, project, root, kind)
  },
  'scan-dailies': async (_event, payload) => { const files = await scanDailiesFolder(payload, root); scans.push({ kind: 'dailies', payload, files }); return files },
  'scan-prm': async (_event, payload) => { const files = await scanPrmFolder(payload, root); scans.push({ kind: 'prm', payload, files }); return files },
  'scan-prm-project': async (_event, payload) => {
    const groups = await scanPrmProject(payload, root)
    wholeScans.push({ payload, groups })
    return groups
  },
  'prm:import-project-briefs': async (_event, payload) => importPrmProjectBriefs(payload, async () => async (sql, param) => {
    if (sql.includes('getTaskID_byURL')) return [[String(param).includes('ep_16') ? 16 : 15]]
    if (sql.includes('taskQuery_11')) { const row = []; row[1] = param; row[4] = 'NRV_0010'; row[24] = 456; return [row] }
    if (sql.includes('getTaskDefinitionId')) { const [task] = param; return [[task, task + 100]] }
    const [definition] = param
    return [[0, definition, definition - 100, 0, 0, 0, 0, 'Brief ' + definition]]
  }),
  'prm:import-briefs': async (_event, payload) => importPrmBriefs(payload, async () => async (sql, ...params) => {
    if (sql.includes('getTaskID_byURL')) { briefPaths.push(params[0]); return [[10]] }
    if (sql.includes('taskQuery_11')) { const row = []; row[1] = 123; row[4] = 'NRV_0010'; row[24] = 456; return [row] }
    if (sql.includes('getTaskDefinitionId')) return [[123, 101]]
    return [[0, 101, 123, 0, 0, 0, 0, '<p>Тестовое ТЗ серии 15.</p>']]
  }),
}
const register = ipcMain.handle.bind(ipcMain)
ipcMain.handle = (channel, handler) => register(channel, handlers[channel] || handler)
let win
app.on('browser-window-created', (_event, created) => {
  win = created; win.hide(); win.show = () => {}; win.focus = () => {}; win.setSize(1200, 900)
  win.webContents.setBackgroundThrottling(false)
  win.webContents.on('did-finish-load', () => { void win.webContents.executeJavaScript('window.alert = text => { window.__testAlerts = [...(window.__testAlerts || []), text] }; true') })
})
const packaged = process.argv.includes('--packaged')
if (packaged) Object.defineProperty(process, 'resourcesPath', { value: path.join(repo, 'release/win-unpacked/resources') })
await import(pathToFileURL(path.join(repo, packaged ? 'release/win-unpacked/resources/app.asar/out/main/index.js' : 'out/main/index.js')).href)
const delay = ms => new Promise(resolve => setTimeout(resolve, ms))
const evaluate = code => win.webContents.executeJavaScript(code, true)
async function until(check, label) { const deadline = Date.now() + 15000; while (Date.now() < deadline) { if (await check()) return; await delay(35) } throw Error('Timed out: ' + label) }
const field = name => '[data-studio-field="' + name + '"]'
async function select(name, value) {
  await evaluate(`(() => { const e=document.querySelector('${field(name)}'); e.value=${JSON.stringify(value)}; e.dispatchEvent(new Event('change',{bubbles:true})); return true })()`)
}
async function ready() { await until(() => evaluate(`!![...document.querySelectorAll('[aria-modal=true] button')].find(b => b.textContent.trim() === 'Импортировать' && !b.disabled)`), 'path ready') }
async function open(kind) {
  await evaluate(`document.getElementById('previewv-canvas-root').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 100, clientY: 450 }))`)
  const text = kind === 'prm' ? 'ImportPRM' : 'ImportDailies'
  await until(() => evaluate(`!![...document.querySelectorAll('button')].find(b => b.textContent.replace(/\\s/g,'') === '${text}')`), kind + ' menu')
  await evaluate(`[...document.querySelectorAll('button')].find(b => b.textContent.replace(/\\s/g,'') === '${text}').click()`)
  await ready()
}
async function importMedia(count) {
  assert.equal(await evaluate(`document.querySelector('[aria-modal=true] input[type=checkbox]').checked`), true)
  await evaluate(`[...document.querySelectorAll('[aria-modal=true] button')].find(b => b.textContent.trim() === 'Импортировать').click()`)
  await until(() => evaluate(`!document.querySelector('[aria-modal=true]') && document.querySelectorAll('video').length === ${count}`), 'import completed')
}
async function value(name) { return evaluate(`document.querySelector('${field(name)}')?.value`) }
const timeout = setTimeout(() => { console.error('Studio import check timed out'); app.exit(1) }, 75000)
app.whenReady().then(async () => {
  try {
    await until(() => win && evaluate(`!!document.getElementById('previewv-canvas-root')`), 'canvas')
    // Reproduce preferences from the former three-field modal: ep_15 was stored as scene.
    await evaluate(`localStorage.setItem('previewv-ui-prefs-v1', JSON.stringify({dailiesYear:'2026',dailiesProject:'Show',dailiesScene:'ep_15',prmYear:'2026',prmProject:'Show',prmScene:'ep_15',dailiesPriorities:['comp','cln, clnp','','','']})); true`)
    win.webContents.reload()
    await until(() => evaluate(`!!document.getElementById('previewv-canvas-root')`), 'reloaded canvas')
    await delay(100)
    await open('dailies')
    assert.equal(await value('episode'), 'ep_15'); assert.equal(await value('scene'), 'NRV')
    assert.match(await evaluate(`document.querySelector('[data-studio-path-preview]').textContent`), /episodes\\ep_15\\NRV\\_dailies/)
    assert.equal(await evaluate(`document.querySelectorAll('[data-studio-field]').length`), 4)
    await select('episode', 'ep_16'); await ready(); assert.equal(await value('scene'), 'NRV')
    await select('episode', 'ep_15'); await select('scene', 'TTL'); await ready()
    // A slow response for Film must not overwrite the latest selection of Show.
    await select('project', 'Film'); await delay(30); await select('project', 'Show'); await ready(); await delay(280)
    assert.equal(await value('episode'), 'ep_15'); assert.equal(await value('scene'), 'TTL')
    fs.writeFileSync(path.join(dir, 'series-dailies.png'), (await win.webContents.capturePage()).toPNG())
    await importMedia(1)
    assert.equal(scans[0].payload.episode, 'ep_15'); assert.equal(scans[0].payload.scene, 'TTL')
    assert.ok(scans[0].files[0].includes(path.join('ep_15', 'TTL', '_dailies')))
    assert.match(scans[0].files[0], /comp_v002\.mov$/)
    await open('prm'); assert.equal(await value('episode'), 'ep_15'); assert.equal(await value('scene'), 'NRV')
    fs.writeFileSync(path.join(dir, 'series-prm.png'), (await win.webContents.capturePage()).toPNG())
    await importMedia(2)
    assert.equal(scans[1].payload.episode, 'ep_15'); assert.equal(scans[1].payload.scene, 'NRV')
    assert.match(scans[1].files[0], /prm_v002\.mov$/); assert.deepEqual(briefPaths, ['/Show/episodes/ep_15/NRV'])
    console.log('PASS: series detected automatically, old ep_15 preference migrated, scene/episode switches and delayed responses handled, both importers select the correct latest files and Cerebro scope')
    await open('dailies'); await select('project', 'Film'); await ready()
    assert.equal(await value('episode'), undefined); assert.equal(await value('scene'), 'JMP')
    assert.equal(await evaluate(`document.querySelectorAll('[data-studio-field]').length`), 3)
    assert.match(await evaluate(`document.querySelector('[data-studio-path-preview]').textContent`), /episodes\\JMP\\_dailies/)
    fs.writeFileSync(path.join(dir, 'film-dailies.png'), (await win.webContents.capturePage()).toPNG())
    await importMedia(3); assert.equal(scans[2].payload.episode, undefined)
    const pastePath = async value => {
      await evaluate(`(() => {
        const input = document.querySelector('[data-prm-studio-path]')
        input.closest('details').open = true
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, ${JSON.stringify(value)})
        input.dispatchEvent(new Event('input', { bubbles: true }))
        return true
      })()`)
      await evaluate(`document.querySelector('[data-prm-apply-path]').click()`)
    }
    hideFilmFromList = true
    await open('prm')
    await pastePath('Z:/_Projects/2026/Film/episodes/JMP/_prm'); await ready()
    assert.equal(await value('project'), 'Film')
    assert.equal(await value('scene'), 'JMP')
    await pastePath('Z:/_Projects/2026/Film/episodes/does-not-exist/_prm')
    await until(() => evaluate(`document.querySelector('[role=alert]')?.textContent.includes('не найдена сцена')`), 'invalid path')
    assert.equal(await evaluate(`[...document.querySelectorAll('[aria-modal=true] button')].find(b => b.textContent.trim() === 'Импортировать').disabled`), true)
    await pastePath('Z:/_Projects/2026/Film'); await ready()
    assert.equal(await value('episode'), undefined); await importMedia(4); assert.equal(scans[3].payload.episode, undefined)
    assert.deepEqual(briefPaths, ['/Show/episodes/ep_15/NRV', '/Film/episodes/JMP'])
    for (const scan of scans) { assert.equal(scan.payload.lastVersionOnly, true); assert.equal(scan.files.length, 1) }
    assert.equal(await evaluate(`(window.__testAlerts || []).length`), 0)
    console.log('PASS: switching to a film removes episode controls automatically; pasted PRM paths work even when the project is missing from the list, wrong scenes stop import, and defaults are preserved')
    await open('prm')
    await pastePath('Z:/_Projects/2026/Show'); await ready()
    const whole = '[data-prm-whole-project]'
    assert.equal(await evaluate(`document.querySelector('${whole}').checked`), false)
    await evaluate(`document.querySelector('${whole}').click()`)
    await ready()
    assert.equal(await value('episode'), undefined); assert.equal(await value('scene'), undefined)
    assert.match(await evaluate(`document.querySelector('[data-prm-project-scope]').textContent`), /3/)
    assert.ok((await evaluate(`document.querySelector('[data-studio-path-preview]').textContent`)).endsWith('Show\\episodes'))
    fs.writeFileSync(path.join(dir, 'prm-whole-project.png'), (await win.webContents.capturePage()).toPNG())
    await importMedia(13)
    assert.deepEqual(wholeScans[0].payload, { year: '2026', project: 'Show', lastVersionOnly: true })
    assert.deepEqual(wholeScans[0].groups.map(group => group.paths.length), [1, 1, 7])
    const selectedTiles = '[data-video-tile-root][data-tile-selected="true"]'
    const sizes = await evaluate(`(() => {
      const rows = new Map()
      for (const tile of document.querySelectorAll('${selectedTiles}')) {
        const y = tile.getBoundingClientRect().y
        rows.set(y, (rows.get(y) || 0) + 1)
      }
      return [...rows.values()]
    })()`)
    assert.deepEqual(sizes, [8, 1])
    const duplicateTiles = await evaluate(`[...document.querySelectorAll('${selectedTiles}')].filter(tile => tile.textContent.includes('NRV_0010_prm_v002')).map(tile => tile.dataset.itemId)`)
    assert.equal(duplicateTiles.length, 2)
    for (let i = 0; i < duplicateTiles.length; i++) {
      const selector = '[data-item-id="' + duplicateTiles[i] + '"]'
      await evaluate(`document.querySelector(${JSON.stringify(selector)}).dispatchEvent(new PointerEvent('pointermove', { bubbles: true, shiftKey: true, clientX: 250, clientY: 250 }))`)
      await until(() => evaluate(`document.querySelector('[data-prm-brief-text]')?.textContent === 'Brief ${115+i}'`), 'brief from correct episode')
      await evaluate(`window.dispatchEvent(new KeyboardEvent('keyup', { key: 'Shift' }))`)
    }
    await open('prm')
    await evaluate(`document.querySelector('${whole}').click(); document.querySelector('[aria-modal=true] input[type=checkbox]').click()`)
    await ready()
    await evaluate(`[...document.querySelectorAll('[aria-modal=true] button')].find(b => b.textContent.trim() === 'Импортировать').click()`)
    await until(() => evaluate(`!document.querySelector('[aria-modal=true]') && document.querySelectorAll('video').length === 25`), 'whole project all versions imported')
    assert.equal(wholeScans[1].payload.lastVersionOnly, false)
    assert.deepEqual(wholeScans[1].groups.map(group => group.paths.length), [2, 2, 8])
    assert.equal(await evaluate(`(window.__testAlerts || []).length`), 0)
    console.log('PASS: whole-project checkbox imports every series scene, keeps latest/all versions, scopes identical shot names to the right briefs, and wraps the tiles')
    clearTimeout(timeout); app.exit(0)
  } catch (error) {
    console.error(error)
    if (win) fs.writeFileSync(path.join(dir, 'failed.png'), (await win.webContents.capturePage()).toPNG())
    clearTimeout(timeout); app.exit(1)
  }
})
