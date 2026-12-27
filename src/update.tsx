import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { listen } from '@tauri-apps/api/event'
import { errorText, updateCheck, updateDownload, updateInstall, updateReady, updateMaintenance, updateRecoveryNotice, type Update } from './api'

interface UpdateContextValue {
  available: Update | null
  checking: boolean
  checked: boolean
  progress: number | null
  ready: boolean
  installing: boolean
  error: string | null
  recovery: string | null
  autoCheck: boolean
  autoDownload: boolean
  setAutoCheck: (value: boolean) => void
  setAutoDownload: (value: boolean) => void
  check: () => Promise<void>
  download: () => Promise<void>
  install: () => Promise<void>
}

const UpdateContext = createContext<UpdateContextValue | null>(null)
export const useUpdate = () => useContext(UpdateContext)!
const readPreference = (name: string) => {
  try { return localStorage.getItem(name) !== 'false' } catch { return true }
}
const updateIdentity = (release: Update | null) => release ? release.version + ":" + release.asset.sha512 : null
const savePreference = (name: string, value: boolean) => {
  try { localStorage.setItem(name, String(value)) } catch { /* storage unavailable */ }
}

/** App-level state: checking and downloading persist when the settings page is closed. */
export function UpdateProvider({ children }: { children: ReactNode }) {
  const [available, setAvailable] = useState<Update | null>(null)
  const [checking, setChecking] = useState(false)
  const [checked, setChecked] = useState(false)
  const [progress, setProgress] = useState<number | null>(null)
  const [ready, setReady] = useState(false)
  const [installing, setInstalling] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [recovery, setRecovery] = useState<string | null>(null)
  const [autoCheck, setAutoCheckState] = useState(() => readPreference('update.autoCheck'))
  const [autoDownload, setAutoDownloadState] = useState(() => readPreference('update.autoDownload'))
  const busy = useRef(false)
  const readyVersion = useRef<string | null>(null)
  const availableRef = useRef<Update | null>(null)
  const autoDownloadRef = useRef(autoDownload)
  autoDownloadRef.current = autoDownload

  useEffect(() => {
    // Called only after React mounts; native code authenticates the boot token and engine resources.
    const frame = requestAnimationFrame(() => {
      updateReady().catch(() => {})
      updateRecoveryNotice().then(setRecovery).catch(() => {})
      updateMaintenance().catch(() => {})
    })
    const cleanup = window.setInterval(() => { updateMaintenance().catch(() => {}) }, 24 * 60 * 60 * 1000)
    let alive = true
    const off = listen<[number, number]>('update-progress', ({ payload: [done, total] }) => {
      if (alive) setProgress(total > 0 ? Math.round((done / total) * 100) : 0)
    })
    return () => {
      alive = false
      cancelAnimationFrame(frame)
      clearInterval(cleanup)
      off.then((fn) => fn()).catch(() => {})
    }
  }, [])

  const fetchPackage = useCallback(async (release: Update) => {
    if (!release.autoInstall) return
    setProgress(0)
    try {
      await updateDownload()
      readyVersion.current = updateIdentity(release)
      setReady(true)
    } finally { setProgress(null) }
  }, [])

  const checkImpl = useCallback(async (automatic: boolean) => {
    if (busy.current) return
    busy.current = true
    setChecking(true)
    if (!automatic) setError(null)
    try {
      const next = await updateCheck()
      availableRef.current = next
      setAvailable(next)
      setChecked(true)
      if (readyVersion.current !== updateIdentity(next)) {
        readyVersion.current = null
        setReady(false)
      }
      if (next && next.autoInstall && automatic && autoDownloadRef.current && readyVersion.current !== updateIdentity(next)) {
        await fetchPackage(next)
      }
    } catch (e) {
      // Preserve the previously ready version on a transient discovery failure; install revalidates it natively.
      if (!automatic) setError(errorText(e))
    } finally { setChecking(false); busy.current = false }
  }, [fetchPackage])

  useEffect(() => {
    if (!autoCheck) return
    const start = window.setTimeout(() => { void checkImpl(true) }, 3500)
    const periodic = window.setInterval(() => { void checkImpl(true) }, 60 * 60 * 1000)
    return () => { clearTimeout(start); clearInterval(periodic) }
  }, [autoCheck, checkImpl])

  const download = useCallback(async () => {
    if (busy.current || !availableRef.current) return
    busy.current = true
    setError(null)
    try { await fetchPackage(availableRef.current) }
    catch (e) { setError(errorText(e)) }
    finally { busy.current = false }
  }, [fetchPackage])

  const install = useCallback(async () => {
    if (busy.current || !readyVersion.current || readyVersion.current !== updateIdentity(availableRef.current)) return
    busy.current = true
    setError(null)
    setInstalling(true)
    try { await updateInstall() }
    catch (e) {
      setError(errorText(e)); setInstalling(false); busy.current = false
      // A cache-cleaning task may have removed the DMG. Offer a new verified download.
      readyVersion.current = null; setReady(false)
    }
  }, [])

  return (
    <UpdateContext.Provider value={{
      available, checking, checked, progress, ready, installing, error, recovery, autoCheck, autoDownload,
      setAutoCheck: (value) => { savePreference('update.autoCheck', value); setAutoCheckState(value) },
      setAutoDownload: (value) => { savePreference('update.autoDownload', value); setAutoDownloadState(value) },
      check: () => checkImpl(false), download, install,
    }}>
      {children}
    </UpdateContext.Provider>
  )
}
