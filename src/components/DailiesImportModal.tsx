import React, { useState } from 'react'
import { useUiStore } from '../store/uiStore'
import { useCanvasStore } from '../store/canvasStore'
import { defaultVideoTileSizeForNew } from '../utils/tileSizing'
import { shouldGenerateProxiesForImport } from '../utils/proresImportPrompt'
import type { CanvasItem } from '../types'
import { StudioImportPathFields } from './StudioImportPathFields'

export const DailiesImportModal: React.FC = () => {
  const {
    dailiesYear,
    dailiesProject,
    dailiesEpisode,
    dailiesScene,
    dailiesPriorities,
    setDailiesYear,
    setDailiesProject,
    setDailiesEpisode,
    setDailiesScene,
    setDailiesPriorities,
    setDailiesModalOpen,
  } = useUiStore()

  const [isScanning, setIsScanning] = useState(false)
  const [importLastVersionOnly, setImportLastVersionOnly] = useState(true)
  
  const [pathReady, setPathReady] = useState(false)

  const handleImport = async () => {
    try {
      setIsScanning(true)
      const api = window.electronAPI?.projectAPI
      if (!api || !pathReady) return

      const paths = await api.scanDailies({
        year: dailiesYear,
        project: dailiesProject,
        scene: dailiesScene,
        ...(dailiesEpisode ? { episode: dailiesEpisode } : {}),
        priorities: dailiesPriorities,
        lastVersionOnly: importLastVersionOnly,
      })

      if (paths.length === 0) {
        alert('По заданным критериям дейлизы не найдены.')
        setIsScanning(false)
        return
      }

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
      setDailiesModalOpen(false)
    } catch (err: any) {
      alert(err?.message || String(err))
    } finally {
      setIsScanning(false)
    }
  }

  const handlePriorityChange = (index: number, val: string) => {
    const nextArr = [...dailiesPriorities]
    nextArr[index] = val
    setDailiesPriorities(nextArr)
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
          <h2 className="text-lg font-semibold text-themeText-100">Import Dailies</h2>
          <button
            type="button"
            className="rounded px-2 py-1 text-sm text-themeText-200 hover:bg-themeBg-hover"
            onClick={() => setDailiesModalOpen(false)}
          >
            Close
          </button>
        </div>

        <StudioImportPathFields kind="dailies"
          year={dailiesYear} project={dailiesProject} episode={dailiesEpisode} scene={dailiesScene}
          setYear={setDailiesYear} setProject={setDailiesProject} setEpisode={setDailiesEpisode} setScene={setDailiesScene}
          disabled={isScanning} onReadyChange={setPathReady}
        />

        <section className="mb-4 space-y-2">
          <h3 className="text-sm border-b border-[var(--theme-divider)] pb-1 font-semibold text-themeText-200">Приоритеты имен (через запятую)</h3>
          {[0, 1, 2, 3, 4].map((i) => (
            <div key={i} className="flex items-center gap-2">
              <span className="text-xs text-themeText-400 w-4">{i + 1}.</span>
              <input
                type="text"
                value={dailiesPriorities[i] || ''}
                onChange={(e) => handlePriorityChange(i, e.target.value)}
                placeholder={i === 0 ? "Например: comp" : i === 1 ? "Например: cln, clnp" : ""}
                className="flex-1 rounded border border-[var(--menu-border)] bg-[var(--app-bg)] px-2 py-1 text-sm text-themeText-100 focus:outline-none focus:border-indigo-500"
              />
            </div>
          ))}
          <p className="text-[11px] text-themeText-400 mt-2 leading-tight">
            Скрипт зайдёт в папку каждой сцены и отфильтрует файлы по этим совпадениям (от 1 до 5). По умолчанию импортируется последняя версия из самого высокого найденного приоритета. Снимите флажок ниже, чтобы импортировать все версии.
          </p>
          <label className="mt-2 inline-flex items-center gap-2 text-xs text-themeText-200 select-none">
            <input
              type="checkbox"
              checked={importLastVersionOnly}
              onChange={(e) => setImportLastVersionOnly(e.target.checked)}
              className="h-4 w-4 rounded border-[var(--menu-border)] bg-[var(--app-bg)] accent-indigo-500"
            />
            Import last version only
          </label>
          <p className="text-[11px] text-themeText-400 leading-tight">
            Когда включено, импортируется только последняя версия из этого приоритета.
          </p>
        </section>

        <div className="mt-5 flex justify-end gap-2 pt-2 border-t border-[var(--theme-divider)]">
          <button
            type="button"
            className="px-4 py-1.5 rounded border border-[var(--menu-border)] text-themeText-200 hover:bg-themeBg-hover disabled:opacity-50"
            onClick={() => setDailiesModalOpen(false)}
            disabled={isScanning}
          >
            Отмена
          </button>
          <button
            type="button"
            className="px-4 py-1.5 rounded bg-indigo-600 text-white hover:bg-indigo-500 disabled:opacity-50 font-medium"
            onClick={handleImport}
            disabled={isScanning || !pathReady}
          >
            {isScanning ? 'Поиск...' : 'Импортировать'}
          </button>
        </div>
      </div>
    </div>
  )
}
