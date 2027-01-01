import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { errorText, updateCheck, updateDownload, updateInstall, updateReady, updateMaintenance, updateRecoveryNotice, type Update } from './api'

type UpdateError = { kind: 'check' | 'download' | 'install'; message: string; at: number }
type DownloadProgress = { received: number; total: number; percent: number }

interface UpdateContextValue {
  available: Update | null
  checking: boolean
  checked: boolean
  downloadProgress: DownloadProgress | null
  ready: boolean
  installing: boolean
  error: string | null
  failure: UpdateError | null
  lastChecked: number | null
  lastCheckFailed: number | null
  recovery: string | null
  autoCheck: boolean
  autoDownload: boolean
  setAutoCheck: (value: boolean) => void
  setAutoDownload: (value: boolean) => void
  check: () => Promise<void>
  download: () => Promise<void>
  install: (expectedIdentity: string) => Promise<void>
}

const UpdateContext = createContext<UpdateContextValue | null>(null)
export const useUpdate = () => useContext(UpdateContext)!
// The shell only needs a stable badge. Detailed transfer events belong to Settings.
type Badge = 'task.updateRecovery' | 'task.updateReady' | 'task.updateAvailable' | null
const UpdateBadgeContext = createContext<Badge>(null)
export const useUpdateBadge = () => useContext(UpdateBadgeContext)
// Fresh profiles opt into both safe update operations. Explicit saved
// choices always win, and installation still requires user confirmation.
const updatePreferenceDefaults = {
  'update.autoCheck': true,
  'update.autoDownload': true,
} as const
type UpdatePreferenceName = keyof typeof updatePreferenceDefaults
const readPreference = (name: UpdatePreferenceName) => {
  try {
    const saved = localStorage.getItem(name)
    if (saved === 'false') return false
    if (saved === 'true') return true
  } catch { /* storage unavailable */ }
  return updatePreferenceDefaults[name]
}
export const updateIdentity = (release: Update | null) => release ? release.version + ':' + release.asset.sha512 : null
const savePreference = (name: string, value: boolean) => {
  try { localStorage.setItem(name, String(value)) } catch { /* storage unavailable */ }
}
const readTimestamp = (name: string): number | null => {
  try {
    const value = Number(localStorage.getItem(name))
    return Number.isFinite(value) && value > 0 && value <= Date.now() ? value : null
  } catch { return null }
}
const saveTimestamp = (name: string, value: number | null) => {
  try {
    if (value === null) localStorage.removeItem(name)
    else localStorage.setItem(name, String(value))
  } catch { /* storage unavailable */ }
}

const successKey = 'update.lastCheckSucceeded'
const failureKey = 'update.lastCheckFailed'

