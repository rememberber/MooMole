import { useEffect, useState } from 'react'
import { getVersion } from '@tauri-apps/api/app'
import { listen } from '@tauri-apps/api/event'
import { Download, ExternalLink, RefreshCw } from 'lucide-react'
import logo from '../logo.png'
import {
  engineInfo,
  errorText,
  formatBytes,
  openLink,
  updateCheck,
  updateDownload,
  updateInstall,
  type Update,
} from '../api'
import { officialUrl, useI18n, type Lang } from '../i18n'
import { Page } from '../ui'

const RELEASES = 'https://github.com/rememberber/MooMole/releases'

export function SettingsPage() {
  const { lang, setLang, t } = useI18n()
  const [appVer, setAppVer] = useState('')
  const [engineVer, setEngineVer] = useState<string | null>(null)
  const [checking, setChecking] = useState(false)
  const [checked, setChecked] = useState(false)
  const [available, setAvailable] = useState<Update | null>(null)
  const [progress, setProgress] = useState<number | null>(null)
  const [ready, setReady] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    getVersion().then(setAppVer).catch(() => {})
    engineInfo()
      .then((i) => setEngineVer(i.version))
      .catch(() => {})
    const off = listen<[number, number]>('update-progress', (e) => {
      const [done, total] = e.payload
      setProgress(total > 0 ? Math.round((done / total) * 100) : 0)
    })
    return () => {
      off.then((fn) => fn())
    }
  }, [])

  const check = async () => {
    setChecking(true)
    setError(null)
    setReady(false)
    try {
      setAvailable(await updateCheck())
      setChecked(true)
    } catch (e) {
      setError(errorText(e))
    } finally {
      setChecking(false)
    }
  }

  const download = async () => {
    setError(null)
    setProgress(0)
    try {
      await updateDownload()
      setReady(true)
    } catch (e) {
      setError(errorText(e))
    } finally {
      setProgress(null)
    }
  }

  const install = async () => {
    setError(null)
    try {
      await updateInstall()
    } catch (e) {
      setError(errorText(e))
    }
  }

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
            <span>
              {available
                ? t('settings.available', { v: available.version })
                : checked
                  ? t('settings.latest')
                  : t('settings.update')}
            </span>
            <div className="row-actions">
              {ready ? (
                <button className="primary" onClick={install}>
                  {t('settings.install')}
                </button>
              ) : available ? (
                <button className="primary" disabled={progress != null} onClick={download}>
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
          {ready && <p className="setting-note">{t('settings.installHint')}</p>}
          {error && <p className="setting-note error">{error}</p>}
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
    </Page>
  )
}
