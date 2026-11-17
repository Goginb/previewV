import React, { useEffect, useRef, useState } from 'react'
import { formatStudioImportPath, formatStudioProjectPath, parsePrmStudioPath, selectPrmStudioPath, type PrmStudioPath, type StudioImportKind, type StudioImportLayout } from '../utils/studioImportPath'

interface Props {
  kind: StudioImportKind
  year: string; project: string; episode: string; scene: string
  setYear: (value: string) => void; setProject: (value: string) => void
  setEpisode: (value: string) => void; setScene: (value: string) => void
  disabled: boolean
  wholeProject?: boolean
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
  const { kind, year, project, episode, scene, setYear, setProject, setEpisode, setScene, disabled, onReadyChange, wholeProject = false } = props
  const latest = useRef(props); latest.current = props
  const [years, setYears] = useState<string[]>([])
  const [projects, setProjects] = useState<string[]>([])
  const [result, setResult] = useState<{ key: string; layout: StudioImportLayout } | null>(null)
  const [error, setError] = useState('')
  const [yearError, setYearError] = useState('')
  const [projectError, setProjectError] = useState('')
  const listError = yearError || projectError
  const [pathInput, setPathInput] = useState('')
  const [pathError, setPathError] = useState('')
  const [refresh, setRefresh] = useState(0)
  const requestedPath = useRef<PrmStudioPath | null>(null)
  const key = JSON.stringify([year, project, refresh])
  const loaded = result?.key === key
  const layout = loaded ? result.layout : EMPTY
  const scenes = episode ? layout.episodes.find(e => e.name === episode)?.scenes ?? NO_SCENES : layout.scenes
  const scopeCount = layout.scenes.length + layout.episodes.reduce((total, e) => total + e.scenes.length, 0)
  const ready = !!year && !!project && loaded && !pathError && (wholeProject ? scopeCount > 0 : scenes.includes(scene))
  const pathLocation = { year: year || 'Год', project: project || 'Проект' }

  function clearPathRequest() {
    requestedPath.current = null
    setPathError('')
  }
  function applyPath() {
    const parsed = parsePrmStudioPath(pathInput)
    if (!parsed) {
      setPathError('Укажите путь к проекту или сцене на диске Z:.')
      return
    }
    requestedPath.current = parsed
    setPathError('')
    setYear(parsed.year)
    setProject(parsed.project)
    setRefresh(value => value + 1)
  }

