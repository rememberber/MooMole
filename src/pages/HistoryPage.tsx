import { useEffect, useMemo, useRef, useState } from 'react'
import { ChevronDown, ChevronRight, History as HistoryIcon, RefreshCw, Search, Trash2 } from 'lucide-react'
import { errorText, formatBytes, openTrash, query, type Session } from '../api'
import { useI18n, type Key } from '../i18n'
import { Empty, Page, Spinner } from '../ui'

const cmdKeys: Record<string, Key> = {
  clean: 'history.cmd.clean',
  uninstall: 'history.cmd.uninstall',
  optimize: 'history.cmd.optimize',
  purge: 'history.cmd.purge',
  installer: 'history.cmd.installer',
}
type Operation = Session & { attribution?: 'run' | 'command' | 'ambiguous' }
interface Deletion {
  timestamp?: string
  mode?: string
  status?: string
  size_kb?: number | null
  path?: string
}
interface HistoryResult { sessions: Operation[]; deletions: Deletion[]; limit?: number }
type Period = 'all' | 'today' | 'week' | 'month'
type ResultFilter = 'all' | 'failed' | 'skipped'
const limit = 200
let historyFlight: Promise<HistoryResult> | null = null
let cached: HistoryResult | null = null
function getHistory() {
  if (!historyFlight) {
    historyFlight = query<HistoryResult>({kind:'history',limit}).then(h => {
      if (!h || !Array.isArray(h.sessions) || !Array.isArray(h.deletions)) throw new Error('Invalid Mole history')
      cached = h
      return h
    }).finally(() => {historyFlight = null})
  }
  return historyFlight
}
function parseDate(value?: string) {
  if (!value) return null
  // Operations log uses local wall time, deletion log uses ISO with UTC offset.
  const normalized = value.replace(/^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})$/, '$1T$2').replace(/([+-]\d{2})(\d{2})$/, '$1:$2')
  const date = new Date(normalized)
  return Number.isNaN(date.getTime()) ? null : date
}
function inPeriod(value: string | undefined, period: Period) {
  if (period === 'all') return true
  const date = parseDate(value)
  if (!date) return false
  const threshold = new Date()
  threshold.setHours(0,0,0,0)
  if (period === 'week') threshold.setDate(threshold.getDate()-6)
  if (period === 'month') threshold.setDate(threshold.getDate()-29)
  return date >= threshold && date <= new Date()
}
const count = (v?: number) => typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined

