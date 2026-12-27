import { useMemo, useState, type ReactNode } from 'react'
import { Activity, HardDrive, History, PackageX, Settings, Sparkles, Wrench } from 'lucide-react'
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

const primary: { id: Nav; icon: ReactNode }[] = [
  { id: 'clean', icon: <Sparkles size={16} /> },
  { id: 'uninstall', icon: <PackageX size={16} /> },
  { id: 'optimize', icon: <Wrench size={16} /> },
  { id: 'analyze', icon: <HardDrive size={16} /> },
  { id: 'status', icon: <Activity size={16} /> },
]

const secondary: { id: Nav; icon: ReactNode }[] = [
  { id: 'history', icon: <History size={16} /> },
  { id: 'settings', icon: <Settings size={16} /> },
]

function Shell() {
  const { state } = useTask()
  const update = useUpdate()
  const [nav, setNav] = useState<Nav>('clean')

  return (
    <div className="shell">
      <aside className="sidebar">
        <div className="drag-bar" data-tauri-drag-region />
        <div className="brand" data-tauri-drag-region>
          <img src={logo} alt="" />
          <span>MooMole</span>
        </div>
        <NavList items={primary} current={nav} active={state.running ? state.owner : null} onSelect={setNav} />
        <div className="spacer" />
        <NavList items={secondary} current={nav} active={update.available || update.recovery ? "settings" : null} onSelect={setNav} />
      </aside>
      <main className="main">
        {nav === 'clean' && <CommandPage kind="clean" icon={<Sparkles size={38} />} extra="clean.whitelist" />}
        {nav === 'uninstall' && <UninstallPage />}
        {nav === 'optimize' && <CommandPage kind="optimize" icon={<Wrench size={38} />} />}
        {nav === 'analyze' && <AnalyzePage />}
        {nav === 'status' && <StatusPage />}
        {nav === 'history' && <HistoryPage />}
        {nav === 'settings' && <SettingsPage />}
      </main>
    </div>
  )
}

function NavList({
  items,
  current,
  active,
  onSelect,
}: {
  items: { id: Nav; icon: ReactNode }[]
  current: Nav
  active: string | null
  onSelect: (id: Nav) => void
}) {
  return (
    <nav className="nav">
      {items.map((item) => (
        <NavItem
          key={item.id}
          id={item.id}
          icon={item.icon}
          current={current === item.id}
          busy={active === item.id}
          onClick={() => onSelect(item.id)}
        />
      ))}
    </nav>
  )
}

function NavItem({
  id,
  icon,
  current,
  busy,
  onClick,
}: {
  id: Nav
  icon: ReactNode
  current: boolean
  busy: boolean
  onClick: () => void
}) {
  const { t } = useI18n()
  return (
    <button className={`nav-item${current ? ' active' : ''}`} onClick={onClick}>
      {icon}
      <span>{t(`nav.${id}` as Key)}</span>
      {busy && <span className="dot" />}
    </button>
  )
}

export function App() {
  const [lang, setLangState] = useState<Lang>(detectLang)
  const value = useMemo(
    () => ({
      lang,
      t: translator(lang),
      setLang: (l: Lang) => {
        localStorage.setItem('lang', l)
        setLangState(l)
      },
    }),
    [lang],
  )
  return (
    <I18n.Provider value={value}>
      <TaskProvider>
        <UpdateProvider>
          <Shell />
        </UpdateProvider>
      </TaskProvider>
    </I18n.Provider>
  )
}
