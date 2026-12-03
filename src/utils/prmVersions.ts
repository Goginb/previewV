const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })

export function versionedStem(stem: string): { key: string; versions: number[] } {
  const versions: number[] = []
  const key = stem.replace(/(^|[_. -])(?:version|ver|v)[_. -]?(\d+)(?=$|[_. -])/gi, (_match, separator: string, digits: string) => {
    versions.push(Number(digits))
    return separator
  }).replace(/[_. -]+/g, '_').replace(/^_|_$/g, '').toLowerCase()
  return { key, versions }
}

export function identifyVersion(filePath: string): { key: string; versions: number[] } {
  const parts = filePath.replace(/\\/g, '/').split('/')
  const versions: number[] = []
  const normalized = parts.map((part, index) => {
    const dot = index === parts.length - 1 ? part.lastIndexOf('.') : -1
    const extension = dot > 0 ? part.slice(dot).toLowerCase() : ''
    const stem = dot > 0 ? part.slice(0, dot) : part
    const component = versionedStem(stem)
    versions.push(...(component.versions.length ? component.versions : [0]))
    return component.key + extension
  })
  return { key: normalized.join('/'), versions }
}

export function compareVersions(a: number[], b: number[]): number {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const delta = (a[i] ?? 0) - (b[i] ?? 0)
    if (delta) return delta
  }
  return 0
}

/** Different shots, named variants, formats and non-versioned folders remain separate. */
export function selectLatestPrmVersions(paths: string[]): string[] {
  const latest = new Map<string, { path: string; versions: number[] }>()
  for (const filePath of paths) {
    const { key, versions } = identifyVersion(filePath)
    const previous = latest.get(key)
    const comparison = previous ? compareVersions(versions, previous.versions) : 1
    if (!previous || comparison > 0 || (comparison === 0 && collator.compare(filePath, previous.path) > 0)) {
      latest.set(key, { path: filePath, versions })
    }
  }
  return [...latest.values()].map(entry => entry.path).sort(collator.compare)
}
