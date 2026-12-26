import { useCallback, useEffect, useState } from 'react'
import { Activity, Battery, Cpu, HardDrive, MemoryStick, Network, RefreshCw, Trash2 } from 'lucide-react'
import { errorText, formatBytes, openTrash, query } from '../api'
import { useI18n } from '../i18n'
import { Empty, Page, Spinner } from '../ui'

interface StatusData {
  host?: string
  uptime?: string
  hardware?: { model?: string; cpu_model?: string; total_ram?: string; os_version?: string }
  health_score?: number
  health_score_msg?: string
  cpu?: { usage?: number; core_count?: number; load1?: number; load5?: number; load15?: number }
  memory?: { used?: number; total?: number; used_percent?: number; swap_used?: number; pressure?: string }
  disks?: { mount: string; used: number; total: number; used_percent: number; external?: boolean }[]
  network?: { name: string; rx_rate_mbs: number; tx_rate_mbs: number; ip?: string }[]
  batteries?: { percent: number; status?: string; time_left?: string }[] | null
  trash_size?: number
  top_processes?: { pid: number; name: string; cpu: number; memory: number; memory_bytes: number }[]
}

export function StatusPage() {
  const { t } = useI18n()
  const [data, setData] = useState<StatusData | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const res = await query<StatusData>({ kind: 'status' })
      setData(res)
      setError(null)
    } catch (e) {
      setError(errorText(e))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    load()
    const id = setInterval(load, 5000)
    return () => clearInterval(id)
  }, [load])

  const disk = data?.disks?.find((d) => !d.external) ?? data?.disks?.[0]
  const net = data?.network?.find((n) => n.ip) ?? data?.network?.[0]
  const bat = data?.batteries?.[0]

  return (
    <Page
      title={t('nav.status')}
      actions={
        <button className="icon" title={t('common.refresh')} disabled={loading} onClick={load}>
          <RefreshCw size={14} className={loading ? 'spin' : ''} />
        </button>
      }
    >
      {error && !data ? (
        <Empty icon={<Activity size={36} />}>
          <p className="error">{error}</p>
        </Empty>
      ) : !data ? (
        <Spinner label={t('common.loading')} />
      ) : (
        <div className="stack">
          <div className="hero-row">
            <div>
              <div className="hero-title">
                {data.hardware?.model ?? data.host ?? 'Mac'}
                {data.hardware?.cpu_model && <span className="muted"> · {data.hardware.cpu_model}</span>}
              </div>
              <div className="sub">
                {[data.hardware?.os_version, data.uptime && t('status.uptime', { t: data.uptime })]
                  .filter(Boolean)
                  .join(' · ')}
              </div>
            </div>
            {data.health_score != null && (
              <div className="score">
                <span className="score-num">{data.health_score}</span>
                <span className="score-label">{data.health_score_msg ?? t('status.health')}</span>
              </div>
            )}
          </div>

          <div className="cards">
            <div className="card">
              <div className="card-head">
                <Cpu size={15} /> {t('status.cpu')}
              </div>
              <div className="card-val">{(data.cpu?.usage ?? 0).toFixed(1)}%</div>
              <div className="bar">
                <div className="bar-fill" style={{ width: `${Math.min(100, data.cpu?.usage ?? 0)}%` }} />
              </div>
              <div className="sub">
                {data.cpu?.core_count ? t('status.cores', { n: data.cpu.core_count }) : ''}
                {data.cpu?.load1 != null ? ` · ${data.cpu.load1.toFixed(2)}` : ''}
              </div>
            </div>

            <div className="card">
              <div className="card-head">
                <MemoryStick size={15} /> {t('status.memory')}
              </div>
              <div className="card-val">{(data.memory?.used_percent ?? 0).toFixed(1)}%</div>
              <div className="bar">
                <div className="bar-fill" style={{ width: `${Math.min(100, data.memory?.used_percent ?? 0)}%` }} />
              </div>
              <div className="sub">
                {formatBytes(data.memory?.used)} / {formatBytes(data.memory?.total)}
              </div>
            </div>

            {disk && (
              <div className="card">
                <div className="card-head">
                  <HardDrive size={15} /> {t('status.disk')}
                </div>
                <div className="card-val">{disk.used_percent.toFixed(1)}%</div>
                <div className="bar">
                  <div className="bar-fill" style={{ width: `${Math.min(100, disk.used_percent)}%` }} />
                </div>
                <div className="sub">
                  {formatBytes(disk.used)} / {formatBytes(disk.total)}
                </div>
              </div>
            )}

            {net && (
              <div className="card">
                <div className="card-head">
                  <Network size={15} /> {t('status.network')}
                </div>
                <div className="card-val">
                  ↓ {net.rx_rate_mbs.toFixed(2)} <span className="unit">MB/s</span>
                </div>
                <div className="sub">
                  ↑ {net.tx_rate_mbs.toFixed(2)} MB/s{net.ip ? ` · ${net.ip}` : ''}
                </div>
              </div>
            )}

            {bat && (
              <div className="card">
                <div className="card-head">
                  <Battery size={15} /> {t('status.battery')}
                </div>
                <div className="card-val">{bat.percent}%</div>
                <div className="sub">{bat.status ?? ''}</div>
              </div>
            )}

            <div className="card clickable" onClick={() => openTrash()}>
              <div className="card-head">
                <Trash2 size={15} /> {t('status.trash')}
              </div>
              <div className="card-val">{formatBytes(data.trash_size ?? 0)}</div>
              <div className="sub">{t('history.trash')}</div>
            </div>
          </div>

          {data.top_processes && data.top_processes.length > 0 && (
            <div className="section">
              <h2>{t('status.processes')}</h2>
              <table className="list">
                <tbody>
                  {data.top_processes.slice(0, 8).map((p) => (
                    <tr key={p.pid}>
                      <td>
                        <span className="name">{p.name}</span>
                        <span className="muted"> #{p.pid}</span>
                      </td>
                      <td className="num">{p.cpu.toFixed(1)}% CPU</td>
                      <td className="num">{formatBytes(p.memory_bytes)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </Page>
  )
}