/** App-level state: checks and transfers persist when navigating away from Settings. */
export function UpdateProvider({ children }: { children: ReactNode }) {
  const [available, setAvailable] = useState<Update | null>(null)
  const [checking, setChecking] = useState(false)
  const [checked, setChecked] = useState(false)
  const [downloadProgress, setDownloadProgress] = useState<DownloadProgress | null>(null)
  const [ready, setReady] = useState(false)
  const [installing, setInstalling] = useState(false)
  const [failure, setFailure] = useState<UpdateError | null>(null)
  const [lastChecked, setLastChecked] = useState<number | null>(() => readTimestamp(successKey))
  const [lastCheckFailed, setLastCheckFailed] = useState<number | null>(() => readTimestamp(failureKey))
  const [recovery, setRecovery] = useState<string | null>(null)
  const [autoCheck, setAutoCheckState] = useState(() => readPreference('update.autoCheck'))
  const [autoDownload, setAutoDownloadState] = useState(() => readPreference('update.autoCheck') && readPreference('update.autoDownload'))
  const busy = useRef(false)
  const transfer = useRef<{ identity: string; size: number } | null>(null)
  const readyVersion = useRef<string | null>(null)
  const availableRef = useRef<Update | null>(null)
  const autoCheckRef = useRef(autoCheck)
  const autoDownloadRef = useRef(autoDownload)
  const alive = useRef(true)

  const fail = useCallback((kind: UpdateError['kind'], error: unknown) => {
    const at = Date.now()
    if (kind === 'check') {
      setLastCheckFailed(at)
      saveTimestamp(failureKey, at)
    }
    setFailure({ kind, message: errorText(error), at })
  }, [])

  useEffect(() => {
    alive.current = true
    // Called only after React mounts; native code authenticates the boot token and engine resources.
    const frame = requestAnimationFrame(() => {
      updateReady().catch(() => {})
      updateRecoveryNotice().then(value => { if (alive.current) setRecovery(value) }).catch(() => {})
      updateMaintenance().catch(() => {})
    })
    const cleanup = window.setInterval(() => { updateMaintenance().catch(() => {}) }, 24 * 60 * 60 * 1000)
    let subscribing = true
    const off = listen<[number, number]>('update-progress', ({ payload: [received, total] }) => {
      // The native updater is serialized. Accept events only while downloading
      // the exact current signed package and only for its signed total.
      if (!subscribing || transfer.current?.size !== total ||
          !Number.isSafeInteger(received) || !Number.isSafeInteger(total) ||
          received < 0 || received > total || total <= 0) return
      setDownloadProgress({ received, total, percent: Math.floor((received / total) * 100) })
    })
    return () => {
      subscribing = false
      alive.current = false
      cancelAnimationFrame(frame)
      clearInterval(cleanup)
      off.then((fn) => fn()).catch(() => {})
    }
  }, [])

  const fetchPackage = useCallback(async (release: Update) => {
    if (!release.autoInstall || !updateIdentity(release)) return
    const identity = updateIdentity(release)!
    transfer.current = { identity, size: release.asset.size }
    setDownloadProgress({ received: 0, total: release.asset.size, percent: 0 })
    try {
      await updateDownload()
      // Native check/download is serialized; this guard also avoids exposing a
      // delayed result if the selected release ever changes while awaiting.
      if (identity === updateIdentity(availableRef.current)) {
        readyVersion.current = identity
        setReady(true)
      }
    } finally {
      transfer.current = null
      setDownloadProgress(null)
    }
  }, [])

  const checkImpl = useCallback(async (automatic: boolean) => {
    if (busy.current) return
    busy.current = true
    setChecking(true)
    // Check errors, including background ones, are visible in Settings. A
    // previously verified download stays available through transient failures.
    setFailure(null)
    let next: Update | null
    try {
      next = await updateCheck()
      availableRef.current = next
      setAvailable(next)
      setChecked(true)
      const at = Date.now()
      setLastChecked(at)
      saveTimestamp(successKey, at)
      setLastCheckFailed(null)
      saveTimestamp(failureKey, null)
      if (!next?.autoInstall || readyVersion.current !== updateIdentity(next)) {
        readyVersion.current = null
        setReady(false)
      }
    } catch (e) {
      fail('check', e)
      return
    } finally {
      setChecking(false)
      busy.current = false
    }
    // Manual checks never silently start a download. Turning off automatic
    // checking during a request also prevents it from starting a transfer.
    if (next?.autoInstall && automatic && autoCheckRef.current && autoDownloadRef.current
        && readyVersion.current !== updateIdentity(next) && !busy.current) {
      busy.current = true
      try { await fetchPackage(next) }
      catch (e) { fail('download', e) }
      finally { busy.current = false }
    }
  }, [fail, fetchPackage])

  useEffect(() => {
    if (!autoCheck) return
    const start = window.setTimeout(() => { void checkImpl(true) }, 3500)
    const periodic = window.setInterval(() => { void checkImpl(true) }, 60 * 60 * 1000)
    return () => { clearTimeout(start); clearInterval(periodic) }
  }, [autoCheck, checkImpl])

  const download = useCallback(async () => {
    const release = availableRef.current
    if (busy.current || !release?.autoInstall) return
    busy.current = true
    setFailure(null)
    try { await fetchPackage(release) }
    catch (e) { fail('download', e) }
    finally { busy.current = false }
  }, [fail, fetchPackage])

  const install = useCallback(async (expectedIdentity: string) => {
    if (busy.current || !readyVersion.current || expectedIdentity !== readyVersion.current
        || readyVersion.current !== updateIdentity(availableRef.current)) return
    busy.current = true
    setFailure(null)
    setInstalling(true)
    try {
      // Native gate rechecks atomically at update_install; this first check
      // gives a clearer UI result but never substitutes for the native gate.
      if (await invoke<boolean>('operation_busy')) throw new Error('A Mole task or scan is still running. Wait for it to finish before restarting.')
      await updateInstall()
    } catch (e) {
      const text = errorText(e)
      fail('install', e)
      setInstalling(false)
      busy.current = false
      // A busy gate or failed helper launch leaves a verified cache intact.
      // Invalidate only when native code reports missing/invalid package bytes.
      if (text.includes('Update package is no longer usable:') || text.includes('No verified downloaded package')) {
        readyVersion.current = null
        setReady(false)
      }
    }
  }, [fail])

  const badge = recovery ? 'task.updateRecovery' : ready ? 'task.updateReady' : available ? 'task.updateAvailable' : null
  return (
    <UpdateContext.Provider value={{
      available, checking, checked, downloadProgress,
      ready, installing, error: failure?.message ?? null, failure, lastChecked, lastCheckFailed, recovery, autoCheck, autoDownload,
      setAutoCheck: (value) => {
        autoCheckRef.current = value
        savePreference('update.autoCheck', value)
        setAutoCheckState(value)
        if (!value) {
          autoDownloadRef.current = false
          savePreference('update.autoDownload', false)
          setAutoDownloadState(false)
        }
      },
      setAutoDownload: (value) => {
        const enabled = value && autoCheckRef.current
        autoDownloadRef.current = enabled
        savePreference('update.autoDownload', enabled)
        setAutoDownloadState(enabled)
      },
      check: () => checkImpl(false), download, install,
    }}>
      <UpdateBadgeContext.Provider value={badge}>{children}</UpdateBadgeContext.Provider>
    </UpdateContext.Provider>
  )
}
