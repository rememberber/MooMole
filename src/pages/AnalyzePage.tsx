import { useCallback, useEffect, useRef, useState } from 'react'
import { ArrowUp, File, Folder, FolderOpen, HardDrive, RefreshCw } from 'lucide-react'
import { cancelScan, errorText, formatBytes, query, reveal, type Analysis } from '../api'
import { useI18n } from '../i18n'
import { Empty, Page, Spinner } from '../ui'

let overviewCache: Analysis | null = null

function parentPath(path: string): string | undefined {
  const clean = path.replace(/\/+$/, '')
  const idx = clean.lastIndexOf('/')
  if (idx <= 0) return undefined
  return clean.slice(0, idx)
}

export function AnalyzePage() {
  const { t } = useI18n()
  const [target, setTarget] = useState<string | undefined>(undefined)
  const [data, setData] = useState<Analysis | null>(overviewCache)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const reqId = useRef(0)

  const scan = useCallback(async (path?: string) => {
    const id = ++reqId.current
    setTarget(path)
    setLoading(true)
    setError(null)
    try {
      const res = await query<Analysis>({ kind: 'analyze', path })
      if (id !== reqId.current) return
      if (!path) overviewCache = res
      setData(res)
    } catch (e) {
      if (id !== reqId.current) return
      setError(errorText(e))
    } finally {
      if (id === reqId.current) setLoading(false)
    }
  }, [])

  useEffect(() => {
    if (!overviewCache) scan(undefined)
    return () => {
      reqId.current++
      cancelScan()
    }
  }, [scan])

  const entries = (data?.entries ?? []).slice().sort((a, b) => b.size - a.size)
  const total = data?.total_size ?? data?.size ?? entries.reduce((sum, e) => sum + Math.max(0, e.size), 0)
  const max = entries[0]?.size || 1
  const currentPath = target ?? (data?.overview ? undefined : data?.path)

  return (
    <Page
      title={t('nav.analyze')}
      actions={
        <>
          {currentPath && (
            <>
              <button onClick={() => scan(undefined)}>
                <HardDrive size={14} /> {t('analyze.overview')}
              </button>
              <button onClick={() => scan(parentPath(currentPath))}>
                <ArrowUp size={14} /> {t('analyze.up')}
              </button>
            </>
          )}
          <button className="icon" title={t('common.refresh')} disabled={loading} onClick={() => scan(currentPath)}>
            <RefreshCw size={14} className={loading ? 'spin' : ''} />
          </button>
        </>
      }
    >
      <div className="path-bar">
        <span className="path-text">{currentPath ?? t('analyze.overview')}</span>
        {!loading && data && <span className="muted">{t('analyze.total', { size: formatBytes(total) })}</span>}
      </div>

      {data?.scan_status === 'partial' && !loading && <p className="banner">{t('analyze.partial')}</p>}

      {loading ? (
        <Spinner label={t('analyze.scanning', { path: currentPath ?? t('analyze.overview') })} />
      ) : error ? (
        <Empty icon={<HardDrive size={36} />}>
          <p className="error">{error}</p>
        </Empty>
      ) : entries.length === 0 ? (
        <Empty icon={<FolderOpen size={36} />} title={t('analyze.empty')} />
      ) : (
        <table className="list">
          <tbody>
            {entries.map((entry) => {
              const pct = Math.max(1, Math.min(100, (entry.size / max) * 100))
              return (
                <tr
                  key={entry.path}
                  className={entry.is_dir ? 'clickable' : ''}
                  onClick={() => entry.is_dir && scan(entry.path)}
                >
                  <td className="icon-col">
                    {entry.is_dir ? <Folder size={16} className="folder-icon" /> : <File size={16} className="muted" />}
                  </td>
                  <td>
                    <div className="name">{entry.name}</div>
                    <div className="sub">{entry.path}</div>
                  </td>
                  <td className="bar-col">
                    <div className="bar">
                      <div className="bar-fill" style={{ width: `${pct}%` }} />
                    </div>
                  </td>
                  <td className="num">{formatBytes(entry.size)}</td>
                  <td className="act-col">
                    <button
                      className="small ghost"
                      title={t('common.reveal')}
                      onClick={(e) => {
                        e.stopPropagation()
                        reveal(entry.path)
                      }}
                    >
                      <FolderOpen size={13} />
                    </button>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      )}
    </Page>
  )
}