  useEffect(() => {
    let cancelled = false
    const api = window.electronAPI?.projectAPI
    const getter = kind === 'dailies' ? api?.getDailiesYears : api?.getPrmYears
    getter?.().then(values => {
      if (cancelled) return
      setYears(values)
      if (!requestedPath.current && values.length && !values.includes(latest.current.year)) setYear(values[0])
      setYearError(values.length ? '' : 'Не найдены папки годов. Проверьте подключение диска Z:.')
    }).catch(() => {
      if (!cancelled) setYearError('Не удалось прочитать список годов на Z:.')
    })
    return () => { cancelled = true }
  }, [kind, setYear, refresh])
  useEffect(() => {
    let cancelled = false
    setProjects([])
    const api = window.electronAPI?.projectAPI
    const getter = kind === 'dailies' ? api?.getDailiesProjects : api?.getPrmProjects
    if (year) getter?.(year).then(values => {
      if (cancelled) return
      setProjects(values)
      setProjectError(values.length ? '' : 'В выбранном году не найдены папки проектов.')
      if (!requestedPath.current && values.length && !values.includes(latest.current.project)) setProject(values[0])
    }).catch(() => {
      if (!cancelled) setProjectError('Не удалось прочитать список проектов. Проверьте доступ к Z:.')
    })
    return () => { cancelled = true }
  }, [year, kind, setProject, refresh])
  useEffect(() => {
    let cancelled = false
    setError('')
    if (!year || !project) return
    window.electronAPI?.projectAPI.getStudioImportLayout(year, project, kind).then(layout => {
      if (cancelled) return
      const request = requestedPath.current
      if (request && request.year === year && request.project === project) {
        if (wholeProject) {
          setPathError('')
          setResult({ key, layout })
          return
        }
        const target = selectPrmStudioPath(request, layout)
        if (target) {
          setPathError('')
          setEpisode(target.episode)
          setScene(target.scene)
        } else {
          setPathError('По этому пути не найдена сцена с папкой _prm.')
          setEpisode('')
          setScene('')
        }
        setResult({ key, layout })
        return
      }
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
  }, [year, project, key, kind, wholeProject, setEpisode, setScene])
  useEffect(() => {
    if (!wholeProject && loaded && !pathError && !scenes.includes(scene) && scene !== (scenes[0] ?? '')) setScene(scenes[0] ?? '')
  }, [loaded, episode, scenes, scene, pathError, setScene, wholeProject])
  useEffect(() => { onReadyChange(ready) }, [ready, onReadyChange])

  return <section className="mb-4 space-y-3" data-studio-import-path={kind}>
    <h3 className="text-sm border-b border-[var(--theme-divider)] pb-1 font-semibold text-themeText-200">Путь</h3>
    <div className={'grid gap-3 ' + (wholeProject || layout.episodes.length ? 'grid-cols-2' : 'grid-cols-3')}>
      <PathField label="Год (Year)" field="year" value={year} options={years} onChange={value => { clearPathRequest(); setYear(value) }} disabled={disabled} />
      <PathField label="Проект (Project)" field="project" value={project} options={projects} onChange={value => { clearPathRequest(); setProject(value) }} disabled={disabled} />
      {!wholeProject && layout.episodes.length > 0 && <PathField label="Серия (Episode)" field="episode" value={episode} options={layout.episodes.map(e => e.name)} onChange={value => { clearPathRequest(); setEpisode(value) }} disabled={disabled} allowEmpty={layout.scenes.length > 0} />}
      {!wholeProject && <PathField label="Сцена (Scene)" field="scene" value={scene} options={scenes} onChange={value => { clearPathRequest(); setScene(value) }} disabled={disabled || !loaded || !scenes.length} />}
    </div>
    <div data-studio-path-preview className="text-[10px] text-themeText-400 font-mono mt-1 break-all">
      {wholeProject ? formatStudioProjectPath(pathLocation) :
        formatStudioImportPath({ ...pathLocation, ...(loaded && episode ? { episode } : {}), scene: scene || 'Сцена' }, kind)}
    </div>
    {wholeProject && loaded && scopeCount > 0 && (
      <p className="text-xs text-themeText-400" data-prm-project-scope>Папок _prm по сценам: {scopeCount}</p>
    )}
    {kind === 'prm' && (
      <details className="text-xs text-themeText-300">
        <summary className="cursor-pointer">Вставить путь с Z:</summary>
        <div className="mt-2 flex gap-2">
          <input data-prm-studio-path aria-label="Путь к проекту или сцене" type="text" value={pathInput} disabled={disabled}
            placeholder={'Z:\\_Projects\\2025\\Проект'}
            onChange={event => setPathInput(event.target.value)}
            onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); applyPath() } }}
            className="min-w-0 flex-1 rounded border border-[var(--menu-border)] bg-[var(--app-bg)] px-2 py-1.5" />
          <button data-prm-apply-path type="button" onClick={applyPath} disabled={disabled || !pathInput.trim()} className="shrink-0 rounded px-2 hover:bg-themeBg-hover disabled:opacity-50">Найти</button>
        </div>
      </details>
    )}
    {listError && <p role="status" className="text-xs text-themeText-400">{listError} <button type="button" disabled={disabled} className="underline" onClick={() => setRefresh(value => value + 1)}>Обновить список</button></p>}
    {pathError || error ? <p role="alert" className="text-xs text-red-400">{pathError || error}</p> : !loaded ? <p className="text-xs text-themeText-400">Проверка папок…</p> :
      !layout.scenes.length && !layout.episodes.length ? <p className="text-xs text-themeText-400">В проекте пока нет сцен с папкой {kind === 'prm' ? '_prm' : '_dailies'}.</p> : null}
  </section>
}