export function HistoryPage() {
  const { t, lang } = useI18n()
  const [data, setData] = useState<HistoryResult | null>(cached)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [tab, setTab] = useState<'sessions' | 'deletions'>('sessions')
  const [command, setCommand] = useState('all')
  const [period, setPeriod] = useState<Period>('all')
  const [result, setResult] = useState<ResultFilter>('all')
  const [mode, setMode] = useState('all')
  const [search, setSearch] = useState('')
  const [expanded, setExpanded] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const alive = useRef(false)
  const busy = useRef(false)
  const load = async () => {
    if (busy.current) return
    busy.current = true
    setLoading(true)
    setError(null)
    try {
      const h = await getHistory()
      if (alive.current) setData(h)
    } catch (e) {
      if (alive.current) setError(errorText(e))
    } finally {
      busy.current = false
      if (alive.current) setLoading(false)
    }
  }
  useEffect(() => {
    alive.current = true
    void load()
    return () => {alive.current = false}
  }, [])

  const commands = [...new Set((data?.sessions ?? []).map(s => s.command))].sort()
  const renderTime = (value?: string) => parseDate(value)?.toLocaleString(lang, {dateStyle:'short',timeStyle:'medium'}) ?? (value || t('data.unknown'))
  const renderCmd = (s: string) => cmdKeys[s] ? t(cmdKeys[s]) : s
  const sessions = useMemo(() => (data?.sessions ?? []).map((s,i) => ({s,id:`${s.run_id || 'legacy'}-${i}`}))
    .filter(({s}) => (command === 'all' || s.command === command) && inPeriod(s.started_at,period) &&
      (result === 'all' || (result === 'failed' ? (s.failed_tasks ?? 0) > 0 || (s.actions?.failed ?? 0) > 0 : (s.actions?.skipped ?? 0) > 0))),
    [data,command,period,result])
  const deletions = useMemo(() => (data?.deletions ?? []).filter(d => inPeriod(d.timestamp,period) &&
    (mode === 'all' || mode === d.mode) && (!search.trim() || d.path?.toLowerCase().includes(search.trim().toLowerCase()))),
    [data,period,mode,search])
  const summary = (s: Operation) => {
    const parts: string[] = []
    const a = s.actions
    if (a?.removed) parts.push(t('history.removed',{n:a.removed}))
    if (a?.trashed) parts.push(t('history.trashed',{n:a.trashed}))
    if (a?.skipped) parts.push(t('history.skipped',{n:a.skipped}))
    if (a?.failed) parts.push(t('history.failedN',{n:a.failed}))
    if (a?.rebuilt) parts.push(t('data.history.rebuilt',{n:a.rebuilt}))
    if (parts.length === 0 && s.items > 0) parts.push(t('history.items',{n:s.items}))
    return parts.join(' · ')
  }
  const duration = (s: Operation) => {
    const start = parseDate(s.started_at), end = parseDate(s.ended_at)
    if (!start || !end || end < start) return null
    const secs = Math.floor((end.getTime()-start.getTime())/1000)
    return [Math.floor(secs/3600), Math.floor(secs/60)%60, secs%60].map(v=>String(v).padStart(2,'0')).join(':')
  }
  const showTrash = async () => {
    setActionError(null)
    try {await openTrash()} catch(e) {setActionError(t('data.history.errorAction', {error:errorText(e)}))}
  }

  return <Page title={t('nav.history')} actions={<>
    <button onClick={() => void showTrash()}><Trash2 size={14}/>{t('history.trash')}</button>
    <button className="icon" title={t('common.refresh')} aria-label={t('common.refresh')} disabled={loading} onClick={() => void load()}>
      <RefreshCw size={14} className={loading ? 'spin' : ''}/>
    </button>
  </>}>
    <p className="banner">{t('history.note')}</p>
    <div className="data-tabs">
      <button className={tab === 'sessions' ? 'primary' : ''} aria-pressed={tab === 'sessions'} onClick={() => setTab('sessions')}>{t('data.history.sessions')}</button>
      <button data-testid="history-deletions-tab" className={tab === 'deletions' ? 'primary' : ''} aria-pressed={tab === 'deletions'} onClick={() => setTab('deletions')}>{t('data.history.deletions')}</button>
    </div>
    <div className="data-filterbar">
      {tab === 'sessions' ? <>
        <select data-testid="history-command-filter" aria-label={t('data.history.all')} value={command} onChange={e=>{setCommand(e.target.value);setExpanded(null)}}>
          <option value="all">{t('data.history.all')}</option>
          {commands.map(c=><option key={c} value={c}>{renderCmd(c)}</option>)}
        </select>
        <select data-testid="history-result-filter" aria-label={t('data.history.allResults')} value={result} onChange={e=>{setResult(e.target.value as ResultFilter);setExpanded(null)}}>
          <option value="all">{t('data.history.allResults')}</option>
          <option value="failed">{t('data.history.failed')}</option>
          <option value="skipped">{t('data.history.skipped')}</option>
        </select>
      </> : <>
        <select aria-label={t('data.history.type')} value={mode} onChange={e=>setMode(e.target.value)}>
          <option value="all">{t('data.history.all')}</option>
          <option value="trash">{t('data.history.trashMode')}</option>
          <option value="permanent">{t('data.history.permanentMode')}</option>
        </select>
        <label className="search"><Search size={14}/><input aria-label={t('data.search')} placeholder={t('data.search')} value={search} onChange={e=>setSearch(e.target.value)}/></label>
      </>}
      <select data-testid="history-time-filter" aria-label={t('data.history.allTime')} value={period} onChange={e=>{setPeriod(e.target.value as Period);setExpanded(null)}}>
        <option value="all">{t('data.history.allTime')}</option>
        <option value="today">{t('data.history.today')}</option>
        <option value="week">{t('data.history.week')}</option>
        <option value="month">{t('data.history.month')}</option>
      </select>
      <span className="muted data-count">{t('data.items',{n:tab === 'sessions' ? sessions.length : deletions.length})}</span>
    </div>
    {error && <div className="data-notice error" role="alert"><span>{data ? t('data.stale')+' ' : ''}{error}</span><button disabled={loading} onClick={()=>void load()}>{t('data.retry')}</button></div>}
    {actionError && <p className="data-notice error" role="alert">{actionError}</p>}
    {!data ? loading ? <Spinner label={t('common.loading')}/> : <Empty icon={<HistoryIcon size={36}/>} title={t('data.unknown')}/> :
      tab === 'sessions' ?
        sessions.length === 0 ? <Empty icon={<HistoryIcon size={36}/>} title={t(data.sessions.length ? 'data.noMatches' : 'history.empty')}/> :
        <div className="data-history-list">
          {sessions.map(({s,id}) => {
            const contents = summary(s)
            const elapsed = duration(s)
            return <article className="data-history-item" key={id}>
              <button type="button" data-testid="history-detail" className="data-history-title" aria-expanded={expanded === id} onClick={()=>setExpanded(old=>old===id ? null : id)}>
                {expanded === id ? <ChevronDown size={16}/> : <ChevronRight size={16}/>}
                <span className="data-history-heading"><strong>{renderCmd(s.command)}</strong><span className="sub">{renderTime(s.started_at)}</span></span>
                <span className={`data-history-summary ${(s.failed_tasks ?? 0)>0 || (s.actions?.failed ?? 0)>0 ? 'data-warning' : 'muted'}`}>{contents || '—'}</span>
                <span className="num">{s.size && s.size !== '0B' ? s.size : '—'}</span>
              </button>
              {expanded === id && <div className="data-history-detail">
                <dl>
                  <dt>{t('data.history.started')}</dt><dd>{renderTime(s.started_at)}</dd>
                  <dt>{t('data.history.ended')}</dt><dd>{renderTime(s.ended_at)}</dd>
                  {elapsed && <><dt>{t('data.history.duration',{time:''}).replace(/[:：]\s*$/,'')}</dt><dd>{elapsed}</dd></>}
                  <dt>{t('data.history.operations')}</dt><dd>{count(s.operation_count) ?? t('data.unknown')}</dd>
                  <dt>{t('data.history.failedTasks')}</dt><dd>{count(s.failed_tasks) ?? t('data.unknown')}</dd>
                  <dt>{t('data.history.result')}</dt><dd>{contents || '—'}</dd>
                </dl>
                {s.attribution === 'ambiguous' && <p className="banner data-warning">{t('data.history.ambiguous')}</p>}
                {s.attribution === 'command' && <p className="banner">{t('data.history.byCommand')}</p>}
                {(s.actions?.trashed ?? 0) > 0 && <button onClick={()=>void showTrash()}><Trash2 size={14}/>{t('history.trash')}</button>}
              </div>}
            </article>
          })}
        </div> :
        <>
          <p className="banner">{t('data.history.separate')}</p>
          {deletions.length === 0 ? <Empty icon={<Trash2 size={36}/>} title={t('data.noMatches')}/> :
            <table className="list data-deletions-table">
              <thead><tr><th>{t('data.history.path')}</th><th>{t('data.history.type')}</th><th>{t('data.history.result')}</th><th className="num">{t('uninstall.col.size')}</th></tr></thead>
              <tbody>{deletions.map((d,i)=><tr key={`${d.timestamp}-${i}`}>
                <td className="data-path-cell"><div className="name" title={d.path}>{d.path || t('data.unknown')}</div><div className="sub">{renderTime(d.timestamp)}</div></td>
                <td>{d.mode === 'trash' ? t('data.history.trashMode') : d.mode === 'permanent' ? t('data.history.permanentMode') : d.mode || t('data.unknown')}</td>
                <td className={d.status === 'ok' || d.status === 'dry-run' ? 'muted' : 'data-warning'}>{d.status === 'ok' ? t('data.history.ok') : d.status === 'dry-run' ? t('data.history.dryRun') : d.status || t('data.unknown')}</td>
                <td className="num">{typeof d.size_kb === 'number' && Number.isFinite(d.size_kb) && d.size_kb >= 0 ? formatBytes(d.size_kb * 1024) : t('data.unknown')}</td>
              </tr>)}</tbody>
            </table>}
        </>}
    {data && <p className="sub">{t('data.history.limit',{n:data.limit ?? limit})}</p>}
  </Page>
}
