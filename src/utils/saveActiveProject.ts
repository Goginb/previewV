import { useCanvasStore } from '../store/canvasStore'
import { flushImageAnnotations } from './flushImageAnnotations'

let pending: Promise<boolean> | undefined

export async function waitForProjectSave() { await pending?.catch(() => false) }

/** Manual save and montage close share the writer, including the first Save As dialog. */
export function saveActiveProject(force = false): Promise<boolean> {
  if (pending) {
    window.dispatchEvent(new Event('previewv-flush-montage'))
    return pending
  }
  const generation = useCanvasStore.getState().projectGeneration
  async function save() {
    const api = window.electronAPI?.projectAPI
    if (!api) throw Error('Сохранение доступно в приложении PreviewV.')
    for (;;) {
      flushImageAnnotations()
      window.dispatchEvent(new Event('previewv-flush-montage'))
      const before = useCanvasStore.getState()
      if (before.projectGeneration !== generation) return false
      if (!before.isDirty && !force) return true
      force = false
      const data = before.getProjectDataForSave()
      const result = await api.saveProject({projectData:data,path:before.currentProjectPath})
      if (!result) return false
      const now = useCanvasStore.getState()
      if (now.projectGeneration !== generation || now.currentProjectPath !== before.currentProjectPath) return false
      if (now.items === before.items && now.sceneEdits === data.sceneEdits &&
          now.viewport === before.viewport && now.canvasLocked === before.canvasLocked) {
        now.syncSavedProjectState(result.project,result.path)
        return true
      }
      // Keep edits made while a slow disk or Save As dialog was open.
      useCanvasStore.setState({ currentProjectPath:result.path, isDirty:true })
    }
  }
  pending = save().finally(() => {pending=undefined})
  return pending
}
