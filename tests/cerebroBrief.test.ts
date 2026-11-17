import test from 'node:test'
import assert from 'node:assert/strict'
import net from 'node:net'
import { readCerebroSession, createCerebroQuery, type CerebroQuery } from '../electron/main/cerebroConnection'
import { importPrmBriefs, importPrmProjectBriefs, shotFromPrmFile, definitionToText } from '../electron/main/cerebroPrmBriefs'
import { briefDisplayText, cerebroBriefUrl, validateCerebroBrief, type CerebroBrief } from '../src/utils/cerebroBrief'
import { serializeProject, deserializeProject } from '../src/utils/projectSerializer'
import type { CanvasItem } from '../src/types'

const brief: CerebroBrief = { status: 'ready', shot: 'TEST_0010', text: 'Убрать тестовый маркер.\nСохранить тени.', importedAt: '2026-10-14T10:00:00Z', taskId: 123, projectId: 456, taskPath: '/Test/episodes/TEST/TEST_0010' }
function task(id: number, name: string) { const row: unknown[] = []; row[1] = id; row[4] = name; row[24] = 456; return row }
function message(id: number, text: string) { const row: unknown[] = []; row[1] = id; row[3] = 0; row[7] = text; return row }

test('PRM versions and PROMO variants map to the same shot name', () => {
  for (const name of ['TEST_0010_prm_rec709.mov', 'TEST_0010_prm_v010_rec709_PROMO.mov', 'TEST_0010_PRM.png', 'TEST_0010_v010.mov']) assert.equal(shotFromPrmFile(name), 'TEST_0010')
  assert.equal(shotFromPrmFile('C:\\some\\TEST_0020_prm.mov'), 'TEST_0020')
})
test('Cerebro rich text becomes safe readable plain text, with images represented', () => {
  assert.equal(definitionToText('<p>&nbsp; </p><br>'), '')
  assert.equal(definitionToText('<p>**ТЗ:**</p><p>Убрать &lt;маркер&gt; &amp; сохранить тени.</p><script>alert(1)</script>'), 'ТЗ:\n\nУбрать <маркер> & сохранить тени.')
  assert.match(definitionToText('<img src="https://example.test/image.png">'), /Изображение в ТЗ/)
})
test('scoped batched import deduplicates versions and preserves ready, empty, missing, ambiguous', async () => {
  const calls: Array<{ sql: string; params: unknown[] }> = []
  const query: CerebroQuery = async (sql, ...params) => {
    calls.push({ sql, params })
    if (sql.includes('getTaskID_byURL')) { assert.equal(params[0], '/Test/episodes/TEST'); return [[10]] }
    if (sql.includes('taskQuery_11')) return [task(1, 'TEST_0010'), task(2, 'TEST_0020'), task(3, 'TEST_00030'), task(4, 'TEST_0030')]
    if (sql.includes('getTaskDefinitionId')) { assert.deepEqual(params, [[1, 2]]); return [[1, 101], [2, 102]] }
    assert.deepEqual(params, [[101, 102]])
    return [message(101, '<p>Тестовое ТЗ</p>'), message(102, '<p>&nbsp;</p>')]
  }
  const files = ['test_0010_prm.mov', 'TEST_0010_prm_v002_PROMO.mov', 'TEST_0020_prm.png', 'TEST_30_prm.mov', 'TEST_9990_prm.mov']
  const result = await importPrmBriefs({ project: 'Test', scene: 'TEST', fileNames: files }, async () => query)
  assert.equal(calls.length, 4)
  assert.equal(result.briefs[files[0]].status, 'ready'); assert.equal(result.briefs[files[0]].text, 'Тестовое ТЗ')
  assert.deepEqual(result.briefs[files[0]], result.briefs[files[1]])
  assert.equal(result.briefs[files[2]].status, 'empty')
  assert.equal(result.briefs[files[3]].status, 'ambiguous')
  assert.equal(result.briefs[files[4]].status, 'not-found')
  assert.equal(result.warning, undefined)
})
test('exact shot wins over a similar name; no episode yields missing without further queries', async () => {
  let queries = 0
  const result = await importPrmBriefs({ project: 'Test', scene: 'TEST', fileNames: ['TEST_0030_prm.mov'] }, async () => async (sql) => {
    queries++
    if (sql.includes('getTaskID_byURL')) return [[10]]
    if (sql.includes('taskQuery_11')) return [task(3, 'TEST_00030'), task(4, 'TEST_0030')]
    if (sql.includes('getTaskDefinitionId')) return [[4, null]]
    throw Error('unexpected message request')
  })
  assert.equal(result.briefs['TEST_0030_prm.mov'].taskId, 4); assert.equal(queries, 3)
  queries = 0
  const missing = await importPrmBriefs({ project: 'Test', scene: 'TEST', fileNames: ['TEST_0030_prm.mov'] }, async () => async () => { queries++; return [[null]] })
  assert.equal(missing.briefs['TEST_0030_prm.mov'].status, 'not-found'); assert.equal(queries, 1)
})
test('connection/access failures cannot be misreported as an empty brief or leak credentials', async () => {
  const request = { project: 'Test', scene: 'TEST', fileNames: ['TEST_0010_prm.mov'] }
  const failed = await importPrmBriefs(request, async () => { throw Error('secret-token') })
  assert.equal(failed.briefs[request.fileNames[0]].status, 'error'); assert.ok(failed.warning)
  assert.ok(!JSON.stringify(failed).includes('secret-token'))
  const inaccessible = await importPrmBriefs(request, async () => async sql => {
    if (sql.includes('getTaskID_byURL')) return [[10]]
    if (sql.includes('taskQuery_11')) return [task(1, 'TEST_0010')]
    if (sql.includes('getTaskDefinitionId')) return [[1, 101]]
    return []
  })
  assert.equal(inaccessible.briefs[request.fileNames[0]].status, 'error'); assert.ok(inaccessible.warning)
  const omitted = await importPrmBriefs(request, async () => async sql => {
    if (sql.includes('getTaskID_byURL')) return [[10]]
    if (sql.includes('taskQuery_11')) return [task(1, 'TEST_0010')]
    return []
  })
  assert.equal(omitted.briefs[request.fileNames[0]].status, 'error'); assert.ok(omitted.warning)
  await assert.rejects(importPrmBriefs({ ...request, project: '../Other' }), /Некорректные/)
})
test('brief cache survives v2 serialization for video, linked image and asset, and old projects stay compatible', () => {
  const base = { id: '', x: 0, y: 0, width: 100, height: 100, cerebroBrief: brief }
  const items: CanvasItem[] = [
    { ...base, type: 'video', id: 'v', srcUrl: 'media:///C:/test.mov', fileName: 'test.mov' },
    { ...base, type: 'image', id: 'i', storage: 'linked', srcUrl: 'media:///C:/test.png', sourceVideoId: '', sourceFilePath: 'C:\\test.png' },
    { ...base, type: 'image', id: 'a', storage: 'asset', srcUrl: 'data:image/png;base64,AA', sourceVideoId: '' },
  ]
  const meta = { createdAt: '', updatedAt: '' }, viewport = { x: 0, y: 0, scale: 1 }
  const serialized = serializeProject({ items, meta, viewport, assetPathForImage: () => 'images/test.png' })
  const loaded = deserializeProject(JSON.parse(JSON.stringify(serialized)), { resolveAssetPath: p => 'C:/assets/' + p })
  for (const item of loaded.items) { assert.ok(item.type === 'video' || item.type === 'image'); assert.deepEqual(item.cerebroBrief, brief) }
  const old = deserializeProject({ version: 1, meta, viewport, items: [{ type: 'video', id: 'old', x: 0, y: 0, width: 100, height: 100, videoPath: 'C:/old.mov', fileName: 'old.mov' }] })
  assert.ok(!('cerebroBrief' in old.items[0]))
  const v1 = deserializeProject({ version: 1, meta, viewport, items: [{ ...base, type: 'image', dataUrl: 'data:image/png;base64,AA', sourceVideoId: '' }] })
  assert.deepEqual((v1.items[0] as any).cerebroBrief, brief)
})
test('invalid cached fields are ignored and known-empty message stays concise', () => {
  assert.equal(validateCerebroBrief({ ...brief, status: 'unknown' }), undefined)
  assert.equal(validateCerebroBrief({ ...brief, text: null }), undefined)
  assert.equal((validateCerebroBrief({ ...brief, token: 'never-save-me' }) as any).token, undefined)
  assert.equal(briefDisplayText({ ...brief, status: 'empty', text: '' }), 'В Cerebro нет ТЗ для этой задачи.')
  assert.equal(cerebroBriefUrl(brief), 'cerebro:/Test/episodes/TEST/TEST_0010?tid=123&pid=456')
})
test('native Cerebro session framing handles split TCP packets and full 64-bit token', async () => {
  const token = 18446744073709551600n
  const settings = Buffer.from(JSON.stringify({ primary: 'https://example.test/rpc' }) + '\0')
  const reply = Buffer.alloc(20 + settings.length)
  reply.writeUInt32LE(0xEEEEFF01, 0); reply.writeUInt32LE(12 + settings.length, 4)
  reply.writeBigUInt64LE(token, 8); reply.writeUInt32LE(settings.length, 16); settings.copy(reply, 20)
  const server = net.createServer(socket => socket.once('data', data => {
    assert.equal(data.readUInt32LE(12), 6)
    socket.write(reply.subarray(0, 11)); setTimeout(() => socket.end(reply.subarray(11)), 10)
  }))
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  try {
    const session = await readCerebroSession((server.address() as net.AddressInfo).port)
    assert.equal(session.token, token.toString()); assert.equal(session.url, 'https://example.test/rpc')
    const query = createCerebroQuery(session, (async (_url, options) => {
      assert.equal((options!.headers as Record<string, string>).Cookie, 'token=' + token)
      assert.equal(options!.redirect, 'error')
      const body = JSON.parse(String(options!.body)); assert.equal(body.method, 'queryMulti')
      assert.deepEqual(body.params, ['select * from "getTaskID_byURL"(?)', '/Test/episodes/TEST'])
      return new Response(JSON.stringify({ result: [{ rows: [[10]] }] }))
    }) as typeof fetch)
    assert.deepEqual(await query('select * from "getTaskID_byURL"(?)', '/Test/episodes/TEST'), [[10]])
  } finally { await new Promise<void>(resolve => server.close(() => resolve())) }
})
test('Cerebro query sanitizes HTTP/RPC failure detail', async () => {
  const query = createCerebroQuery({ url: 'https://example.test/rpc', token: '123' }, (async () => new Response(JSON.stringify({ error: { message: 'secret' } }))) as typeof fetch)
  await assert.rejects(query('read'), e => e instanceof Error && !e.message.includes('secret') && e.message.includes('Cerebro'))
})

