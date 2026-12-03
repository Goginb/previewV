import { app } from 'electron'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const dir = path.join(repo, '.tmp-whats-new-test')
const profile = path.join(dir, 'profile-' + Date.now())
fs.mkdirSync(profile, { recursive: true })
app.setPath('userData', profile)
const marker = path.join(profile, 'last-seen-version')
const version = JSON.parse(fs.readFileSync(path.join(repo, 'package.json'), 'utf8')).version
app.getVersion = () => version

let win
app.on('browser-window-created', (_event, created) => {
  win = created
  win.hide(); win.show = () => {}; win.focus = () => {}
  win.setSize(1100, 800); win.webContents.setBackgroundThrottling(false)
})
const packaged = process.argv.includes('--packaged')
if (packaged) Object.defineProperty(process, 'resourcesPath', { value: path.join(repo, 'release/win-unpacked/resources') })
await import(pathToFileURL(path.join(repo, packaged ? 'release/win-unpacked/resources/app.asar/out/main/index.js' : 'out/main/index.js')).href)
const evaluate = code => win.webContents.executeJavaScript(code, true)
const delay = ms => new Promise(resolve => setTimeout(resolve, ms))
async function until(check, label) {
  const deadline = Date.now() + 12000
  while (Date.now() < deadline) { if (await check()) return; await delay(35) }
  throw Error('Timed out: ' + label)
}
const notice = () => evaluate(`!!document.querySelector('[data-whats-new-notice]')`)
const notes = () => evaluate(`[...document.querySelectorAll('[data-release-version]')].map(el => el.dataset.releaseVersion)`)
const openNotice = () => evaluate(`document.querySelector('[data-whats-new-notice] button').click()`)
async function dismissHistory() {
  await evaluate(`document.querySelector('[data-whats-new]').dispatchEvent(new Event('cancel', { cancelable: true })); true`)
  await until(() => evaluate(`!document.querySelector('[data-whats-new]')`), 'Escape closes history')
}
async function reload() {
  const loaded = new Promise(resolve => win.webContents.once('did-finish-load', resolve))
  win.webContents.reload()
  await loaded
  await until(() => evaluate(`!!document.getElementById('previewv-canvas-root')`), 'canvas reloaded')
}
const timeout = setTimeout(() => app.exit(1), 45000)
app.whenReady().then(async () => {
  try {
    await until(() => win && notice(), 'first run notification with no previous marker')
    await until(() => fs.existsSync(marker) && fs.readFileSync(marker, 'utf8').trim() === version, 'seen version recorded in profile')
    await openNotice()
    await until(() => evaluate(`document.querySelector('[data-whats-new]')?.open`), 'history modal open')
    assert.match(await evaluate(`document.querySelector('[data-whats-new]').textContent`), /Прежняя версия неизвестна/)
    const allNotes = await notes()
    assert.equal(allNotes[0], version)
    assert.ok(allNotes.includes('0.2.76') && allNotes.includes('0.2.13') && allNotes.includes('0.2.0'))
    await evaluate(`new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))`)
    fs.writeFileSync(path.join(dir, 'whats-new.png'), (await win.webContents.capturePage()).toPNG())
    await dismissHistory()
    await reload()
    await delay(250)
    assert.equal(await notice(), false, 'notification does not repeat')
    const canvas = 'previewv-canvas-root'
    await evaluate(`document.getElementById('${canvas}').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 100, clientY: 300 }))`)
    await until(() => evaluate(`!!document.querySelector('[data-context-whats-new]')`), 'context menu action')
    await evaluate(`document.querySelector('[data-context-whats-new]').click()`)
    await until(() => evaluate(`document.querySelector('[data-whats-new]')?.open`), 'manual history')
    assert.deepEqual(await notes(), allNotes)
    await dismissHistory()
    fs.writeFileSync(marker, '0.2.75\n')
    await reload()
    await until(notice, 'update from known version')
    await openNotice()
    await until(() => evaluate(`document.querySelector('[data-whats-new]')?.open`), 'incremental history')
    assert.deepEqual(await notes(), [version, '3.0.3', '3.0.2', '3.0.1', '3.0.0', '0.2.85', '0.2.84', '0.2.83', '0.2.82', '0.2.81', '0.2.80', '0.2.79', '0.2.78', '0.2.77', '0.2.76'])
    await evaluate(`document.querySelector('[data-whats-new] footer button').click()`)
    assert.deepEqual(await notes(), allNotes)
    console.log('PASS: old profile without version shows early releases, same version does not notify twice, context menu reopens all notes, known update shows only missed releases')
    clearTimeout(timeout); app.exit(0)
  } catch (error) {
    console.error(error)
    clearTimeout(timeout); app.exit(1)
  }
})
