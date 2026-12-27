import { useEffect, useState } from 'react'
import { getVersion } from '@tauri-apps/api/app'
import { invoke } from '@tauri-apps/api/core'
import { CircleAlert, CircleCheck, Download, ExternalLink, RefreshCw, ShieldCheck } from 'lucide-react'
import logo from '../logo.png'
import { engineInfo, errorText, formatBytes, openLink } from '../api'
import { officialUrl, useI18n, type Lang } from '../i18n'
import { Modal, Page } from '../ui'
import { useTask } from '../task'
import { updateIdentity, useUpdate } from '../update'
import { MoleCliSection } from './MoleCliSection'

const RELEASES = 'https://github.com/rememberber/MooMole/releases'

export function SettingsPage() {
  const { lang, setLang, t } = useI18n()
  const [appVer, setAppVer] = useState('')
  const [engineVer, setEngineVer] = useState<string | null>(null)
  const { state: task } = useTask()
  const { checking, checked, available, downloadProgress, ready, installing, failure, lastChecked, lastCheckFailed, recovery,
    autoCheck, autoDownload, setAutoCheck, setAutoDownload, check, download, install } = useUpdate()
  const [confirmRestart, setConfirmRestart] = useState<string | null>(null)
  const [nativeBusy, setNativeBusy] = useState<boolean | null>(null)
  const [linkError, setLinkError] = useState<string | null>(null)
  const identity = updateIdentity(available)
  const working = checking || !!downloadProgress || installing
  const taskBusy = task.running || nativeBusy === true
  const blocked = nativeBusy !== false || task.running

  useEffect(() => {
    let alive = true
    getVersion().then(v => { if (alive) setAppVer(v) }).catch(() => {})
    engineInfo().then(i => { if (alive) setEngineVer(i.version) }).catch(() => {})
    return () => { alive = false }
  }, [])

  // Native reports both PTY tasks and active read-only scans. Stop polling
  // when there is no verified package to install or Settings is unmounted.
  useEffect(() => {
    if (!ready || !available?.autoInstall) return
    let alive = true
    let pending = false
    setNativeBusy(null)
    const refresh = async () => {
      if (pending) return
      pending = true
      try {
        const value = await invoke<boolean>('operation_busy')
        if (alive) setNativeBusy(typeof value === 'boolean' ? value : null)
      } catch { if (alive) setNativeBusy(null) }
      finally { pending = false }
    }
    void refresh()
    const timer = window.setInterval(refresh, 1000)
    return () => { alive = false; clearInterval(timer) }
  }, [ready, available?.autoInstall, identity])

  useEffect(() => {
    if (confirmRestart && (!ready || !available?.autoInstall || confirmRestart !== identity)) {
      setConfirmRestart(null)
    }
  }, [confirmRestart, identity, available?.autoInstall, ready])

  const date = (timestamp: number) => new Intl.DateTimeFormat(lang, {
    dateStyle: 'short', timeStyle: 'short',
  }).format(timestamp)

  const link = async (url: string) => {
    setLinkError(null)
    try { await openLink(url) } catch (e) { setLinkError(errorText(e)) }
  }

  const failedCheck = lastCheckFailed !== null
  const title = installing
    ? t('settings.preparing')
    : checking
      ? t('settings.checking')
      : ready && available?.autoInstall
        ? t('settings.ready', { v: available.version })
        : available
          ? t('settings.available', { v: available.version })
          : failedCheck
            ? t('settings.checkFailed')
            : checked
              ? t('settings.latest')
              : t('settings.notChecked')
  const canConfirm = !!confirmRestart && confirmRestart === identity && ready && !!available?.autoInstall && !working && !blocked

  return (
    <Page title={t('nav.settings')}>
      <div className="settings settings-modern">
        <section className="setting-section" aria-labelledby="general-heading">
          <h2 id="general-heading">{t('settings.general')}</h2>
          <div className="setting-group">
            <div className="setting-row">
              <label htmlFor="settings-lang">{t('settings.language')}</label>
              <select id="settings-lang" value={lang} onChange={(e) => setLang(e.target.value as Lang)}>
                <option value="zh-CN">简体中文</option>
                <option value="en">English</option>
                <option value="ja">日本語</option>
              </select>
            </div>
            <div className="setting-row">
              <span>{t('settings.version')}</span>
              <span className="muted settings-value">MooMole {appVer || '—'}</span>
            </div>
          </div>
        </section>

        <MoleCliSection bundledVersion={engineVer} disabled={working} />

        <section className="setting-section" aria-labelledby="updates-heading">
          <h2 id="updates-heading">{t('settings.softwareUpdate')}</h2>
          <div className="setting-group update-card">
            <div className="update-status-row">
              <div className="update-status-icon" aria-hidden="true">
                {ready || (checked && !available && !failedCheck) ? <CircleCheck size={24} /> : <ShieldCheck size={24} />}
              </div>
              <div className="update-status-text" role="status" aria-live="polite">
                <strong>{title}</strong>
                <div className="sub">{t('settings.lastChecked')}: {lastChecked ? date(lastChecked) : t('settings.never')}</div>
                {lastCheckFailed && <div className="sub error">{t('settings.lastCheckFailed')}: {date(lastCheckFailed)}</div>}
                {available && <div className="sub">{t('settings.packageSize', { size: formatBytes(available.asset.size) })}</div>}
              </div>
              <button disabled={working} onClick={check} className="update-check-button">
                <RefreshCw size={14} className={checking ? 'spin' : ''} aria-hidden="true" />
                {checking ? t('settings.checking') : failedCheck && !available ? t('settings.retryCheck') : t('settings.update')}
              </button>
            </div>
            {available && (
              <>
                <div className="update-details">
                  {downloadProgress && (
                    <div className="update-progress" role="status" aria-live="polite">
                      <div className="update-progress-caption">
                        <strong>{t('settings.downloading', { p: downloadProgress.percent })}</strong>
                        <span className="muted">{formatBytes(downloadProgress.received)} / {formatBytes(downloadProgress.total)}</span>
                      </div>
                      <progress aria-label={t('settings.downloading', { p: downloadProgress.percent })}
                        value={downloadProgress.received} max={downloadProgress.total} />
                    </div>
                  )}
                  {ready && available.autoInstall && <p className="update-hint"><ShieldCheck size={16} aria-hidden="true" />{t('settings.installHint')}</p>}
                  {!available.autoInstall && <p className="setting-note">{t('settings.manualHint')}</p>}
                  {ready && available.autoInstall && blocked && !installing && (
                    <p className="update-hint update-warning" role="status"><CircleAlert size={16} aria-hidden="true" />
                      {taskBusy ? t('common.busy') : t('settings.checkingTasks')}
                    </p>
                  )}
                  {failedCheck && <p className="update-hint"><CircleAlert size={16} aria-hidden="true" />{t('settings.previousUpdate')}</p>}
                  <div className="update-actions">
                    {ready && available.autoInstall ? (
                      <button className="primary" disabled={working || blocked} onClick={() => {
                        if (!identity || blocked || working) return
                        setConfirmRestart(identity)
                      }}>{installing ? t('settings.preparing') : failure?.kind === 'install' ? t('settings.retryInstall') : t('settings.install')}</button>
                    ) : available.autoInstall ? (
                      <button className="primary" disabled={working} onClick={download}>
                        <Download size={14} aria-hidden="true" />{downloadProgress ? t('settings.downloading', { p: downloadProgress.percent }) :
                          failure?.kind === 'download' ? t('settings.retryDownload') : t('settings.download')}
                      </button>
                    ) : null}
                    <button className="ghost" onClick={() => void link(available.releaseUrl || RELEASES)}>
                      <ExternalLink size={14} aria-hidden="true" />{t('settings.releases')}
                    </button>
                  </div>
                </div>
                {available.notes.trim() && (
                  <details className="update-release-notes" open>
                    <summary>{t('settings.releaseNotes')}</summary>
                    <div className="update-note-text">{available.notes}</div>
                  </details>
                )}
              </>
            )}
            {!available && <div className="update-details">
              <button className="ghost" onClick={() => void link(RELEASES)}>
                <ExternalLink size={14} aria-hidden="true" />{t('settings.releases')}
              </button>
            </div>}
            {failure && <div className="update-feedback update-warning" role="alert">
              <CircleAlert size={16} aria-hidden="true" />
              <div><strong>{t(failure.kind === 'check' ? 'settings.checkFailed' : failure.kind === 'download' ? 'settings.downloadFailed' : 'settings.installFailed')}</strong>
                <div className="update-error-text">{failure.message}</div>
              </div>
            </div>}
            {recovery && <div className="update-feedback update-warning" role="alert">
              <CircleAlert size={16} aria-hidden="true" /><div><strong>{t('settings.recovery')}</strong><div className="update-error-text">{recovery}</div></div>
            </div>}
            {linkError && <p className="setting-note error" role="alert">{linkError}</p>}
          </div>
          <div className="setting-group">
            <div className="setting-row setting-row-description">
              <div>
                <label htmlFor="auto-check">{t('settings.autoCheck')}</label>
                <p>{t('settings.autoCheckDesc')}</p>
              </div>
              <input id="auto-check" className="settings-switch" type="checkbox" role="switch" checked={autoCheck} onChange={(e) => setAutoCheck(e.target.checked)} />
            </div>
            <div className="setting-row setting-row-description">
              <div>
                <label htmlFor="auto-download">{t('settings.autoDownload')}</label>
                <p>{autoCheck ? t('settings.autoDownloadDesc') : t('settings.autoDownloadDisabled')}</p>
              </div>
              <input id="auto-download" className="settings-switch" type="checkbox" role="switch" checked={autoCheck && autoDownload} disabled={!autoCheck} onChange={(e) => setAutoDownload(e.target.checked)} />
            </div>
          </div>
        </section>

        <section className="setting-section" aria-labelledby="about-heading">
          <h2 id="about-heading">{t('settings.about')}</h2>
          <div className="setting-group about">
            <div className="about-head">
              <img src={logo} alt="" />
              <div>
                <h2>MooMole</h2>
                <div className="sub">{appVer || '—'}</div>
              </div>
            </div>
            <p>{t('settings.disclaimer')}</p>
            <p>{t('settings.thanks')}{' '}
              <a href={officialUrl(lang)} onClick={(e) => { e.preventDefault(); void link(officialUrl(lang)) }}>{officialUrl(lang)}</a>
            </p>
            {linkError && <p className="error" role="alert">{linkError}</p>}
          </div>
        </section>
      </div>
      {confirmRestart && confirmRestart === identity && ready && available?.autoInstall && (
        <Modal title={t('settings.install')} confirm={t('settings.install')} confirmDisabled={!canConfirm}
          onConfirm={() => {
            if (!canConfirm || !confirmRestart) return
            const expected = confirmRestart
            setConfirmRestart(null)
            void install(expected)
          }}
          onCancel={() => setConfirmRestart(null)}>
          <p>{t('settings.confirmRestart')}</p>
          <p className="muted">{t('settings.available', { v: available.version })}</p>
          {blocked && <p className="error" role="status">{taskBusy ? t('common.busy') : t('settings.checkingTasks')}</p>}
        </Modal>
      )}
    </Page>
  )
}
