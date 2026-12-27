import { useEffect, useState } from 'react'
import { getVersion } from '@tauri-apps/api/app'
import { Download, ExternalLink, RefreshCw } from 'lucide-react'
import logo from '../logo.png'
import {
  engineInfo,
  formatBytes,
  openLink,
} from '../api'
import { officialUrl, useI18n, type Lang } from '../i18n'
import { Modal, Page } from '../ui'
import { useTask } from '../task'
import { useUpdate } from '../update'

const RELEASES = 'https://github.com/rememberber/MooMole/releases'

export function SettingsPage() {
  const { lang, setLang, t } = useI18n()
  const [appVer, setAppVer] = useState('')
  const [engineVer, setEngineVer] = useState<string | null>(null)
  const { state: task } = useTask()
  const { checking, checked, available, progress, ready, installing, error, recovery,
    autoCheck, autoDownload, setAutoCheck, setAutoDownload, check, download, install } = useUpdate()
  const [confirmRestart, setConfirmRestart] = useState(false)

  useEffect(() => {
    getVersion().then(setAppVer).catch(() => {})
    engineInfo().then((i) => setEngineVer(i.version)).catch(() => {})
  }, [])

  return (
    <Page title={t('nav.settings')}>
      <div className="settings">
        <div className="setting-group">
          <div className="setting-row">
            <span>{t('settings.language')}</span>
            <select value={lang} onChange={(e) => setLang(e.target.value as Lang)}>
              <option value="zh-CN">简体中文</option>
              <option value="en">English</option>
              <option value="ja">日本語</option>
            </select>
          </div>
          <div className="setting-row">
            <span>{t('settings.version')}</span>
            <span className="muted">MooMole {appVer}</span>
          </div>
          <div className="setting-row">
            <span>{t('settings.engine')}</span>
            <span className="muted">Mole CLI {engineVer ?? '—'}</span>
          </div>
        </div>

        <div className="setting-group">
          <div className="setting-row">
            <label htmlFor="auto-check">{t('settings.autoCheck')}</label>
            <input id="auto-check" type="checkbox" checked={autoCheck} onChange={(e) => setAutoCheck(e.target.checked)} />
          </div>
          <div className="setting-row">
            <label htmlFor="auto-download">{t('settings.autoDownload')}</label>
            <input id="auto-download" type="checkbox" checked={autoDownload} onChange={(e) => setAutoDownload(e.target.checked)} />
          </div>
          <div className="setting-row">
            <span>
              {available
                ? t('settings.available', { v: available.version })
                : checked
                  ? t('settings.latest')
                  : t('settings.update')}
            </span>
            <div className="row-actions">
              {ready && available?.autoInstall ? (
                <button className="primary" disabled={checking || installing || task.running} onClick={() => setConfirmRestart(true)}>
                  {installing ? t('settings.preparing') : t('settings.install')}
                </button>
              ) : available?.autoInstall ? (
                <button className="primary" disabled={checking || progress != null || installing} onClick={download}>
                  <Download size={14} />{' '}
                  {progress != null
                    ? t('settings.downloading', { p: progress })
                    : `${t('settings.download')} (${formatBytes(available.asset.size)})`}
                </button>
              ) : (
                <button disabled={checking} onClick={check}>
                  <RefreshCw size={14} className={checking ? 'spin' : ''} />{' '}
                  {checking ? t('settings.checking') : t('settings.update')}
                </button>
              )}
              <button className="ghost" onClick={() => openLink(available?.releaseUrl || RELEASES)}>
                <ExternalLink size={14} /> {t('settings.releases')}
              </button>
            </div>
          </div>
          {ready && available?.autoInstall && <p className="setting-note">{t('settings.installHint')}</p>}
          {available && !available.autoInstall && <p className="setting-note">{t('settings.manualHint')}</p>}
          {task.running && ready && <p className="setting-note">{t('common.busy')}</p>}
          {error && <p className="setting-note error">{error}</p>}
          {recovery && <p className="setting-note error">{recovery}</p>}
        </div>

        <div className="setting-group about">
          <div className="about-head">
            <img src={logo} alt="" />
            <div>
              <h2>MooMole</h2>
              <div className="sub">{t('settings.about')}</div>
            </div>
          </div>
          <p>{t('settings.disclaimer')}</p>
          <p>
            {t('settings.thanks')}{' '}
            <a
              href={officialUrl(lang)}
              onClick={(e) => {
                e.preventDefault()
                openLink(officialUrl(lang))
              }}
            >
              {officialUrl(lang)}
            </a>
          </p>
        </div>
      </div>
      {confirmRestart && (
        <Modal title={t('settings.install')} confirm={t('settings.install')}
          onConfirm={() => { setConfirmRestart(false); void install() }}
          onCancel={() => setConfirmRestart(false)}>
          <p>{t('settings.confirmRestart')}</p>
        </Modal>
      )}
    </Page>
  )
}