test('series PRM briefs include the selected episode and scene in every Cerebro path', async () => {
  const paths: unknown[] = []
  const result = await importPrmBriefs({ project: 'Show', episode: 'ep_15', scene: 'NRV', fileNames: ['NRV_0010_prm.mov'] }, async () => async (sql, ...params) => {
    if (sql.includes('getTaskID_byURL')) { paths.push(params[0]); return [[10]] }
    if (sql.includes('taskQuery_11')) return [task(1, 'NRV_0010')]
    if (sql.includes('getTaskDefinitionId')) return [[1, 101]]
    return [message(101, 'Тестовое ТЗ серии 15')]
  })
  assert.deepEqual(paths, ['/Show/episodes/ep_15/NRV'])
  assert.equal(result.briefs['NRV_0010_prm.mov'].taskPath, '/Show/episodes/ep_15/NRV/NRV_0010')
  assert.equal(result.briefs['NRV_0010_prm.mov'].status, 'ready')
  await assert.rejects(importPrmBriefs({ project: 'Show', episode: '../ep_02', scene: 'NRV', fileNames: [] }), /Некорректные/)
})

test('whole project shares one Cerebro connection and keeps equally named shots in their own episodes', async () => {
  const fileName = 'NRV_0010_prm.mov'
  const scopes = ['ep_15', 'ep_16'].map(episode => ({ episode, scene: 'NRV', fileNames: [fileName] }))
  let connections = 0
  const result = await importPrmProjectBriefs({ project: 'Show', scopes }, async () => {
    connections++
    return async (sql, param) => {
      if (sql.includes('getTaskID_byURL')) return [[String(param).includes('ep_15') ? 15 : 16]]
      if (sql.includes('taskQuery_11')) return [task(Number(param), 'NRV_0010')]
      const [id] = param as number[]
      if (sql.includes('getTaskDefinitionId')) return [[id, id + 100]]
      return [message(id, 'Brief ' + id)]
    }
  })
  assert.equal(connections, 1)
  assert.deepEqual(result.map(r => r.briefs[fileName].text), ['Brief 115', 'Brief 116'])
  assert.deepEqual(result.map(r => r.briefs[fileName].taskPath), [
    '/Show/episodes/ep_15/NRV/NRV_0010', '/Show/episodes/ep_16/NRV/NRV_0010',
  ])
  connections = 0
  const offline = await importPrmProjectBriefs({ project: 'Show', scopes }, async () => {
    connections++
    throw new Error('offline')
  })
  assert.equal(connections, 1)
  assert.deepEqual(offline.map(r => r.briefs[fileName].status), ['error', 'error'])
})
