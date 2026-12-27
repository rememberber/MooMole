import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Activity, Battery, Cpu, HardDrive, MemoryStick, Network, Pause, Play, RefreshCw, Thermometer, Trash2 } from 'lucide-react'
import { errorText, formatBytes, openTrash, query } from '../api'
import { useI18n, type Key } from '../i18n'
import { Empty, Page, Spinner } from '../ui'

// Fields correspond to the bundled Mole 1.65.0 status MetricsSnapshot JSON.
interface StatusData {
  collected_at?: string
  host?: string
  uptime?: string
  hardware?: { model?: string; cpu_model?: string; total_ram?: string; os_version?: string; refresh_rate?: string }
  health_score?: number
  health_score_msg?: string
  cpu?: { usage?: number; core_count?: number; load1?: number; load5?: number; load15?: number }
  gpu?: { name?: string; usage?: number; memory_used?: number; memory_total?: number; core_count?: number; note?: string }[] | null
  memory?: { used?: number; total?: number; available?: number; used_percent?: number; swap_used?: number; swap_total?: number; pressure?: string }
  disks?: { mount: string; device?: string; used?: number; total?: number; used_percent?: number; external?: boolean; purgeable?: number; fstype?: string; smart_status?: string }[] | null
  network?: { name: string; rx_rate_mbs?: number; tx_rate_mbs?: number; ip?: string }[] | null
  proxy?: { enabled?: boolean; type?: string; host?: string }
  thermal?: { cpu_temp?: number; gpu_temp?: number; battery_temp?: number; fan_speed?: number; fan_count?: number; system_power?: number; adapter_power?: number; battery_power?: number }
  batteries?: { percent?: number; status?: string; time_left?: string; health?: string; cycle_count?: number; capacity?: number }[] | null
  trash_size?: number
  trash_approx?: boolean
  top_processes?: { pid: number; name: string; cpu?: number; memory?: number; memory_bytes?: number }[] | null
  process_collected_at?: string
  process_stale?: boolean
}

