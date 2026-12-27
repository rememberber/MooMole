import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { listen } from '@tauri-apps/api/event'
import { Activity, CircleAlert, HardDrive, History, Loader2, PackageX, PanelLeftClose, PanelLeftOpen, Settings, Sparkles, Wrench, X } from 'lucide-react'
import logo from './logo.png'
import { detectLang, I18n, translator, useI18n, type Key, type Lang } from './i18n'
import { TaskProvider, useTask } from './task'
import { UpdateProvider, useUpdate } from './update'
import { AnalyzePage } from './pages/AnalyzePage'
import { CommandPage } from './pages/CommandPage'
import { HistoryPage } from './pages/HistoryPage'
import { SettingsPage } from './pages/SettingsPage'
import { StatusPage } from './pages/StatusPage'
import { UninstallPage } from './pages/UninstallPage'

type Nav = 'clean' | 'uninstall' | 'optimize' | 'analyze' | 'status' | 'history' | 'settings'
const navigation: { id: Nav; icon: ReactNode }[] = [
  { id: 'clean', icon: <Sparkles size={17} /> },
  { id: 'uninstall', icon: <PackageX size={17} /> },
  { id: 'optimize', icon: <Wrench size={17} /> },
  { id: 'analyze', icon: <HardDrive size={17} /> },
  { id: 'status', icon: <Activity size={17} /> },
  { id: 'history', icon: <History size={17} /> },
  { id: 'settings', icon: <Settings size={17} /> },
]
function storedSidebar() {
  try { return localStorage.getItem('sidebar.collapsed') === 'true' } catch { return false }
}
function Shell() {
  const { t } = useI18n()
  const { state } = useTask()
  const update = useUpdate()
  const [nav, setNav] = useState<Nav>('clean')
  const [collapsed, setCollapsed] = useState(storedSidebar)
  const [blocked, setBlocked] = useState(false)
  const updateLabel = update.recovery ? t('task.updateRecovery') : update.ready ? t('task.updateReady') : update.available ? t('task.updateAvailable') : null
  const owner = state.owner
  const taskName = owner ? t(`nav.${owner}` as Key) : ''
  const taskMode = state.task?.kind === 'moleCliManage' ? t('cli.title') : state.task?.kind === 'whitelist' ? t('task.whitelist') : state.task && 'dryRun' in state.task && state.task.dryRun ? t('task.preview') : t('task.execute')

  useEffect(() => {
    let alive = true
    const off = listen('operation-exit-blocked', () => { if (alive) setBlocked(true) })
    void off.catch(() => {})
    return () => { alive = false; void off.then(f => f()).catch(() => {}) }
  }, [])
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target instanceof HTMLElement ? event.target : null
      if (!event.metaKey || event.ctrlKey || event.altKey || event.shiftKey || target?.closest('input,textarea,select,[contenteditable=true],.xterm') || document.querySelector('[aria-modal=true]')) return
      const index = Number(event.key) - 1
      if (!Number.isInteger(index) || index < 0 || index >= navigation.length) return
      event.preventDefault()
      setNav(navigation[index].id)
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [])
  const toggleSidebar = () => setCollapsed(prev => {
    const next = !prev
    try { localStorage.setItem('sidebar.collapsed', String(next)) } catch { /* not persisted */ }
    return next
  })

  return (
    <div className={`shell${collapsed ? ' sidebar-collapsed' : ''}`}>
      <aside className="sidebar">
        <div className="drag-bar" data-tauri-drag-region />
        <div className="brand" data-tauri-drag-region>
          <img src={logo} alt="" data-tauri-drag-region />
          <span data-tauri-drag-region>MooMole</span>
          <button className="sidebar-toggle ghost icon" title={collapsed ? t('nav.expand') : t('nav.collapse')} aria-label={collapsed ? t('nav.expand') : t('nav.collapse')} aria-expanded={!collapsed} onClick={toggleSidebar}>
            {collapsed ? <PanelLeftOpen size={15} /> : <PanelLeftClose size={15} />}
          </button>
        </div>
        <NavList label={t('nav.maintenance')} items={navigation.slice(0, 3)} current={nav} active={state.running ? owner : null} onSelect={setNav} />
        <NavList label={t('nav.monitor')} items={navigation.slice(3, 5)} current={nav} active={null} onSelect={setNav} />
        <div className="spacer" />
        {owner && (state.running || owner !== nav) && <button className="task-summary" title={t('task.open')} aria-label={`${t(state.running ? 'task.runningTitle' : 'task.finishedTitle', { name: taskName })} / ${t('task.open')}`} onClick={() => setNav(owner)}>
          {state.running ? <Loader2 size={16} className="spin" aria-hidden /> : <Activity size={16} aria-hidden />}
          <span><strong>{t(state.running ? 'task.runningTitle' : 'task.finishedTitle', { name: taskName })}</strong><small>{taskMode} · {t('task.open')}</small></span>
        </button>}
        <NavList label={t('nav.preferences')} items={navigation.slice(5)} current={nav} active={updateLabel ? 'settings' : null} updateLabel={updateLabel} onSelect={setNav} />
      </aside>
      <main className="main" id="main-content">
        {nav === 'clean' && <CommandPage key="clean" kind="clean" icon={<Sparkles size={38} />} extra="clean.whitelist" />}
        {nav === 'uninstall' && <UninstallPage />}
        {nav === 'optimize' && <CommandPage key="optimize" kind="optimize" icon={<Wrench size={38} />} />}
        {nav === 'analyze' && <AnalyzePage />}
        {nav === 'status' && <StatusPage />}
        {nav === 'history' && <HistoryPage />}
        {nav === 'settings' && <SettingsPage />}
      </main>
      {blocked && <div role="alert" className="shell-notice">
        <CircleAlert size={20} aria-hidden />
        <div><strong>{t('task.exitBlockedTitle')}</strong><p>{t('task.exitBlocked')}</p></div>
        {owner && state.running && <button onClick={() => { setNav(owner); setBlocked(false) }}>{t('task.open')}</button>}
        <button className="icon ghost" aria-label={t('task.dismiss')} title={t('task.dismiss')} onClick={() => setBlocked(false)}><X size={15} /></button>
      </div>}
    </div>
  )
}
function NavList({ label, items, current, active, updateLabel, onSelect }: {
  label: string; items: { id: Nav; icon: ReactNode }[]; current: Nav; active: string | null; updateLabel?: string | null; onSelect: (id: Nav) => void
}) {
  const { t } = useI18n()
  return <nav className="nav" aria-label={label}>
    <div className="nav-heading" aria-hidden>{label}</div>
    {items.map(item => {
      const name = t(`nav.${item.id}` as Key)
      const index = navigation.findIndex(n => n.id === item.id) + 1
      const badge = item.id === 'settings' ? updateLabel : null
      return <button key={item.id} className={`nav-item${current === item.id ? ' active' : ''}`} aria-current={current === item.id ? 'page' : undefined} aria-label={badge ? `${name}, ${badge}` : name} title={`${name} (⌘${index})${badge ? ' · ' + badge : ''}`} onClick={() => onSelect(item.id)}>
        <span className="nav-icon" aria-hidden>{item.icon}</span><span className="nav-name">{name}</span>{active === item.id && <span className="dot" aria-hidden />}
      </button>
    })}
  </nav>
}
export function App() {
  const [lang, setLangState] = useState<Lang>(detectLang)
  useEffect(() => { document.documentElement.lang = lang }, [lang])
  const value = useMemo(() => ({
    lang, t: translator(lang),
    setLang: (l: Lang) => {
      try { localStorage.setItem('lang', l) } catch { /* still change the current session */ }
      setLangState(l)
    },
  }), [lang])
  return <I18n.Provider value={value}><TaskProvider><UpdateProvider><Shell /></UpdateProvider></TaskProvider></I18n.Provider>
}
