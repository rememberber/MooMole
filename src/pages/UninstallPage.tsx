import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { AppWindow, ArrowDown, ArrowUp, Box, Eye, FolderOpen, PackageX, RefreshCw, Search, ShieldAlert, ShieldCheck, TerminalSquare, Trash2 } from 'lucide-react'
import { errorText, formatBytes, query, reveal, singleFlight, type App } from '../api'
import { useI18n } from '../i18n'
import { useTask } from '../task'
import { Console, Empty, Modal, Page, Spinner } from '../ui'

// Mole's --list formats KB/MB/GB in decimal. Only explicit IEC units are binary.
const sizeValue = (size: string): number | null => {
  const m = /^(\d+(?:\.\d+)?)\s*([KMGT]?)(I?B)?$/i.exec(size.trim())
  if (!m) return null
  const base = m[3]?.toUpperCase() === 'IB' ? 1024 : 1000
  const bytes = Number(m[1]) * base ** ' KMGT'.indexOf((m[2] || ' ').toUpperCase())
  return Number.isFinite(bytes) ? Math.round(bytes) : null
}
const appIdentity = (a: App) => JSON.stringify([a.path, a.bundle_id, a.name, a.uninstall_name])
const selectedApp = (a: App) => ({ name: a.name, path: a.path, bundleId: a.bundle_id, uninstallName: a.uninstall_name })
const selectedKey = (apps: readonly { name: string; path: string; bundleId: string; uninstallName: string }[]) =>
  JSON.stringify(apps.map((a) => JSON.stringify([a.path, a.bundleId, a.name, a.uninstallName])).sort())

// Only on-screen rows request native installed-bundle icons. The bridge verifies the
// path and bundle identity against its last inventory; never fetch icons over the network.
type IconListener = (source: string | null) => void
type IconJob = { path: string; bundleId: string; started: boolean; listeners: Set<IconListener> }
const iconCache = new Map<string, { source: string | null; expires: number }>()
const iconJobs = new Map<string, IconJob>()
let activeIcons = 0
const MAX_ICONS = 128
const MAX_ICON_JOBS = 128
const MAX_ICON_BYTES = 128 * 1024
const MAX_ICON_CONCURRENCY = 3

function pngDataUri(bytes: unknown): string | null {
  if (!Array.isArray(bytes) || bytes.length < 33 || bytes.length > MAX_ICON_BYTES ||
      ![137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82].every((b, i) => bytes[i] === b) ||
      !bytes.every((b) => Number.isInteger(b) && b >= 0 && b <= 255)) return null
  const dim = (i: number) => bytes[i] * 16777216 + bytes[i + 1] * 65536 + bytes[i + 2] * 256 + bytes[i + 3]
  if (dim(16) < 1 || dim(16) > 64 || dim(20) < 1 || dim(20) > 64) return null
  // Keep data URI in RAM; no object URLs, temporary files, or persistent image storage.
  let binary = ''
  for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.slice(i, i + 8192))
  return 'data:image/png;base64,' + btoa(binary)
}

function rememberIcon(key: string, source: string | null) {
  iconCache.delete(key)
  iconCache.set(key, { source, expires: Date.now() + (source ? 600_000 : 30_000) })
  while (iconCache.size > MAX_ICONS) {
    const oldest = iconCache.keys().next()
    if (oldest.done) break
    iconCache.delete(oldest.value)
  }
}

function pumpIcons() {
  while (activeIcons < MAX_ICON_CONCURRENCY) {
    const entry = [...iconJobs].find(([, job]) => !job.started && job.listeners.size > 0)
    if (!entry) break
    const [key, job] = entry
    job.started = true
    activeIcons++
    void invoke<unknown>('app_icon', { path: job.path, bundleId: job.bundleId })
      .then(pngDataUri, () => null).catch(() => null)
      .then((source) => {
        rememberIcon(key, source)
        for (const notify of job.listeners) notify(source)
      })
      .finally(() => {
        activeIcons--
        iconJobs.delete(key)
        pumpIcons()
      }).catch(() => {})
  }
}