let lastSnapshot: StatusData | null = null
let statusFlight: Promise<StatusData> | null = null
function getStatus() {
  if (!statusFlight) {
    statusFlight = query<StatusData>({ kind: 'status' }).then(s => {
      if (!s || typeof s !== 'object' || Array.isArray(s)) throw new Error('Invalid Mole status')
      lastSnapshot = s
      return s
    }).finally(() => { statusFlight = null })
  }
  return statusFlight
}

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0
const positive = (v: unknown): v is number => finite(v) && v > 0
const percentage = (v: unknown): v is number => finite(v) && v <= 100
function formatTime(value: string | undefined, lang: string) {
  if (!value) return null
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return null
  return date.toLocaleString(lang, { dateStyle: 'short', timeStyle: 'medium' })
}
function Meter({ value, warning }: { value?: number; warning?: boolean }) {
  if (!percentage(value)) return null
  return <div className="bar" role="meter" aria-label={`${value.toFixed(1)}%`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={value}>
    <div className={`bar-fill ${warning ? 'data-meter-warning' : ''}`} style={{ width: `${value}%` }}/>
  </div>
}
function Detail({ label, value }: { label: string; value: ReactNode }) {
  return <div className="data-metric-row"><span className="muted">{label}</span><span>{value}</span></div>
}
export function StatusPage() {
  const { t, lang } = useI18n()
  const [data, setData] = useState<StatusData | null>(lastSnapshot)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [paused, setPaused] = useState(false)
  const [visible, setVisible] = useState(() => document.visibilityState !== 'hidden')
  const refreshRef = useRef<() => void>(() => {})
  const generation = useRef(0)

  useEffect(() => {
    const onVisibility = () => setVisible(document.visibilityState !== 'hidden')
    document.addEventListener('visibilitychange', onVisibility)
    return () => document.removeEventListener('visibilitychange', onVisibility)
  }, [])
  useEffect(() => {
    const id = ++generation.current
    let timer: number | undefined
    let active = true
    let busy = false
    const load = async () => {
      if (!active || busy || !visible) return
      busy = true
      window.clearTimeout(timer)
      setLoading(true)
      try {
        const result = await getStatus()
        if (active && id === generation.current && document.visibilityState !== 'hidden') {
          setData(result)
          setError(null)
        }
      } catch (e) {
        if (active && id === generation.current) setError(errorText(e))
      } finally {
        busy = false
        if (active && id === generation.current) {
          setLoading(false)
          // Schedule only after response settles; never overlap slow requests.
          if (!paused && visible) timer = window.setTimeout(() => void load(), 5000)
        }
      }
    }
    refreshRef.current = () => void load()
    if (!paused && visible) void load()
    else setLoading(false)
    return () => {
      active = false
      ++generation.current
      window.clearTimeout(timer)
      refreshRef.current = () => {}
    }
  }, [paused, visible])

  const unknown = t('data.unknown')
  const pct = (value?: number) => percentage(value) ? `${value.toFixed(1)}%` : unknown
  const number = (value?: number, unit = '', decimals = 1) => finite(value) ? `${value.toFixed(decimals)}${unit}` : unknown
  const bytes = (value?: number) => finite(value) ? formatBytes(value) : unknown
  const pressure = data?.memory?.pressure
  const pressureKey: Key | undefined = pressure === 'normal' ? 'data.status.normal' : pressure === 'warn' ? 'data.status.warning' : pressure === 'critical' ? 'data.status.critical' : undefined
  const updated = formatTime(data?.collected_at, lang)
  const procTime = formatTime(data?.process_collected_at, lang)
  const showTrash = async () => {
    setActionError(null)
    try { await openTrash() } catch (e) { setActionError(t('data.status.errorAction', {error: errorText(e)})) }
  }
  const temp = (v?: number) => positive(v) ? number(v, '°C') : unknown
  const power = (v?: number) => positive(v) ? number(v, ' W') : unknown

  return <Page title={t('nav.status')} actions={<>
    <button data-testid="status-pause" onClick={() => setPaused(v => !v)} aria-pressed={paused}>{paused ? <Play size={14}/> : <Pause size={14}/>} {t(paused ? 'data.status.resume' : 'data.status.pause')}</button>
    <button className="icon" aria-label={t('common.refresh')} title={t('common.refresh')} disabled={loading || !visible} onClick={() => refreshRef.current()}>
      <RefreshCw size={14} className={loading ? 'spin' : ''}/>
    </button>
  </>}>
    <div className="data-filterbar">
      <span data-testid="status-updated" className="muted">{t('data.updated', {time: updated ?? unknown})}</span>
      <span className="muted data-count" role="status">{loading ? t('data.status.obtaining') : paused || !visible ? t('data.status.paused') : ''}</span>
    </div>
    {error && <div className="data-notice error" role="alert">
      <span>{data ? t('data.stale') + ' ' : ''}{error}</span>
      <button disabled={loading} onClick={() => refreshRef.current()}>{t('data.retry')}</button>
    </div>}
    {actionError && <p role="alert" className="data-notice error">{actionError}</p>}
    {!data ? loading ? <Spinner label={t('common.loading')}/> : <Empty icon={<Activity size={36}/>} title={unknown}/> :
      <div className="stack data-status">
        <div className="hero-row">
          <div>
            <div className="hero-title">{data.hardware?.model || data.host || 'Mac'}{data.hardware?.cpu_model && <span className="muted"> · {data.hardware.cpu_model}</span>}</div>
            <div className="sub">{[data.hardware?.os_version, data.uptime && t('status.uptime', {t: data.uptime})].filter(Boolean).join(' · ')}</div>
          </div>
          <div className="score">
            <span className={`score-num ${percentage(data.health_score) && data.health_score < 80 ? 'data-warning' : !percentage(data.health_score) ? 'muted' : ''}`}>{percentage(data.health_score) ? data.health_score : '—'}</span>
            <span className="score-label" title={data.health_score_msg}>{t('data.status.healthNote')}{data.health_score_msg ? ` · ${data.health_score_msg}` : ''}</span>
          </div>
        </div>

        <div className="cards data-metric-grid">
          <div className="card">
            <div className="card-head"><Cpu size={16}/>{t('status.cpu')}</div>
            <div className="card-val">{pct(data.cpu?.usage)}</div>
            <Meter value={data.cpu?.usage} warning={finite(data.cpu?.usage) && data.cpu.usage >= 90}/>
            <div className="sub">{[positive(data.cpu?.core_count) ? t('status.cores', {n: data.cpu.core_count}) : null, finite(data.cpu?.load1) ? `Load 1m: ${data.cpu.load1.toFixed(2)}` : null].filter(Boolean).join(' · ')}</div>
          </div>
          <div className="card">
            <div className="card-head"><MemoryStick size={16}/>{t('status.memory')}</div>
            <div className="card-val">{pct(data.memory?.used_percent)}</div>
            <Meter value={data.memory?.used_percent} warning={pressure === 'warn' || pressure === 'critical'}/>
            <div className="sub">{bytes(data.memory?.used)} / {bytes(data.memory?.total)}</div>
            <Detail label={t('data.status.pressure')} value={<span className={pressure === 'warn' || pressure === 'critical' ? 'data-warning' : ''}>{pressureKey ? t(pressureKey) : unknown}</span>}/>
            <Detail label={t('data.status.swap')} value={`${bytes(data.memory?.swap_used)} / ${bytes(data.memory?.swap_total)}`}/>
          </div>
          {(data.gpu ?? []).map((gpu, index) => <div className="card" key={`${gpu.name}-${index}`}>
            <div className="card-head"><Cpu size={16}/>{gpu.name || t('data.status.gpu')}</div>
            <div className="card-val">{pct(gpu.usage)}</div>
            <Meter value={gpu.usage}/>
            <div className="sub">{positive(gpu.core_count) ? t('status.cores', {n: gpu.core_count}) : ''}</div>
            {positive(gpu.memory_total) && <div className="sub">{bytes(gpu.memory_used)} / {bytes(gpu.memory_total)}</div>}
            {gpu.note && <span className="sub" title={gpu.note}>{gpu.note}</span>}
          </div>)}
        </div>

        <section className="section">
          <h2><HardDrive size={15}/>{t('data.status.disks')}</h2>
          <div className="cards data-metric-grid">
            {(data.disks ?? []).length === 0 && <p className="muted">{unknown}</p>}
            {(data.disks ?? []).map((disk, index) => <div className="card" data-testid="status-disk" key={`${disk.mount}-${index}`}>
              <div className="card-head" title={disk.mount}><HardDrive size={15}/><strong>{disk.mount || unknown}</strong></div>
              <div className="sub">{[disk.mount === '/' ? t('data.status.bootMount') : null, disk.external === true ? t('data.status.external') : disk.external === false ? t('data.status.internal') : unknown, disk.fstype].filter(Boolean).join(' · ')}</div>
              <div className={`card-val ${finite(disk.used_percent) && disk.used_percent >= 90 ? 'data-warning' : ''}`}>{pct(disk.used_percent)}</div>
              <Meter value={disk.used_percent} warning={finite(disk.used_percent) && disk.used_percent >= 90}/>
              <div className="sub">{bytes(disk.used)} / {bytes(disk.total)}</div>
              <Detail label={t('data.status.available')} value={finite(disk.total) && finite(disk.used) && disk.total >= disk.used ? bytes(disk.total - disk.used) : unknown}/>
              {disk.fstype?.toLowerCase().includes('apfs') && <Detail label={t('data.status.purgeable')} value={positive(disk.purgeable) ? bytes(disk.purgeable) : unknown}/>}
              {disk.smart_status && <Detail label={t('data.status.smart')} value={disk.smart_status}/>}
            </div>)}
          </div>
        </section>

        <section className="section">
          <h2><Network size={15}/>{t('data.status.networks')}</h2>
          <div className="cards data-metric-grid">
            {(data.network ?? []).map((net, index) => <div className="card" key={`${net.name}-${index}`}>
              <div className="card-head"><Network size={15}/>{net.name || unknown}</div>
              <div className="card-val">↓ {number(net.rx_rate_mbs, ' MB/s', 2)}</div>
              <div className="sub">↑ {number(net.tx_rate_mbs, ' MB/s', 2)}</div>
              {net.ip && <span className="sub">{net.ip}</span>}
            </div>)}
            <div className="card">
              <div className="card-head"><Network size={15}/>{t('data.status.proxy')}</div>
              <strong>{data.proxy?.enabled === true ? data.proxy.type === 'TUN' ? 'TUN' : t('data.status.proxyDetected') : data.proxy?.enabled === false ? t('data.status.proxyNotDetected') : unknown}</strong>
              {data.proxy?.enabled === true && <span>{data.proxy.type === 'TUN' ? t('data.status.tunnel') : data.proxy.type || unknown}</span>}
              {data.proxy?.enabled === true && data.proxy.host && <span className="sub">{data.proxy.host}</span>}
            </div>
          </div>
        </section>
        <section className="section">
          <h2><Thermometer size={15}/>{t('data.status.thermal')}</h2>
          <div className="cards data-metric-grid">
            <div className="card">
              <Detail label={t('data.status.cpuTemp')} value={temp(data.thermal?.cpu_temp)}/>
              <Detail label={t('data.status.gpuTemp')} value={temp(data.thermal?.gpu_temp)}/>
              <Detail label={t('data.status.batteryTemp')} value={temp(data.thermal?.battery_temp)}/>
              <Detail label={t('data.status.power')} value={power(data.thermal?.system_power)}/>
              <Detail label={t('data.status.fan')} value={positive(data.thermal?.fan_count) && finite(data.thermal?.fan_speed) ? number(data.thermal.fan_speed, ' RPM', 0) : unknown}/>
            </div>
            {(data.batteries ?? []).map((bat, index) => <div className="card" key={index}>
              <div className="card-head"><Battery size={15}/>{t('status.battery')}{(data.batteries?.length ?? 0) > 1 ? ` ${index + 1}` : ''}</div>
              <div className="card-val">{pct(bat.percent)}</div>
              <Meter value={bat.percent} warning={finite(bat.percent) && bat.percent < 20}/>
              <div className="sub">{[bat.status, bat.time_left].filter(Boolean).join(' · ')}</div>
              <Detail label={t('data.status.batteryHealth')} value={bat.health || unknown}/>
              <Detail label={t('data.status.cycles')} value={number(bat.cycle_count, '', 0)}/>
              <Detail label={t('data.status.capacity')} value={positive(bat.capacity) ? pct(bat.capacity) : unknown}/>
            </div>)}
          </div>
        </section>
        <section className="section">
          <h2><Trash2 size={15}/>{t('status.trash')}</h2>
          <div className="card data-trash-row">
            <div className="card-val">{finite(data.trash_size) && data.trash_approx ? '~' : ''}{bytes(data.trash_size)}</div>
            {data.trash_approx && <span className="sub">{t('data.status.trashApprox')}</span>}
            <button className="ghost data-inline-action" onClick={() => void showTrash()}><Trash2 size={14}/>{t('history.trash')}</button>
          </div>
        </section>
        {data.top_processes && data.top_processes.length > 0 && <section className="section">
          <h2>{t('status.processes')}</h2>
          {procTime && <p className="sub">{t('data.status.processTime', {time: procTime})}</p>}
          {data.process_stale && <p className="banner data-warning">{t('data.status.processStale')}</p>}
          <table className="list"><tbody>{data.top_processes.slice(0, 12).map(p => <tr key={p.pid}>
            <td><span className="name">{p.name}</span> <span className="muted">#{p.pid}</span></td>
            <td className="num">{number(p.cpu, '% CPU')}</td>
            <td className="num">{bytes(p.memory_bytes)}</td>
          </tr>)}</tbody></table>
        </section>}
        <p className="sub">{t('data.status.dataSource')}</p>
      </div>}
  </Page>
}
