import React, { useState } from 'react'
import { useUiStore } from '../store/uiStore'
import { useCanvasStore } from '../store/canvasStore'
import { defaultVideoTileSizeForNew } from '../utils/tileSizing'
import { shouldGenerateProxiesForImport } from '../utils/proresImportPrompt'
import type { CanvasItem } from '../types'
import { StudioImportPathFields } from './StudioImportPathFields'
import type { CerebroBrief, PrmBriefResult } from '../utils/cerebroBrief'
import { isVideoFilePath } from '../utils/mediaFileExtensions'
import { mapConcurrent } from '../utils/mapConcurrent'

export const PrmImportModal: React.FC = () => {
  const {
    prmYear,
    prmProject,
    prmEpisode,
    prmScene,
    setPrmYear,
    setPrmProject,
    setPrmEpisode,
    setPrmScene,
    setPrmModalOpen,
  } = useUiStore()

  const [isScanning, setIsScanning] = useState(false)
  const [loadingLabel, setLoadingLabel] = useState('Поиск…')
  const [importLastVersionOnly, setImportLastVersionOnly] = useState(true)
  const [wholeProject, setWholeProject] = useState(false)
  
  const [pathReady, setPathReady] = useState(false)

  const handleImport = async () => {
    try {
      setIsScanning(true)
      setLoadingLabel('Поиск…')
      const api = window.electronAPI?.projectAPI
      if (!api || !pathReady) return

      const scope = { year: prmYear, project: prmProject, lastVersionOnly: importLastVersionOnly }
      const episode = prmEpisode || undefined
      const groups = wholeProject ? await api.scanPrmProject(scope) : [{
        scene: prmScene,
        episode,
        paths: await api.scanPrm({ ...scope, scene: prmScene, episode, priorities: [] }),
      }]

      const paths = groups.flatMap(group => group.paths)
      if (!paths.length) {
        alert(wholeProject ? 'В папках _prm выбранного проекта нет медиафайлов.' : 'PRM файлы не найдены.')
        return
      }

      setLoadingLabel('Загрузка ТЗ…')
      const fileNameOf = (filePath: string) => filePath.split(/[/\\]/).pop() || 'Media'
      const requests = groups.map(group => ({
        scene: group.scene,
        ...(group.episode ? { episode: group.episode } : {}),
        fileNames: group.paths.map(fileNameOf),
      }))
      let results: PrmBriefResult[] = []
      try {
        results = wholeProject
          ? await api.importPrmProjectBriefs({ project: prmProject, scopes: requests })
          : [await api.importPrmBriefs({ project: prmProject, ...requests[0] })]
      } catch {
        // Media still imports if Cerebro is unavailable.
      }
      const importedAt = new Date().toISOString()
      const files = groups.flatMap((group, index) => group.paths.map((path, fileIndex) => {
        const name = requests[index].fileNames[fileIndex]
        const brief: CerebroBrief = results[index]?.briefs[name] ?? { status: 'error', shot: name, text: '', importedAt }
        return { path, name, brief }
      }))
      setLoadingLabel('Импорт…')
      const state = useCanvasStore.getState()
      const { viewport } = state
      const videoPaths = paths.filter(isVideoFilePath)
      const generateProxy = await shouldGenerateProxiesForImport(videoPaths, state.currentProjectPath, wholeProject)
      
      // Place new items below existing content, or at screen center if canvas is empty
      const ROW_GAP = 40
      let startX: number
      let startY: number

      if (state.items.length > 0) {
        let minX = Infinity
        let maxY = -Infinity
        for (const it of state.items) {
          minX = Math.min(minX, it.x)
          maxY = Math.max(maxY, it.y + it.height)
        }
        startX = minX
        startY = maxY + ROW_GAP
      } else {
        const cx = (-viewport.x + window.innerWidth / 2) / viewport.scale
        const cy = (-viewport.y + window.innerHeight / 2) / viewport.scale
        startX = cx
        startY = cy
      }

      let processed = 0
      const resolvedItems = await mapConcurrent(files, wholeProject && !generateProxy ? 4 : 1, async (file, index): Promise<CanvasItem | null> => {
        const { path, name: fileName, brief: cerebroBrief } = file
        try {
          if (isVideoFilePath(path)) {
            const resolved = await api.resolveVideoSource(path, {
              projectPath: state.currentProjectPath,
              generateProxy,
            })
            return {
              type: 'video',
              id: `tile-${Date.now()}-${index}`,
              srcUrl: resolved.srcUrl,
              fileName,
              cerebroBrief,
              sourceFilePath: resolved.sourceFilePath,
              ...(resolved.proxyFilePath ? { proxyFilePath: resolved.proxyFilePath } : {}),
              ...(resolved.proxyForSourcePath ? { proxyForSourcePath: resolved.proxyForSourcePath } : {}),
              x: 0, y: 0, ...defaultVideoTileSizeForNew(),
            }
          }
          const resolved = await api.resolveImageSource(path)
          return {
            type: 'image',
            id: `img-${Date.now()}-${index}`,
            srcUrl: resolved.srcUrl,
            storage: resolved.storage,
            sourceVideoId: '',
            fileName,
            cerebroBrief,
            sourceFilePath: resolved.sourceFilePath,
            projectAssetPath: resolved.projectAssetPath,
            naturalWidth: resolved.naturalWidth,
            naturalHeight: resolved.naturalHeight,
            x: 0, y: 0, width: resolved.width, height: resolved.height,
          }
        } catch (err) {
          console.error('Failed to resolve PRM media:', path, err)
          return null
        } finally {
          processed++
          if (wholeProject) setLoadingLabel(`Импорт… ${processed}/${files.length}`)
        }
      })

      const newItems = resolvedItems.filter((item): item is CanvasItem => item !== null)
      let x = startX, y = startY, rowHeight = 0
      newItems.forEach((item, index) => {
        if (wholeProject && index > 0 && index % 8 === 0) {
          x = startX
          y += rowHeight + ROW_GAP
          rowHeight = 0
        }
        item.x = x
        item.y = y
        x += item.width + ROW_GAP
        rowHeight = Math.max(rowHeight, item.height)
      })

      if (newItems.length) {
        state.addItems(newItems)
        state.setSelection(newItems.map((it) => it.id))
        setPrmModalOpen(false)
      }
      const skipped = files.length - newItems.length
      if (skipped) alert(`Импортировано: ${newItems.length} из ${files.length}. Не удалось открыть файлов: ${skipped}.`)
    } catch (err: any) {
      alert(err?.message || String(err))
    } finally {
      setIsScanning(false)
    }
  }

  return (
    <div
      className="fixed inset-0 z-[6000] flex items-center justify-center p-4"
      style={{ background: 'rgba(0,0,0,0.65)' }}
      role="dialog"
      aria-modal="true"
    >
      <div
        className="w-[min(92vw,500px)] max-h-[85vh] overflow-y-auto rounded-xl border p-4 shadow-2xl"
        style={{ background: 'var(--menu-bg)', borderColor: 'var(--menu-border)', boxShadow: 'var(--menu-shadow)' }}
      >
        <div className="flex items-center justify-between mb-4">
          <h2 className="text-lg font-semibold text-themeText-100">Import PRM</h2>
          <button
            type="button"
            className="rounded px-2 py-1 text-sm text-themeText-200 hover:bg-themeBg-hover"
            disabled={isScanning}
            onClick={() => setPrmModalOpen(false)}
          >
            Close
          </button>
        </div>

        <StudioImportPathFields kind="prm"
          year={prmYear} project={prmProject} episode={prmEpisode} scene={prmScene}
          setYear={setPrmYear} setProject={setPrmProject} setEpisode={setPrmEpisode} setScene={setPrmScene}
          wholeProject={wholeProject} disabled={isScanning} onReadyChange={setPathReady}
        />

        <section className="mb-4 space-y-2">
          <label className="inline-flex items-center gap-2 text-xs text-themeText-200 select-none">
            <input
              disabled={isScanning}
              type="checkbox"
              checked={importLastVersionOnly}
              onChange={(e) => setImportLastVersionOnly(e.target.checked)}
              className="h-4 w-4 rounded border-[var(--menu-border)] bg-[var(--app-bg)] accent-teal-500"
            />
            Только последние версии ПРМ
          </label>
          <p className="text-[11px] text-themeText-400 leading-tight">
            Когда включено, импортируется последняя версия каждого ролика. Снимите флажок, чтобы импортировать все версии.
          </p>
          <label className="flex items-center gap-2 pt-1 text-xs text-themeText-200 select-none">
            <input data-prm-whole-project
              disabled={isScanning}
              type="checkbox"
              checked={wholeProject}
              onChange={e => setWholeProject(e.target.checked)}
              className="h-4 w-4 rounded border-[var(--menu-border)] bg-[var(--app-bg)] accent-teal-500"
            />
            Весь проект
          </label>
          <p className="text-[11px] leading-tight text-themeText-400">
            Собрать ПРМ из всех сцен и серий проекта.
          </p>
        </section>

        <p data-prm-auto-briefs className="mb-4 text-xs text-themeText-400">
          ТЗ из Cerebro загружается автоматически, если доступно. Просмотр — Shift + наведение на плитку.
        </p>

        <div className="flex justify-end gap-2 pt-2 border-t border-[var(--theme-divider)]">
          <button
            type="button"
            className="px-4 py-1.5 rounded border border-[var(--menu-border)] text-themeText-200 hover:bg-themeBg-hover disabled:opacity-50"
            disabled={isScanning}
            onClick={() => setPrmModalOpen(false)}
          >
            Отмена
          </button>
          <button
            type="button"
            className="px-4 py-1.5 rounded bg-indigo-600 text-white hover:bg-indigo-500 disabled:opacity-50 font-medium"
            onClick={handleImport}
            disabled={isScanning || !pathReady}
          >
            {isScanning ? loadingLabel : 'Импортировать'}
          </button>
        </div>
      </div>
    </div>
  )
}