function subscribeIcon(key: string, app: App, notify: IconListener) {
  const cached = iconCache.get(key)
  if (cached && cached.expires > Date.now()) {
    // Keep recently visible entries in the capped LRU cache.
    iconCache.delete(key)
    iconCache.set(key, cached)
    notify(cached.source)
    return () => {}
  }
  iconCache.delete(key)
  let job = iconJobs.get(key)
  if (!job) {
    if (iconJobs.size >= MAX_ICON_JOBS) return () => {}
    job = { path: app.path, bundleId: app.bundle_id, started: false, listeners: new Set() }
    iconJobs.set(key, job)
  }
  const subscribed = job
  subscribed.listeners.add(notify)
  pumpIcons()
  return () => {
    subscribed.listeners.delete(notify)
    if (!subscribed.started && !subscribed.listeners.size && iconJobs.get(key) === subscribed) iconJobs.delete(key)
  }
}

type VisibilityHandler = (visible: boolean) => void
const iconObservers = new WeakMap<Element, { observer: IntersectionObserver; handlers: Map<Element, VisibilityHandler> }>()

function observeIcon(target: Element, onVisibility: VisibilityHandler) {
  const root = target.closest('.maintenance-table-scroll')
  if (!root || typeof IntersectionObserver === 'undefined') return
  let group = iconObservers.get(root)
  if (!group) {
    const handlers = new Map<Element, VisibilityHandler>()
    const observer = new IntersectionObserver(entries => {
      for (const entry of entries) handlers.get(entry.target)?.(entry.isIntersecting)
    }, { root })
    group = { observer, handlers }
    iconObservers.set(root, group)
  }
  const { observer, handlers } = group
  handlers.set(target, onVisibility)
  observer.observe(target)
  return () => {
    observer.unobserve(target)
    handlers.delete(target)
    if (!handlers.size) {
      observer.disconnect()
      iconObservers.delete(root)
    }
  }
}

function InstalledAppIcon({ app, enabled }: { app: App; enabled: boolean }) {
  const key = JSON.stringify([app.path, app.bundle_id])
  const element = useRef<HTMLSpanElement>(null)
  const [icon, setIcon] = useState<{ key: string; source: string | null } | null>(null)
  useEffect(() => {
    const target = element.current
    if (!target || !enabled || !app.bundle_id || !app.path.startsWith('/')) return
    let alive = true
    let unsubscribe: (() => void) | null = null
    const stopObserving = observeIcon(target, visible => {
      if (visible) {
        if (!unsubscribe) unsubscribe = subscribeIcon(key, app, (source) => {
          if (alive) setIcon({ key, source })
        })
      } else {
        unsubscribe?.()
        unsubscribe = null
      }
    })
    return () => {
      alive = false
      stopObserving?.()
      unsubscribe?.()
    }
  }, [enabled, key, app])
  const source = icon?.key === key ? icon.source : null
  const brew = app.source.toLowerCase() === 'homebrew'
  return <span ref={element} className={`maintenance-app-icon${brew ? ' brew' : ''}${source ? ' rendered' : ''}`} aria-hidden="true">
    {source ? <img alt="" src={source} draggable={false} onError={() => { rememberIcon(key, null); setIcon({ key, source: null }) }} /> : brew ? <Box size={19} /> : <AppWindow size={19} />}
  </span>
}

/** Mole matches arguments by name or bundle basename, then falls back to substring matching.
 * GUI direct actions only permit one conservative exact match. The native bridge independently
 * revalidates fresh data immediately before invoking Mole. A native selector is always available.
 */
function directCandidates(apps: App[]): ReadonlySet<string> {
  const matches = new Map<string, Set<string>>()
  const uninstallCounts = new Map<string, number>()
  const pathCounts = new Map<string, number>()
  for (const app of apps) {
    const suffix = app.path.split('/').pop() ?? ''
    const basename = /\.app$/i.test(suffix) ? suffix.slice(0, -4) : ''
    const names = new Set([app.name.toLowerCase(), basename.toLowerCase()])
    pathCounts.set(app.path, (pathCounts.get(app.path) ?? 0) + 1)
    for (const name of names) {
      const paths = matches.get(name) ?? new Set<string>()
      paths.add(app.path)
      matches.set(name, paths)
    }
    const target = app.uninstall_name.toLowerCase()
    uninstallCounts.set(target, (uninstallCounts.get(target) ?? 0) + 1)
  }
  return new Set(apps.filter((a) => {
    // Restrict direct matching to printable ASCII, where Mole's exact-case behavior is predictable.
    const target = a.uninstall_name.toLowerCase()
    const exact = matches.get(target)
    return /^[\x20-\x7e]+$/.test(a.uninstall_name) &&
      !!a.uninstall_name.trim() && a.uninstall_name.trim() === a.uninstall_name &&
      !a.uninstall_name.startsWith('-') && !['*', '?', '[', ']', '\\', '|'].some(c => a.uninstall_name.includes(c)) &&
      a.path.startsWith('/') && !/[\x00-\x1f\x7f|]/.test(a.path) && pathCounts.get(a.path) === 1 && uninstallCounts.get(target) === 1 &&
      exact?.size === 1 && exact.has(a.path)
  }).map((a) => a.path))
}

