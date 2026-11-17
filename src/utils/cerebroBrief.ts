/** Cached text only: never store Cerebro credentials in a project. */
export interface CerebroBrief {
  status: 'ready' | 'empty' | 'not-found' | 'ambiguous' | 'error'
  shot: string
  text: string
  importedAt: string
  taskId?: number
  projectId?: number
  taskPath?: string
}
export interface PrmBriefRequest { project: string; episode?: string; scene: string; fileNames: string[] }
export interface PrmBriefResult { briefs: Record<string, CerebroBrief>; warning?: string }
export interface PrmProjectBriefRequest {
  project: string
  scopes: Array<Omit<PrmBriefRequest, 'project'>>
}

export function validateCerebroBrief(value: unknown): CerebroBrief | undefined {
  if (!value || typeof value !== 'object') return undefined
  const v = value as Record<string, unknown>
  if (!['ready', 'empty', 'not-found', 'ambiguous', 'error'].includes(String(v.status)) ||
      typeof v.shot !== 'string' || typeof v.text !== 'string' || typeof v.importedAt !== 'string' ||
      v.text.length > 200000 || v.shot.length > 512) return undefined
  const id = (n: unknown) => typeof n === 'number' && Number.isSafeInteger(n) && n > 0
  return {
    status: v.status as CerebroBrief['status'], shot: v.shot, text: v.text, importedAt: v.importedAt,
    ...(id(v.taskId) ? { taskId: v.taskId as number } : {}),
    ...(id(v.projectId) ? { projectId: v.projectId as number } : {}),
    ...(typeof v.taskPath === 'string' && v.taskPath.startsWith('/') && v.taskPath.length <= 4096 ? { taskPath: v.taskPath } : {}),
  }
}
export function briefDisplayText(brief: CerebroBrief): string {
  switch (brief.status) {
    case 'ready': return brief.text
    case 'empty': return 'В Cerebro нет ТЗ для этой задачи.'
    case 'not-found': return 'Задача этого шота в Cerebro не найдена.'
    case 'ambiguous': return 'В Cerebro найдено несколько задач этого шота. ТЗ не загружено.'
    case 'error': return 'Не удалось загрузить ТЗ из Cerebro. Повторите импорт с открытым Cerebro.'
  }
}
export function cerebroBriefUrl(brief: CerebroBrief): string | undefined {
  if (!brief.taskPath || !brief.taskId || !brief.projectId) return undefined
  return 'cerebro:' + brief.taskPath.split('/').map(encodeURIComponent).join('/') + '?tid=' + brief.taskId + '&pid=' + brief.projectId
}
