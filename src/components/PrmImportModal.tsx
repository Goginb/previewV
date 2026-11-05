import React, { useState } from 'react'
import { useUiStore } from '../store/uiStore'
import { useCanvasStore } from '../store/canvasStore'
import { defaultVideoTileSizeForNew } from '../utils/tileSizing'
import { shouldGenerateProxiesForImport } from '../utils/proresImportPrompt'
import type { CanvasItem } from '../types'
import { StudioImportPathFields } from './StudioImportPathFields'
import type { CerebroBrief } from '../utils/cerebroBrief'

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
  
  const [pathReady, setPathReady] = useState(false)

  const handleImport = async () => {
    try {
      setIsScanning(true)
      setLoadingLabel('Поиск…')
      const api = window.electronAPI?.projectAPI
      if (!api || !pathReady) return

      const paths = await api.scanPrm({
        year: prmYear,
        project: prmProject,
        scene: prmScene,
        ...(prmEpisode ? { episode: prmEpisode } : {}),
        priorities: [],
        lastVersionOnly: importLastVersionOnly,
      })

      if (paths.length === 0) {
        alert('PRM файлы не найдены.')
        setIsScanning(false)
        return
      }

      setLoadingLabel('Загрузка ТЗ…')
      const fileNames = paths.map(p => p.split(/[/\\]/).pop() || '')
      let briefs: Record<string, CerebroBrief> = {}
      try {
        const result = await api.importPrmBriefs({
          project: prmProject, scene: prmScene,
          ...(prmEpisode ? { episode: prmEpisode } : {}),
          fileNames,
        })
        briefs = result.briefs
      } catch {
        // Briefs are optional: an IPC failure must not prevent media import.
        const importedAt = new Date().toISOString()
        for (const fileName of fileNames) {
          briefs[fileName] = { status: 'error', shot: fileName, text: '', importedAt }
        }
      }
      setLoadingLabel('Импорт…')
      const state = useCanvasStore.getState()
      const { viewport } = state
      const videoPaths = paths.filter((p) => /\.(mp4|webm|mov|mkv|avi|m4v|ogv)$/i.test(p))
      const generateProxy = await shouldGenerateProxiesForImport(videoPaths, state.currentProjectPath)
      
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

      const newItems: CanvasItem[] = []
      let i = 0

      for (const p of paths) {
        const isVid = /\.(mp4|webm|mov|mkv|avi|m4v|ogv)$/i.test(p)
        const fileName = p.split(/[/\\]/).pop() || 'Media'
        if (isVid) {
          const resolved = await api.resolveVideoSource(p, {
            projectPath: state.currentProjectPath,
            generateProxy,
          })
          const dim = defaultVideoTileSizeForNew()
          const dw = dim.width
          const dh = dim.height
          newItems.push({
            type: 'video',
            id: `tile-${Date.now()}-${i}`,
            srcUrl: resolved.srcUrl,
            fileName,
            ...(briefs[fileName] ? { cerebroBrief: briefs[fileName] } : {}),
            sourceFilePath: resolved.sourceFilePath,
            ...(resolved.proxyFilePath ? { proxyFilePath: resolved.proxyFilePath } : {}),
            ...(resolved.proxyForSourcePath ? { proxyForSourcePath: resolved.proxyForSourcePath } : {}),
            x: startX + i * (dw + 40),
            y: startY,
            width: dw,
            height: dh,
          })
        } else {
          try {
            const resolved = await api.resolveImageSource(p)
            newItems.push({
              type: 'image',
              id: `img-${Date.now()}-${i}`,
              srcUrl: resolved.srcUrl,
              storage: resolved.storage,
              sourceVideoId: '',
              fileName,
              ...(briefs[fileName] ? { cerebroBrief: briefs[fileName] } : {}),
              sourceFilePath: resolved.sourceFilePath,
              projectAssetPath: resolved.projectAssetPath,
              naturalWidth: resolved.naturalWidth,
              naturalHeight: resolved.naturalHeight,
              x: startX + i * (resolved.width + 40),
              y: startY,
              width: resolved.width,
              height: resolved.height,
            })
          } catch (err) {
            console.error('Failed to resolve image:', p, err)
          }
        }
        i++
      }

      state.addItems(newItems)
      state.setSelection(newItems.map((it) => it.id))
      setPrmModalOpen(false)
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
          disabled={isScanning} onReadyChange={setPathReady}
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
