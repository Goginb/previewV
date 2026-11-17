import { convert } from 'html-to-text'
import { connectToCerebro, type CerebroQuery } from './cerebroConnection'
import type { CerebroBrief, PrmBriefRequest, PrmBriefResult, PrmProjectBriefRequest } from '../../src/utils/cerebroBrief'
import { mapConcurrent } from '../../src/utils/mapConcurrent'

function safeId(value: unknown): number | undefined {
  const n = Number(value)
  return Number.isSafeInteger(n) && n > 0 ? n : undefined
}
export function shotFromPrmFile(fileName: string): string {
  const stem = fileName.split(/[/\\]/).pop()!.replace(/\.[^.]+$/, '')
  const prm = stem.search(/[_ .-]prm(?:[_ .-]|$)/i)
  return (prm >= 0 ? stem.slice(0, prm) : stem.replace(/[_ .-](?:v\d+|ver\d+|version\d+)(?:[_ .-].*)?$/i, '')).trim()
}
function shotKey(name: string): string {
  return name.toLocaleLowerCase('en-US').replace(/([_ -])0+(\d+)$/, '$1$2')
}
export function definitionToText(html: string): string {
  return convert(html, {
    wordwrap: false,
    selectors: [
      { selector: 'a', options: { ignoreHref: true } },
      { selector: 'img', format: 'briefImage' },
      { selector: 'script', format: 'skip' }, { selector: 'style', format: 'skip' },
    ],
    formatters: { briefImage: (elem, _walk, builder) => { builder.addInline('[Изображение в ТЗ' + (elem.attribs.alt ? ': ' + elem.attribs.alt : '') + ']') } },
  }).replace(/\\([>*#])/g, '$1').replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/^[ \t]*#{1,6}\s+/gm, '').replace(/\u00a0/g, ' ').trim().slice(0, 200000)
}
function validateRequest(raw: PrmBriefRequest): void {
  if (!raw || typeof raw.project !== 'string' || typeof raw.scene !== 'string' ||
      !raw.project.trim() || !raw.scene.trim() || [raw.project, raw.scene, ...(raw.episode ? [raw.episode] : [])].some(s => s === '.' || s === '..' || s.length > 256 || /[/\\\0]/.test(s)) ||
      (raw.episode !== undefined && typeof raw.episode !== 'string') ||
      !Array.isArray(raw.fileNames) || raw.fileNames.length > 10000 ||
      raw.fileNames.some(s => typeof s !== 'string' || s.length > 1024 || /[/\\\0]/.test(s))) {
    throw new Error('Некорректные параметры импорта ТЗ.')
  }
}
/** Fixed read-only queries, scoped to the chosen episode. One definition per shot, shared by versions. */
export async function importPrmBriefs(raw: PrmBriefRequest, connect: () => Promise<CerebroQuery> = connectToCerebro): Promise<PrmBriefResult> {
  validateRequest(raw)
  const importedAt = new Date().toISOString()
  const briefs: Record<string, CerebroBrief> = Object.create(null)
  const names = [...new Set(raw.fileNames)]
  for (const name of names) briefs[name] = { status: 'not-found', shot: shotFromPrmFile(name), text: '', importedAt }
  if (!names.length) return { briefs }
  try {
    const query = await connect()
    const episodePath = '/' + [raw.project, 'episodes', ...(raw.episode ? [raw.episode] : []), raw.scene].join('/')
    const episode = safeId((await query('select * from "getTaskID_byURL"(?)', episodePath))[0]?.[0])
    if (!episode) return { briefs }
    const tasks = await query('select * from "taskQuery_11"(array(select uid from "_task_list_00"(?::bigint,0)))', episode)
    const matched = new Map<number, string[]>()
    for (const fileName of names) {
      const shot = briefs[fileName].shot
      const exact = tasks.filter(t => typeof t[4] === 'string' && t[4].toLocaleLowerCase('en-US') === shot.toLocaleLowerCase('en-US'))
      const candidates = exact.length ? exact : tasks.filter(t => typeof t[4] === 'string' && shotKey(t[4]) === shotKey(shot))
      if (candidates.length > 1) { briefs[fileName].status = 'ambiguous'; continue }
      const task = candidates[0]
      const taskId = task && safeId(task[1])
      if (!taskId) continue
      const projectId = safeId(task[24])
      briefs[fileName] = { status: 'error', shot: String(task[4]), text: '', importedAt, taskId,
        ...(projectId ? { projectId } : {}), taskPath: episodePath + '/' + String(task[4]) }
      matched.set(taskId, [...(matched.get(taskId) ?? []), fileName])
    }
    const ids = [...matched.keys()]
    // Keep request/result size bounded for large episodes; the ordinary import needs only four requests.
    for (let offset = 0; offset < ids.length; offset += 200) {
      const batch = ids.slice(offset, offset + 200)
      const definitions = await query('select uid, "getTaskDefinitionId"(uid) from unnest(?::bigint[]) as p(uid)', batch)
      const definitionIds = [...new Set(definitions.map(d => safeId(d[1])).filter((id): id is number => !!id))]
      const messages = definitionIds.length ? await query('select * from "eventQuery_08"(?::bigint[])', definitionIds) : []
      for (const [rawTaskId, rawDefinitionId] of definitions) {
        const taskId = safeId(rawTaskId), definitionId = safeId(rawDefinitionId)
        if (!taskId) continue
        const message = definitionId ? messages.find(m => safeId(m[1]) === definitionId) : undefined
        // A known definition missing from the server response is an access/read failure, not an empty brief.
        const failed = !!definitionId && !message
        const text = message && typeof message[7] === 'string' ? definitionToText(message[7]) : ''
        for (const fileName of matched.get(taskId) ?? []) briefs[fileName] = {
          ...briefs[fileName], text, status: failed ? 'error' : text ? 'ready' : 'empty',
        }
      }
    }
    const hasErrors = Object.values(briefs).some(b => b.status === 'error')
    return { briefs, ...(hasErrors ? { warning: 'Некоторые ТЗ недоступны в Cerebro. ПРМ импортированы; повторите импорт ТЗ после проверки доступа.' } : {}) }
  } catch {
    for (const name of names) briefs[name] = { ...briefs[name], status: 'error', text: '' }
    return { briefs, warning: 'Не удалось загрузить ТЗ. ПРМ будут импортированы. Откройте Cerebro, войдите в аккаунт и проверьте подключение.' }
  }
}

/** Share one session, and keep simultaneous scene lookups bounded for a project import. */
export async function importPrmProjectBriefs(raw: PrmProjectBriefRequest, connect = connectToCerebro): Promise<PrmBriefResult[]> {
  if (!Array.isArray(raw?.scopes) || raw.scopes.length > 5000) throw new Error('Некорректные параметры импорта ТЗ.')
  const requests = raw.scopes.map(scope => ({ ...scope, project: raw.project }))
  requests.forEach(validateRequest)
  let session: Promise<CerebroQuery> | undefined
  return mapConcurrent(requests, 4, request => importPrmBriefs(request, () => session ??= connect()))
}
