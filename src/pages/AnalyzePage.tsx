import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ArrowLeft, ArrowUp, ChevronRight, File, Folder, FolderOpen, HardDrive, RefreshCw, Search, X } from 'lucide-react'
import { cancelScan, chooseDirectory, errorText, formatBytes, query, reveal, type Analysis, type Entry } from '../api'
import { useI18n } from '../i18n'
import { Empty, Page, Spinner } from '../ui'

type ScanPath = string | undefined
type ScanMode = 'push' | 'back' | 'refresh'
type AnalyzeResult = Analysis & { large_files?: { name: string; path: string; size: number }[]; total_files?: number }
type Filter = 'all' | 'folders' | 'files'
type Sort = 'size' | 'name'
const cached = new Map<ScanPath, AnalyzeResult>()
const MAX_CACHE = 8
const PAGE_SIZE = 100
let cacheRevision = 0
let currentTarget: ScanPath
let trail: ScanPath[] = []
let pending: Promise<void> | null = null

function saveCache(path: ScanPath, data: AnalyzeResult) {
  cached.delete(path)
  cached.set(path, data)
  if (cached.size > MAX_CACHE) cached.delete(cached.keys().next().value)
}

function parentPath(path: string): ScanPath {
  if (path === '/') return undefined
  const clean = path.replace(/\/+$/, '')
  return clean.slice(0, clean.lastIndexOf('/')) || '/'
}

function crumbs(path?: string): { label: string; path: ScanPath }[] {
  if (!path) return []
  const nodes = [{ label: '/', path: '/' }]
  let accumulated = ''
  for (const part of path.split('/').filter(Boolean)) {
    accumulated += '/' + part
    nodes.push({ label: part, path: accumulated })
  }
  return nodes
}

