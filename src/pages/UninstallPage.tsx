import { useCallback, useEffect, useMemo, useState } from 'react'
import { ArrowDown, PackageX, RefreshCw, Search, Trash2 } from 'lucide-react'
import { errorText, query, reveal, type App } from '../api'
import { useI18n } from '../i18n'
import { useTask } from '../task'
import { Console, Empty, Modal, Page, Spinner } from '../ui'

function sizeValue(size: string): number {
  const m = /^([\d.]+)\s*([KMGT]?)B?$/i.exec(size.trim())
  if (!m) return -1
  return parseFloat(m[1]) * 1024 ** ' KMGT'.indexOf((m[2] || ' ').toUpperCase())
}

let cache: App[] | null = null

export function UninstallPage() {
  const { t } = useI18n()
  const { state, start } = useTask()
  const [apps, setApps] = useState<App[] | null>(cache)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [search, setSearch] = useState('')
  const [sort, setSort] = useState<'size' | 'name'>('size')
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [confirming, setConfirming] = useState(false)
  const mine = state.owner === 'uninstall'

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      cache = await query<App[]>({ kind: 'apps' })
      setApps(cache)
      setSelected((s) => new Set([...s].filter((p) => cache!.some((a) => a.path === p))))
    } catch (e) {
      setError(errorText(e))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    if (!cache) load()
  }, [load])

  const shown = useMemo(() => {
    const q = search.trim().toLowerCase()
    const list = (apps ?? []).filter(
      (a) => !q || a.name.toLowerCase().includes(q) || a.bundle_id.toLowerCase().includes(q),
    )
    return list.sort((a, b) =>
      sort === 'size' ? sizeValue(b.size) - sizeValue(a.size) : a.name.localeCompare(b.name),
    )
  }, [apps, search, sort])

  const chosen = (apps ?? []).filter((a) => selected.has(a.path))
  const toggle = (path: string) =>
    setSelected((s) => {
      const n = new Set(s)
      if (n.has(path)) n.delete(path)
      else n.add(path)
      return n
    })

  return (
    <Page
      title={t('nav.uninstall')}
      flush={mine}
      actions={
        !mine && (
          <>
            <label className="search">
              <Search size={14} />
              <input value={search} placeholder={t('uninstall.search')} onChange={(e) => setSearch(e.target.value)} />
            </label>
            <button className="icon" title={t('common.refresh')} disabled={loading} onClick={load}>
              <RefreshCw size={14} className={loading ? 'spin' : ''} />
            </button>
            <button
              className="danger"
              disabled={chosen.length === 0 || state.running}
              title={state.running ? t('common.busy') : undefined}
              onClick={() => setConfirming(true)}
            >
              <Trash2 size={14} /> {t('uninstall.run', { n: chosen.length })}
            </button>
          </>
        )
      }
    >
      {mine ? (
        <Console
          owner="uninstall"
          onClose={() => {
            setSelected(new Set())
            load()
          }}
        />
      ) : error ? (
        <Empty icon={<PackageX size={36} />}>
          <p className="error">{error}</p>
        </Empty>
      ) : !apps ? (
        <Spinner label={t('common.loading')} />
      ) : shown.length === 0 ? (
        <Empty icon={<PackageX size={36} />} title={t('uninstall.empty')} />
      ) : (
        <table className="list">
          <thead>
            <tr>
              <th className="check" />
              <th className="sortable" onClick={() => setSort('name')}>
                {t('uninstall.col.name')} {sort === 'name' && <ArrowDown size={11} />}
              </th>
              <th>{t('uninstall.col.source')}</th>
              <th className="num sortable" onClick={() => setSort('size')}>
                {t('uninstall.col.size')} {sort === 'size' && <ArrowDown size={11} />}
              </th>
            </tr>
          </thead>
          <tbody>
            {shown.map((a) => (
              <tr key={a.path} className={selected.has(a.path) ? 'selected' : ''} onClick={() => toggle(a.path)}>
                <td className="check">
                  <input type="checkbox" checked={selected.has(a.path)} readOnly />
                </td>
                <td>
                  <div className="name">{a.name}</div>
                  <div
                    className="sub link"
                    title={t('common.reveal')}
                    onClick={(e) => {
                      e.stopPropagation()
                      reveal(a.path)
                    }}
                  >
                    {a.path}
                  </div>
                </td>
                <td className="muted">{a.source}</td>
                <td className="num">{a.size === '--' ? '—' : a.size}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {confirming && (
        <Modal
          title={t('uninstall.confirm.title', { n: chosen.length })}
          confirm={t('uninstall.run', { n: chosen.length })}
          danger
          onCancel={() => setConfirming(false)}
          onConfirm={() => {
            setConfirming(false)
            start('uninstall', { kind: 'uninstall', names: chosen.map((a) => a.uninstall_name) })
          }}
        >
          <p>{t('uninstall.confirm.body')}</p>
          <ul className="chosen">
            {chosen.map((a) => (
              <li key={a.path}>
                {a.name} <span className="muted">{a.size === '--' ? '' : a.size}</span>
              </li>
            ))}
          </ul>
        </Modal>
      )}
    </Page>
  )
}
