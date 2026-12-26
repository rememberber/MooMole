import { useCallback, useEffect, useState } from 'react'
import { History as HistoryIcon, RefreshCw, Trash2 } from 'lucide-react'
import { errorText, openTrash, query, type History, type Session } from '../api'
import { useI18n, type Key } from '../i18n'
import { Empty, Page, Spinner } from '../ui'

const cmdKeys: Record<string, Key> = {
  clean: 'history.cmd.clean',
  uninstall: 'history.cmd.uninstall',
  optimize: 'history.cmd.optimize',
  purge: 'history.cmd.purge',
  installer: 'history.cmd.installer',
}

export function HistoryPage() {
  const { t } = useI18n()
  const [data, setData] = useState<History | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      setData(await query<History>({ kind: 'history', limit: 50 }))
    } catch (e) {
      setError(errorText(e))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    load()
  }, [load])

  const summary = (s: Session) => {
    const parts: string[] = []
    if (s.actions?.removed) parts.push(t('history.removed', { n: s.actions.removed }))
    if (s.actions?.trashed) parts.push(t('history.trashed', { n: s.actions.trashed }))
    if (s.actions?.skipped) parts.push(t('history.skipped', { n: s.actions.skipped }))
    if (s.actions?.failed) parts.push(t('history.failedN', { n: s.actions.failed }))
    if (parts.length === 0 && s.items > 0) parts.push(t('history.items', { n: s.items }))
    return parts.join(' · ')
  }

  return (
    <Page
      title={t('nav.history')}
      actions={
        <>
          <button onClick={() => openTrash()}>
            <Trash2 size={14} /> {t('history.trash')}
          </button>
          <button className="icon" title={t('common.refresh')} disabled={loading} onClick={load}>
            <RefreshCw size={14} className={loading ? 'spin' : ''} />
          </button>
        </>
      }
    >
      <p className="banner">{t('history.note')}</p>
      {error ? (
        <Empty icon={<HistoryIcon size={36} />}>
          <p className="error">{error}</p>
        </Empty>
      ) : !data ? (
        <Spinner label={t('common.loading')} />
      ) : data.sessions.length === 0 ? (
        <Empty icon={<HistoryIcon size={36} />} title={t('history.empty')} />
      ) : (
        <table className="list">
          <tbody>
            {data.sessions.map((s) => (
              <tr key={s.run_id}>
                <td>
                  <div className="name">{cmdKeys[s.command] ? t(cmdKeys[s.command]) : s.command}</div>
                  <div className="sub">{s.started_at}</div>
                </td>
                <td className="muted">{summary(s) || '—'}</td>
                <td className="num">{s.size && s.size !== '0B' ? s.size : '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Page>
  )
}