export function AnalyzePage({ revision }: { revision: number }) {
  const { t } = useI18n()
  const [target, setTarget] = useState<ScanPath>(currentTarget)
  const [data, setData] = useState<AnalyzeResult | null>(() => cacheRevision === revision ? cached.get(currentTarget) ?? null : null)
  const [history, setHistory] = useState<ScanPath[]>(trail)
  const [pathInput, setPathInput] = useState(currentTarget ?? '')
  const [loading, setLoading] = useState(false)
  const [canceling, setCanceling] = useState(false)
  const [choosing, setChoosing] = useState(false)
  const [canceled, setCanceled] = useState(false)
  const [error, setError] = useState<{ message: string; mode: ScanMode } | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [search, setSearch] = useState('')
  const [view, setView] = useState<'entries' | 'large'>('entries')
  const [filter, setFilter] = useState<Filter>('all')
  const [sort, setSort] = useState<Sort>('size')
  const [page, setPage] = useState(0)
  const filters = useRef<HTMLDivElement>(null)
  const active = useRef(false)
  const reqId = useRef(0)
  const scanOwned = useRef(false)
  const chooserOwned = useRef(false)

  const open = useCallback(async (path: ScanPath, mode: ScanMode = 'push') => {
    if (scanOwned.current || chooserOwned.current) return
    const id = ++reqId.current
    scanOwned.current = true
    setTarget(path)
    setPathInput(path ?? '')
    setError(null)
    setActionError(null)
    setCanceled(false)
    setCanceling(false)
    setSearch('')
    setView('entries')
    setPage(0)
    // Wait for any previously canceled scan to settle before launching a new one.
    setLoading(true)
    let ownedPromise: Promise<void> | null = null
    try {
      if (pending) await pending
      if (!active.current || id !== reqId.current) return
      const result = mode !== 'refresh' ? cached.get(path) : undefined
      let res: AnalyzeResult
      if (result) res = result
      else {
        const request = query<AnalyzeResult>({ kind: 'analyze', path })
        ownedPromise = request.then(() => undefined, () => undefined)
        pending = ownedPromise
        res = await request
      }
      if (!active.current || id !== reqId.current) return
      if (!Array.isArray(res.entries)) throw new Error('Invalid Mole scan result')
      if (mode === 'push' && cached.has(currentTarget) && currentTarget !== path) trail = [...trail, currentTarget].slice(-16)
      if (mode === 'back') trail = trail.slice(0, -1)
      saveCache(path, res)
      currentTarget = path
      setPage(0)
      setData(res)
      setHistory([...trail])
    } catch (e) {
      if (active.current && id === reqId.current) {
        setError({ message: errorText(e), mode })
      }
    } finally {
      if (ownedPromise && pending === ownedPromise) pending = null
      scanOwned.current = false
      if (active.current) {
        setLoading(false)
        setCanceling(false)
        if (id !== reqId.current) {
          setTarget(currentTarget)
          setPathInput(currentTarget ?? '')
        }
      }
    }
  }, [])

  useEffect(() => {
    active.current = true
    // A real task remounts this view. Keep the path and trail, never its old measurements.
    if (cacheRevision !== revision) {
      cached.clear()
      cacheRevision = revision
    }
    const first = !cached.has(currentTarget) ? window.setTimeout(() => void open(currentTarget, 'refresh'), 0) : null
    return () => {
      if (first !== null) window.clearTimeout(first)
      active.current = false
      reqId.current++
      // Cancel only while this mounted view owns the active request, never a future scan.
      if (scanOwned.current && pending) void cancelScan().catch(() => {})
    }
  }, [open, revision])

  const cancel = async () => {
    if (!scanOwned.current || canceling) return
    reqId.current++
    setCanceling(true)
    setCanceled(true)
    try {
      if (pending) await cancelScan()
    } catch (e) {
      if (active.current) setActionError(errorText(e))
    }
  }

  const entries = useMemo(() => {
    const all: Entry[] = view === 'large'
      ? (data?.large_files ?? []).map(f => ({ ...f, is_dir: false }))
      : (data?.entries ?? [])
    const q = search.trim().toLocaleLowerCase()
    return all.filter(e => (!q || [e.name, e.path].some(v => v?.toLocaleLowerCase().includes(q))) &&
      (filter === 'all' || view === 'large' || (filter === 'folders' ? e.is_dir : !e.is_dir)))
      .sort((a, b) => sort === 'name' ? a.name.localeCompare(b.name) : b.size - a.size)
  }, [data, view, filter, sort, search])

  const total = data?.total_size ?? data?.size
  const start = page * PAGE_SIZE
  const end = Math.min(start + PAGE_SIZE, entries.length)
  const changePage = (next: number) => {
    setPage(next)
    filters.current?.scrollIntoView({ block: 'nearest' })
  }
  const pagination = entries.length > PAGE_SIZE && <div className="data-pagination">
    <button disabled={!page} onClick={() => changePage(page - 1)}>{t('data.previousPage')}</button>
    <span role="status">{start + 1}–{end} / {entries.length}</span>
    <button disabled={end === entries.length} onClick={() => changePage(page + 1)}>{t('data.nextPage')}</button>
  </div>
  const validTotal = typeof total === 'number' && Number.isFinite(total) && total > 0
  const currentPath = target
  const showPrevious = !!data && ((target !== currentTarget) || !!error || canceled)
  const displayedPath = data ? (data.overview ? undefined : data.path) : currentPath
  const submitPath = (event: React.FormEvent) => {
    event.preventDefault()
    const path = pathInput.trim()
    if (!path.startsWith('/') || path.includes('\u0000')) {
      setActionError(t('data.analyze.invalidPath'))
      return
    }
    void open(path)
  }
  const browse = async () => {
    if (scanOwned.current || chooserOwned.current) return
    chooserOwned.current = true
    setChoosing(true)
    setActionError(null)
    let selected: string | null = null
    try {
      selected = await chooseDirectory(t('data.analyze.browsePrompt'))
    } catch (e) {
      if (active.current) setActionError(errorText(e))
    } finally {
      chooserOwned.current = false
      if (active.current) setChoosing(false)
    }
    if (selected && active.current) {
      if (selected.startsWith('/')) void open(selected)
      else setActionError(t('data.analyze.invalidPath'))
    }
  }
  const busy = loading || choosing
  const showInFinder = async (path: string) => {
    try { await reveal(path) } catch (e) { setActionError(errorText(e)) }
  }

  return (
    <Page title={t('nav.analyze')} actions={<>
      <button disabled={busy || history.length === 0} aria-label={t('data.analyze.back')} onClick={() => void open(history.at(-1), 'back')}>
        <ArrowLeft size={14} /> {t('data.analyze.back')}
      </button>
      <button disabled={busy || !currentPath} aria-label={t('analyze.up')} onClick={() => currentPath && void open(parentPath(currentPath))}>
        <ArrowUp size={14} /> {t('analyze.up')}
      </button>
      <button className="icon" aria-label={t('common.refresh')} title={t('common.refresh')} disabled={busy} onClick={() => void open(currentPath, error?.mode ?? 'refresh')}>
        <RefreshCw size={14} className={loading ? 'spin' : ''} />
      </button>
    </>}>
      <form className="data-filterbar data-path-form" onSubmit={submitPath}>
        <label className="data-path-input">
          <FolderOpen size={15} />
          <input data-testid="analyze-path-input" aria-label={t('data.analyze.path')} placeholder={t('data.analyze.pathHint')} value={pathInput} onChange={e => setPathInput(e.target.value)} disabled={busy} />
        </label>
        <button data-testid="analyze-directory-picker" type="button" disabled={busy} onClick={() => void browse()}><FolderOpen size={14}/>{t(choosing ? 'data.analyze.choosing' : 'data.analyze.browse')}</button>
        <button data-testid="analyze-path-submit" disabled={busy || !pathInput.trim()} type="submit">{t('data.analyze.go')}</button>
      </form>
      <nav className="data-breadcrumb" aria-label={t('data.analyze.path')}>
        <button className="ghost" disabled={busy || !currentPath} onClick={() => void open(undefined)}><HardDrive size={15} />{t('analyze.overview')}</button>
        {crumbs(currentPath).map(({label, path}) => <span className="data-crumb" key={path}>
          <ChevronRight size={13} /><button className="ghost" title={path} disabled={busy || currentPath === path} onClick={() => void open(path)}>{label === '/' ? t('data.analyze.root') : label}</button>
        </span>)}
      </nav>
      <div className="path-bar">
        <span className="path-text" data-testid="analyze-path" title={displayedPath}>{displayedPath ?? t('analyze.overview')}</span>
        {data && <span className="muted">{t('analyze.total', { size: data.scan_status === 'unavailable' || typeof total !== 'number' || !Number.isFinite(total) ? t('data.unknown') : formatBytes(total) })}</span>}
      </div>

      {loading && <div className="data-scan-progress" role="status">
        <Spinner label={canceling ? t('data.analyze.canceling') : t('analyze.scanning', { path: currentPath ?? t('analyze.overview') })} />
        <button data-testid="analyze-cancel" disabled={canceling} onClick={() => void cancel()}><X size={13} />{t('data.analyze.cancel')}</button>
      </div>}
      {(!loading && canceled || showPrevious) && <p className="banner" role="status">{!loading && canceled ? t('data.analyze.canceled') : ''}{showPrevious ? ' ' + t('data.analyze.lastResult') : ''}</p>}
      {error && <div className="data-notice error" role="alert"><span>{error.message}</span><button onClick={() => void open(target, error.mode)}>{t('data.retry')}</button></div>}
      {actionError && <p className="data-notice error" role="alert">{actionError}</p>}
      {!loading && data && data.scan_status !== 'complete' && <p className="banner data-warning">{t(data.scan_status === 'partial' ? 'analyze.partial' : data.scan_status === 'unavailable' ? 'data.analyze.unavailable' : 'data.analyze.unknownCoverage')}</p>}
      {data?.overview && <p className="banner">{t('data.analyze.overviewNote')}</p>}

      {data && <>
        {data.large_files && data.large_files.length > 0 && <div className="data-tabs">
          <button className={view === 'entries' ? 'primary' : ''} aria-pressed={view === 'entries'} onClick={() => { setView('entries'); setPage(0) }}>{t('data.analyze.directories')}</button>
          <button className={view === 'large' ? 'primary' : ''} aria-pressed={view === 'large'} onClick={() => { setView('large'); setPage(0) }}>{t('data.analyze.largeFiles')}</button>
        </div>}
        <div className="data-filterbar" ref={filters} onChange={() => setPage(0)}>
          <label className="search"><Search size={14} /><input aria-label={t('data.search')} placeholder={t('data.search')} value={search} onChange={e => setSearch(e.target.value)} /></label>
          {view === 'entries' && <select aria-label={t('data.analyze.filter')} value={filter} onChange={e => setFilter(e.target.value as Filter)}>
            <option value="all">{t('data.analyze.all')}</option>
            <option value="folders">{t('data.analyze.folders')}</option>
            <option value="files">{t('data.analyze.files')}</option>
          </select>}
          <select aria-label={t('data.sort.size')} value={sort} onChange={e => setSort(e.target.value as Sort)}>
            <option value="size">{t('data.sort.size')}</option><option value="name">{t('data.sort.name')}</option>
          </select>
          <span className="muted data-count">{t('data.items', { n: entries.length })}</span>
        </div>
        {pagination}
        {entries.length === 0 ? <Empty icon={<FolderOpen size={36}/>} title={t(search || filter !== 'all' ? 'data.noMatches' : 'analyze.empty')}/> :
          <table className="list data-analysis-table">
            <tbody>{entries.slice(start, end).map(entry => {
              const measured = typeof entry.size === 'number' && Number.isFinite(entry.size) && entry.size >= 0 && entry.scan_status !== 'unavailable'
              const pct = measured && validTotal ? (entry.size / total!) * 100 : null
              return <tr key={entry.path}>
                <td className="icon-col">{entry.is_dir ? <Folder size={16} className="folder-icon"/> : <File size={16} className="muted"/>}</td>
                <td className="data-path-cell">
                  {entry.is_dir ? <button className="data-link-button" disabled={busy} onClick={() => void open(entry.path)}>{entry.name}</button> : <span className="name">{entry.name}</span>}
                  <div className="sub" title={entry.path}>{entry.path}</div>
                  {entry.scan_status && entry.scan_status !== 'complete' && <span className="data-warning">{t(entry.scan_status === 'unavailable' ? 'data.analyze.unavailableEntry' : 'data.analyze.partialEntry')}</span>}
                </td>
                <td className="data-share-cell">
                  {pct !== null ? <div title={t('data.analyze.share')}>
                    <div className="bar" aria-hidden="true"><div className="bar-fill" style={{ width: `${Math.min(100, Math.max(0, pct))}%` }}/></div>
                    <span className="sub">{pct.toFixed(1)}%</span>
                  </div> : <span className="muted">—</span>}
                </td>
                <td className="num">{measured ? formatBytes(entry.size) : t('data.unknown')}</td>
                <td className="act-col"><button className="small ghost" aria-label={t('common.reveal')} title={t('common.reveal')} onClick={() => void showInFinder(entry.path)}><FolderOpen size={14}/></button></td>
              </tr>
            })}</tbody>
          </table>}
        {pagination}
      </>}
      {!data && !loading && !error && !canceled && <Empty icon={<HardDrive size={36}/>} title={t('analyze.empty')}/>}
    </Page>
  )
}
