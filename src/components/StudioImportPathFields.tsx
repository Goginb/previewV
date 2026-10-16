import React, { useEffect, useRef, useState } from 'react'
import { formatStudioImportPath, type StudioImportKind, type StudioImportLayout } from '../utils/studioImportPath'

interface Props {
  kind: StudioImportKind
  year: string; project: string; episode: string; scene: string
  setYear: (value: string) => void; setProject: (value: string) => void
  setEpisode: (value: string) => void; setScene: (value: string) => void
  disabled: boolean
  onReadyChange: (ready: boolean) => void
}
const NO_SCENES: string[] = []
const EMPTY: StudioImportLayout = { scenes: [], episodes: [] }
function PathField({ label, field, value, options, onChange, disabled, allowEmpty = false }: {
  label: string; field: string; value: string; options: string[]; onChange: (value: string) => void; disabled: boolean; allowEmpty?: boolean
}) {
  const className = 'min-w-0 rounded border border-[var(--menu-border)] bg-[var(--app-bg)] px-2 py-1.5 text-themeText-100 disabled:opacity-50'
  return <label className="min-w-0 flex flex-col gap-1 text-xs text-themeText-300">
    {label}
    {options.length ? <select data-studio-field={field} value={value} disabled={disabled} onChange={e => onChange(e.target.value)} className={className}>
      {allowEmpty && <option value="">Без серии</option>}
      {!options.includes(value) && !allowEmpty && <option value={value}>{value || 'Выберите…'}</option>}
      {options.map(option => <option key={option} value={option}>{option}</option>)}
    </select> : <input data-studio-field={field} value={value} disabled={disabled} onChange={e => onChange(e.target.value)} className={className} />}
  </label>
}
/** Films and series are detected from folders; the user never chooses a project type. */
export const StudioImportPathFields: React.FC<Props> = props => {
  const { kind, year, project, episode, scene, setYear, setProject, setEpisode, setScene, disabled, onReadyChange } = props
  const latest = useRef(props); latest.current = props
  const [years, setYears] = useState<string[]>([])
  const [projects, setProjects] = useState<string[]>([])
  const [result, setResult] = useState<{ key: string; layout: StudioImportLayout } | null>(null)
  const [error, setError] = useState('')
  const key = JSON.stringify([year, project])
  const loaded = result?.key === key
  const layout = loaded ? result.layout : EMPTY
  const scenes = episode ? layout.episodes.find(e => e.name === episode)?.scenes ?? NO_SCENES : layout.scenes
  const ready = !!year && !!project && loaded && scenes.includes(scene)

  useEffect(() => {
    let cancelled = false
    const api = window.electronAPI?.projectAPI
    const getter = kind === 'dailies' ? api?.getDailiesYears : api?.getPrmYears
    getter?.().then(values => {
      if (cancelled) return
      setYears(values)
      if (values.length && !values.includes(latest.current.year)) setYear(values[0])
    }).catch(() => {})
    return () => { cancelled = true }
  }, [kind, setYear])
  useEffect(() => {
    let cancelled = false
    setProjects([])
    const api = window.electronAPI?.projectAPI
    const getter = kind === 'dailies' ? api?.getDailiesProjects : api?.getPrmProjects
    if (year) getter?.(year).then(values => {
      if (cancelled) return
      setProjects(values)
      if (values.length && !values.includes(latest.current.project)) setProject(values[0])
    }).catch(() => {})
    return () => { cancelled = true }
  }, [year, kind, setProject])
  useEffect(() => {
    let cancelled = false
    setError('')
    if (!year || !project) return
    window.electronAPI?.projectAPI.getStudioImportLayout(year, project).then(layout => {
      if (cancelled) return
      const current = latest.current
      const chosen = layout.episodes.find(e => e.name === current.episode) ??
        layout.episodes.find(e => e.name === current.scene) // migrate the old ep_15 scene preference
      const nextEpisode = chosen?.name ?? (layout.scenes.length ? '' : layout.episodes[0]?.name ?? '')
      setEpisode(nextEpisode)
      const sceneOptions = nextEpisode ? layout.episodes.find(e => e.name === nextEpisode)!.scenes : layout.scenes
      if (!sceneOptions.includes(current.scene)) setScene(sceneOptions[0] ?? '')
      setResult({ key, layout })
    }).catch(() => {
      if (!cancelled) { setResult(null); setError('Не удалось прочитать папки проекта. Проверьте доступ к Z:.') }
    })
    return () => { cancelled = true }
  }, [year, project, key, setEpisode, setScene])
  useEffect(() => {
    if (loaded && !scenes.includes(scene) && scene !== (scenes[0] ?? '')) setScene(scenes[0] ?? '')
  }, [loaded, episode, scenes, scene, setScene])
  useEffect(() => { onReadyChange(ready) }, [ready, onReadyChange])

  return <section className="mb-4 space-y-3" data-studio-import-path={kind}>
    <h3 className="text-sm border-b border-[var(--theme-divider)] pb-1 font-semibold text-themeText-200">Путь</h3>
    <div className={'grid gap-3 ' + (layout.episodes.length ? 'grid-cols-2' : 'grid-cols-3')}>
      <PathField label="Год (Year)" field="year" value={year} options={years} onChange={setYear} disabled={disabled} />
      <PathField label="Проект (Project)" field="project" value={project} options={projects} onChange={setProject} disabled={disabled} />
      {layout.episodes.length > 0 && <PathField label="Серия (Episode)" field="episode" value={episode} options={layout.episodes.map(e => e.name)} onChange={setEpisode} disabled={disabled} allowEmpty={layout.scenes.length > 0} />}
      <PathField label="Сцена (Scene)" field="scene" value={scene} options={scenes} onChange={setScene} disabled={disabled || !loaded || !scenes.length} />
    </div>
    <div data-studio-path-preview className="text-[10px] text-themeText-400 font-mono mt-1 break-all">
      {formatStudioImportPath({ year: year || 'Год', project: project || 'Проект', ...(loaded && episode ? { episode } : {}), scene: scene || 'Сцена' }, kind)}
    </div>
    {error ? <p role="alert" className="text-xs text-red-400">{error}</p> : !loaded ? <p className="text-xs text-themeText-400">Проверка папок…</p> :
      !layout.scenes.length && !layout.episodes.length ? <p className="text-xs text-themeText-400">В проекте пока нет сцен с папками дейлизов или ПРМ.</p> : null}
  </section>
}