type Sort = 'size' | 'name'
type ListedApp = App & { sizeBytes: number | null }
const readApps = singleFlight(async (): Promise<ListedApp[]> => {
  const apps = await query<App[]>({ kind: 'apps' })
  return apps.map(app => ({ ...app, sizeBytes: sizeValue(app.size) }))
})

// Commit the inventory only while mounted so retained selections always compare
// against the last list actually shown, even if a refresh finishes after navigation.
let cache: ListedApp[] | null = null
// Preserve the current browse/selection state for this app session only; never write user inventory to disk.
let browsing = { search: '', source: '', sort: 'size' as Sort, ascending: false, selected: new Set<string>() }

export function UninstallPage() {
  const { t, lang } = useI18n()
  const { state, start } = useTask()
  const [apps, setApps] = useState<ListedApp[] | null>(cache)
  const [error, setError] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [search, setSearch] = useState(browsing.search)
  const [source, setSource] = useState(browsing.source)
  const [sort, setSort] = useState<Sort>(browsing.sort)
  const [ascending, setAscending] = useState(browsing.ascending)
  const [selected, setSelected] = useState<Set<string>>(() => new Set(browsing.selected))
  const [confirming, setConfirming] = useState<'direct' | 'interactive' | null>(null)
  const [reviewed, setReviewed] = useState(false)
  const mounted = useRef(false)
  const requestId = useRef(0)
  const mine = state.owner === 'uninstall'
  const busy = state.running || state.starting

  useEffect(() => { browsing = { search, source, sort, ascending, selected: new Set(selected) } },
    [search, source, sort, ascending, selected])

  const load = useCallback(async () => {
    const id = ++requestId.current
    setLoading(true)
    setError(null)
    setActionError(null)
    const previous = cache
    try {
      const fresh = await readApps()
      if (!mounted.current || requestId.current !== id) return
      cache = fresh
      setApps(fresh)
      const oldIds = new Set((previous ?? []).map(appIdentity))
      const resolved = new Set(fresh.filter((a) => oldIds.has(appIdentity(a))).map((a) => a.path))
      setSelected((s) => new Set([...s].filter((path) => resolved.has(path))))
      setSource((s) => s && !fresh.some((a) => a.source === s) ? '' : s)
    } catch (e) {
      if (mounted.current && requestId.current === id) setError(errorText(e))
    } finally {
      if (mounted.current && requestId.current === id) setLoading(false)
    }
  }, [])

  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false; requestId.current++ }
  }, [])

  // Re-read inventory on returning to this list, including after a completed Mole session.
  // Never issue more than one list request; a stale/failed refresh disables direct operations.
  useEffect(() => {
    if (!mine && !busy) void load()
  }, [load, mine, busy])

  const shown = useMemo(() => {
    const q = search.trim().toLowerCase()
    return (apps ?? []).filter((a) =>
      (!source || a.source === source) && (!q || [a.name, a.bundle_id, a.path, a.uninstall_name].some((v) => v.toLowerCase().includes(q))),
    ).sort((a, b) => {
      if (sort === 'size') {
        const av = a.sizeBytes, bv = b.sizeBytes
        if (av == null || bv == null) return av == null ? bv == null ? a.name.localeCompare(b.name, lang) : 1 : -1
        return (ascending ? av - bv : bv - av) || a.name.localeCompare(b.name, lang)
      }
      return (ascending ? 1 : -1) * a.name.localeCompare(b.name, lang)
    })
  }, [apps, search, source, sort, ascending, lang])

  const sources = useMemo(() => [...new Set((apps ?? []).map((a) => a.source))].sort(), [apps])
  const directPaths = useMemo(() => directCandidates(apps ?? []), [apps])
  const chosen = useMemo(() => (apps ?? []).filter((a) => selected.has(a.path)), [apps, selected])
  const visiblePaths = useMemo(() => new Set(shown.map((a) => a.path)), [shown])
  const hidden = chosen.filter((a) => !visiblePaths.has(a.path)).length
  const ambiguousCount = chosen.filter((a) => !directPaths.has(a.path)).length
  const known = chosen.map((a) => a.sizeBytes).filter((s): s is number => s !== null)
  const unknown = chosen.length - known.length
  const canPreview = chosen.length > 0 && chosen.length <= 200 && !hidden && !ambiguousCount && !busy && !loading && !error
  const task = mine ? state.task : null
  const isDirectPreview = task?.kind === 'uninstall' && task.dryRun
  const isInteractivePreview = task?.kind === 'uninstallInteractive' && task.dryRun
  const successful = !busy && state.code === 0 && !state.error && !state.cancelled
  // No confirmation can cross a task boundary, altered selection, or failed/cancelled preview.
  const directReady = isDirectPreview && successful && canPreview && selectedKey(task.apps) === selectedKey(chosen.map(selectedApp))
  const interactiveReady = isInteractivePreview && successful
  const toggle = (path: string) => setSelected((s) => {
    const n = new Set(s)
    if (n.has(path)) n.delete(path)
    else n.add(path)
    return n
  })
  const selectSort = (s: Sort) => {
    if (sort === s) setAscending((a) => !a)
    else { setSort(s); setAscending(s === 'name') }
  }
  const sourceName = (value: string) => {
    switch (value.toLowerCase()) {
      case 'app': return t('maintenance.sourceApp')
      case 'homebrew': return t('maintenance.sourceBrew')
      case 'app store': return t('maintenance.sourceStore')
      case 'manual': return t('maintenance.sourceManual')
      default: return value
    }
  }
  const previewSelected = () => {
    if (canPreview) void start('uninstall', { kind: 'uninstall', apps: chosen.map(selectedApp), dryRun: true })
  }
  const previewNative = () => { if (!busy) void start('uninstall', { kind: 'uninstallInteractive', dryRun: true }) }
  const openConfirm = (mode: 'direct' | 'interactive') => {
    if (mode === 'direct' && !directReady || mode === 'interactive' && !interactiveReady) return
    setReviewed(false)
    setConfirming(mode)
  }
  const confirmAllowed = reviewed && (confirming === 'direct' ? directReady : confirming === 'interactive' && interactiveReady)

  return (
    <Page title={t('nav.uninstall')} flush
      actions={
        <>
          {!mine && <button className="icon" data-testid="uninstall-refresh" aria-label={t('common.refresh')} title={t('common.refresh')} disabled={loading || busy} onClick={load}>
            <RefreshCw size={15} className={loading ? 'spin' : ''} />
          </button>}
          {mine && isDirectPreview && <button className="primary" disabled={!canPreview} data-testid="uninstall-preview" onClick={previewSelected}>
            <Eye size={14} /> {t('maintenance.previewAgain')}
          </button>}
          <button disabled={busy} data-testid="uninstall-interactive" onClick={previewNative}><TerminalSquare size={15} /> {t('maintenance.nativePreview')}</button>
        </>
      }>
      {mine ? (
        <div className="maintenance-console">
          <div className={`maintenance-notice ${directReady || interactiveReady ? 'success' : !busy && !successful ? 'warning' : ''}`} role="status">
            <ShieldCheck size={18} />
            <div>
              <strong>{directReady || interactiveReady ? t('maintenance.previewComplete') : isDirectPreview || isInteractivePreview ? t('maintenance.previewFirst') : t('maintenance.realRun')}</strong>
              <span>{
                directReady ? t('maintenance.previewReady') : interactiveReady ? t('maintenance.nativePreviewDone') :
                isDirectPreview || isInteractivePreview ? t(busy ? 'maintenance.previewPrompt' : 'maintenance.previewFailed') : t('maintenance.reviewNote')
              }</span>
            </div>
            {directReady && <button className="danger" data-testid="uninstall-run" onClick={() => openConfirm('direct')}><Trash2 size={15} /> {t('maintenance.directRun', { n: chosen.length })}</button>}
            {interactiveReady && <button className="danger" data-testid="uninstall-interactive-run" onClick={() => openConfirm('interactive')}><TerminalSquare size={15} /> {t('maintenance.nativeRun')}</button>}
          </div>
          <Console owner="uninstall" onClose={() => {
            // Keep list filters and exact selection after a read-only preview; actual execution
            // invalidates all selections. Returning to the list triggers a fresh inventory read.
            if (task && 'dryRun' in task && !task.dryRun) setSelected(new Set())
          }} />
        </div>
      ) : (
        <div className="maintenance-uninstall">
          <div className="maintenance-list-header">
            <p className="maintenance-caption">{t('maintenance.uninstallInfo')}</p>
            <div className="maintenance-filters">
              <label className="search"><Search size={15} />
                <input type="search" aria-label={t('uninstall.search')} value={search} placeholder={t('uninstall.search')} onChange={(e) => setSearch(e.target.value)} />
              </label>
              <select aria-label={t('maintenance.sourceFilter')} value={source} onChange={(e) => setSource(e.target.value)}>
                <option value="">{t('maintenance.allSources')}</option>
                {sources.map((s) => <option key={s} value={s}>{sourceName(s)}</option>)}
              </select>
              <span className="maintenance-count" role="status">{t('maintenance.listCount', { visible: shown.length, total: apps?.length ?? 0 })}</span>
            </div>
            {loading && apps && <p className="maintenance-caption" role="status"><RefreshCw size={12} className="spin" /> {t('maintenance.refreshing')}</p>}
            {error && <div className="maintenance-notice warning" role="alert">
              <ShieldAlert size={17} /><div><strong>{t('maintenance.refreshNeeded')}</strong><span>{error}</span></div>
              <button disabled={busy || loading} onClick={load}>{t('maintenance.retry')}</button>
            </div>}
            {actionError && <p className="error maintenance-caption" role="alert">{actionError}</p>}
          </div>

          <div className="maintenance-table-scroll">
            {(!apps && !error) ? (
              <Spinner label={busy ? t('common.busy') : t('common.loading')} />
            ) : !apps || shown.length === 0 ? (
              <Empty icon={<PackageX size={35} />} title={error ? t('maintenance.refreshNeeded') : search || source ? t('maintenance.searchEmpty') : t('uninstall.empty')} />
            ) : (
              <table className="list maintenance-app-table">
                <thead>
                  <tr>
                    <th scope="col" className="check"><span className="maintenance-sr-only">{t('maintenance.selectedCount', { n: chosen.length })}</span></th>
                    <th scope="col" aria-sort={sort === 'name' ? ascending ? 'ascending' : 'descending' : 'none'}>
                      <button className="maintenance-sort" onClick={() => selectSort('name')}>
                        {t('uninstall.col.name')} {sort === 'name' && (ascending ? <ArrowUp size={11} /> : <ArrowDown size={11} />)}
                      </button>
                    </th>
                    <th scope="col" className="maintenance-source-col">{t('uninstall.col.source')}</th>
                    <th scope="col" className="num" aria-sort={sort === 'size' ? ascending ? 'ascending' : 'descending' : 'none'}>
                      <button className="maintenance-sort" onClick={() => selectSort('size')}>
                        {t('uninstall.col.size')} {sort === 'size' && (ascending ? <ArrowUp size={11} /> : <ArrowDown size={11} />)}
                      </button>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {shown.map((a) => {
                    const isSelected = selected.has(a.path)
                    const ambiguous = !directPaths.has(a.path)
                    return (
                      <tr key={a.path} className={isSelected ? 'selected' : ''} onClick={() => !busy && toggle(a.path)}>
                        <td className="check">
                          <input type="checkbox" aria-label={`${a.name} — ${a.path}`} disabled={busy} checked={isSelected}
                            onClick={(e) => e.stopPropagation()} onChange={() => toggle(a.path)} />
                        </td>
                        <td className="maintenance-app-cell">
                          <div className="maintenance-app-identity">
                            <InstalledAppIcon app={a} enabled={!loading && !error && !busy} />
                            <div className="maintenance-app-label">
                              <div className="maintenance-app-name name">{a.name}
                                {ambiguous && <span className="maintenance-ambiguous" title={t('maintenance.nativeDescription')}><ShieldAlert size={11} /> {t('maintenance.ambiguousRow')}</span>}
                              </div>
                              <button className="maintenance-path-link" title={a.path} aria-label={`${t('common.reveal')}: ${a.path}`}
                                onClick={(e) => { e.stopPropagation(); setActionError(null); void reveal(a.path).catch((err) => setActionError(errorText(err))) }}>
                                <FolderOpen size={12} /><span>{a.path}</span>
                              </button>
                            </div>
                          </div>
                        </td>
                        <td className="muted maintenance-source-col">{sourceName(a.source)}</td>
                        <td className="num">{a.sizeBytes == null ? '—' : a.size}</td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            )}
          </div>

          <section className="maintenance-selection" data-testid="uninstall-selection" aria-label={t('maintenance.selectedCount', { n: chosen.length })}>
            {hidden > 0 && <div className="maintenance-notice warning" role="alert">
              <ShieldAlert size={17} /><div><strong>{t('maintenance.hiddenSelected', { n: hidden })}</strong></div>
              <div className="maintenance-inline-actions">
                <button onClick={() => { setSearch(''); setSource('') }}>{t('maintenance.showSelected')}</button>
                <button onClick={() => setSelected((s) => new Set([...s].filter((p) => visiblePaths.has(p))))}>{t('maintenance.clearHidden')}</button>
              </div>
            </div>}
            {chosen.length > 200 && <div className="maintenance-notice warning" role="alert"><ShieldAlert size={17} /><strong>{t('maintenance.tooMany')}</strong></div>}
            {ambiguousCount > 0 && <div className="maintenance-notice warning" role="alert">
              <ShieldAlert size={17} /><div><strong>{t('maintenance.ambiguous', { n: ambiguousCount })}</strong><span>{t('maintenance.nativeDescription')}</span></div>
              <button onClick={previewNative} disabled={busy}><TerminalSquare size={14} /> {t('maintenance.nativePreview')}</button>
            </div>}
            <div className="maintenance-selection-row">
              <div className="maintenance-selection-summary">
                <strong>{chosen.length ? t('maintenance.selectedCount', { n: chosen.length }) : t('maintenance.selectionEmpty')}</strong>
                {chosen.length > 0 && <span title={t('maintenance.sizeHint')}>
                  {known.length > 0 && t('maintenance.knownSize', { size: formatBytes(known.reduce((sum, n) => sum + n, 0)) })}
                  {known.length > 0 && unknown > 0 ? ' · ' : ''}{unknown > 0 && t('maintenance.unknownSize', { n: unknown })}
                </span>}
              </div>
              {chosen.length > 0 && <button className="ghost" data-testid="uninstall-clear" onClick={() => setSelected(new Set())}>{t('maintenance.clearSelection')}</button>}
              <button className="primary" disabled={!canPreview} data-testid="uninstall-preview" onClick={previewSelected}><Eye size={15} /> {t('maintenance.directPreview', { n: chosen.length })}</button>
            </div>
            {chosen.length > 0 && <p className="maintenance-caption">{t('maintenance.sizeHint')}</p>}
          </section>
        </div>
      )}

      {confirming && <Modal
        title={confirming === 'direct' ? t('uninstall.confirm.title', { n: chosen.length }) : t('maintenance.nativeConfirmTitle')}
        confirm={confirming === 'direct' ? t('maintenance.directRun', { n: chosen.length }) : t('maintenance.nativeRun')}
        confirmDisabled={!confirmAllowed}
        danger onCancel={() => setConfirming(null)}
        onConfirm={() => {
          if (!confirmAllowed) return
          const mode = confirming
          setConfirming(null)
          if (mode === 'direct') void start('uninstall', { kind: 'uninstall', apps: chosen.map(selectedApp), dryRun: false })
          else void start('uninstall', { kind: 'uninstallInteractive', dryRun: false })
        }}>
        <p>{confirming === 'direct' ? t('uninstall.confirm.body') : t('maintenance.nativeConfirmBody')}</p>
        <p>{t('maintenance.reviewNote')}</p>
        {confirming === 'direct' && <ul className="chosen maintenance-confirm-list">
          {chosen.map((a) => <li key={a.path}>
            <strong>{a.name} <span className="muted">{a.sizeBytes != null ? a.size : '—'}</span></strong>
            <span className="maintenance-confirm-path">{t('maintenance.selectedPath')}: {a.path}</span>
            {a.bundle_id && <span className="muted maintenance-confirm-path">{t('maintenance.selectedId')}: {a.bundle_id}</span>}
          </li>)}
        </ul>}
        <label className="maintenance-review">
          <input type="checkbox" checked={reviewed} onChange={(e) => setReviewed(e.target.checked)} />
          <span>{t(confirming === 'direct' ? 'maintenance.selectedReview' : 'maintenance.nativeReviewed')}</span>
        </label>
      </Modal>}
    </Page>
  )
}
