import React, { useEffect, useRef, useState } from 'react'
import { releaseNotesSince, shouldShowReleaseNotice, type ReleaseNoticeInfo } from '../utils/releaseNotes'

function ReleaseHistory({ info, fromUpdate, onClose }: { info: ReleaseNoticeInfo; fromUpdate: boolean; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const previous = fromUpdate ? info.lastSeenVersion : null
  const [fullHistory, setFullHistory] = useState(false)
  const notes = releaseNotesSince(info.version, fullHistory ? null : previous)
  useEffect(() => {
    const element = dialog.current
    element?.showModal()
    return () => element?.close()
  }, [])

  return (
    <dialog ref={dialog} data-previewv-modal="true" data-whats-new aria-modal="true" aria-labelledby="whats-new-title"
      onCancel={event => { event.preventDefault(); onClose() }}
      className="m-auto w-[min(94vw,720px)] max-h-[85vh] overflow-hidden rounded-xl border p-0 text-themeText-200 shadow-2xl backdrop:bg-black/60"
      style={{ background: 'var(--menu-bg)', borderColor: 'var(--menu-border)' }}>
      <div className="flex max-h-[calc(85vh-2px)] flex-col">
        <header className="flex shrink-0 items-start justify-between gap-4 border-b border-[var(--theme-divider)] p-4">
          <div>
            <h2 id="whats-new-title" className="text-lg font-semibold text-themeText-100">Что нового в PreviewV {info.version}</h2>
            <p className="mt-1 text-sm text-themeText-400">
              {previous && !fullHistory ? 'Изменения после версии ' + previous :
                fromUpdate && !info.lastSeenVersion ? 'Прежняя версия неизвестна. Здесь собраны основные изменения, включая ранние версии.' : 'История изменений'}
            </p>
          </div>
          <button type="button" autoFocus onClick={onClose} className="shrink-0 rounded px-2 py-1 text-sm hover:bg-themeBg-hover">Закрыть</button>
        </header>
        <div className="min-h-0 overflow-y-auto px-4 py-3">
          {notes.length ? notes.map(note => (
            <section key={note.version} data-release-version={note.version} className="border-b border-[var(--theme-divider)] py-3 last:border-0">
              <h3 className="mb-1.5 text-sm font-semibold text-themeText-100">{note.version}</h3>
              <ul className="list-disc space-y-1 pl-5 text-sm leading-5">
                {note.changes.map(change => <li key={change}>{change}</li>)}
              </ul>
            </section>
          )) : <p className="py-3 text-sm">Для этой версии нет отдельных примечаний.</p>}
        </div>
        {previous && !fullHistory && (
          <footer className="shrink-0 border-t border-[var(--theme-divider)] px-4 py-3">
            <button type="button" onClick={() => setFullHistory(true)} className="rounded border border-[var(--menu-border)] px-3 py-1.5 text-sm hover:bg-themeBg-hover">Вся история</button>
          </footer>
        )}
      </div>
    </dialog>
  )
}

export const WhatsNew: React.FC = () => {
  const [info, setInfo] = useState<ReleaseNoticeInfo | null>(null)
  const [notice, setNotice] = useState(false)
  const [history, setHistory] = useState<'update' | 'all' | null>(null)
  useEffect(() => {
    let active = true
    window.electronAPI?.windowAPI?.getReleaseNoticeInfo().then(value => {
      if (!active) return
      setInfo(value)
      setNotice(shouldShowReleaseNotice(value))
    }).catch(() => {})
    const openHistory = () => setHistory('all')
    window.addEventListener('app-show-whats-new', openHistory)
    return () => { active = false; window.removeEventListener('app-show-whats-new', openHistory) }
  }, [])

  useEffect(() => {
    if (notice && !history) void window.electronAPI?.windowAPI?.acknowledgeReleaseNotice().catch(() => {})
  }, [notice, history])

  const dismiss = () => setNotice(false)

  if (!info) return null
  return <>
    {notice && !history && (
      <aside data-whats-new-notice aria-label="Новая версия PreviewV" className="fixed bottom-5 right-5 z-[5500] w-[min(25rem,calc(100vw-2.5rem))] rounded-xl border p-3 shadow-xl"
        style={{ background: 'var(--menu-bg)', borderColor: 'var(--menu-border)' }}>
        <p className="text-sm font-semibold text-themeText-100" role="status">PreviewV {info.version}: что нового</p>
        <ul className="mt-1.5 list-disc space-y-1 pl-4 text-xs leading-5 text-themeText-300">
          {releaseNotesSince(info.version, info.lastSeenVersion).slice(0, 1).flatMap(note =>
            note.changes.slice(0, 2).map(change => <li key={change}>{change}</li>))}
        </ul>
        <div className="mt-2 flex gap-2">
          <button type="button" className="rounded bg-indigo-600 px-3 py-1.5 text-sm text-white hover:bg-indigo-500" onClick={() => { dismiss(); setHistory('update') }}>Что нового</button>
          <button type="button" aria-label="Закрыть уведомление" className="rounded px-3 py-1.5 text-sm text-themeText-200 hover:bg-themeBg-hover" onClick={dismiss}>Закрыть</button>
        </div>
      </aside>
    )}
    {history && (
      <ReleaseHistory key={history} info={info} fromUpdate={history === 'update'} onClose={() => setHistory(null)} />
    )}
  </>
}
