import { invoke } from '@tauri-apps/api/core'

export type Query =
  | { kind: 'apps' }
  | { kind: 'analyze'; path?: string }
  | { kind: 'history'; limit: number }
  | { kind: 'status' }

export type Task =
  | { kind: 'clean'; dryRun: boolean }
  | { kind: 'optimize'; dryRun: boolean }
  | { kind: 'uninstall'; apps: UninstallIdentity[]; dryRun: boolean }
  | { kind: 'uninstallInteractive'; dryRun: boolean }
  | { kind: 'whitelist'; target: 'clean' | 'optimize' }
  | { kind: 'moleCliManage'; request: CliManageRequest }

export type CliManager = 'homebrew' | 'script' | 'unknown'
export interface CliInstallation { path: string; version: string | null; manager: CliManager; canUpdate: boolean }
export interface LocalCli { installations: CliInstallation[]; brewPath: string | null }
export interface LatestCli { version: string | null; releaseUrl: string | null; brewVersion: string | null; releaseError: string | null; brewError: string | null }
export interface CliManageRequest { action: 'install' | 'update'; manager: 'homebrew' | 'script'; path: string; version: string | null }
export const moleCliLocal = () => invoke<LocalCli>('mole_cli_local')
export const moleCliLatest = () => invoke<LatestCli>('mole_cli_latest')

export interface UninstallIdentity { name: string; path: string; bundleId: string; uninstallName: string }

// Share only concurrent calls. A later refresh always asks Mole for fresh data.
export function singleFlight<T>(read: () => Promise<T>) {
  let pending: Promise<T> | null = null
  return () => pending ??= read().finally(() => { pending = null })
}

export function cachedRead<T>(read: () => Promise<T>) {
  let snapshot: T | null = null
  return {
    get snapshot() { return snapshot },
    load: singleFlight(async () => {
      const result = await read()
      snapshot = result
      return result
    }),
  }
}

export const query = <T>(q: Query) => invoke<T>('query', { query: q })
export const cancelScan = () => invoke<void>('cancel_scan')
export const chooseDirectory = (prompt: string) => invoke<string | null>('choose_directory', { prompt })
export const operationBusy = () => invoke<boolean>('operation_busy')
export const reveal = (path: string) => invoke<void>('reveal', { path })
export const openTrash = () => invoke<void>('open_trash')
export const openLink = (url: string) => invoke<void>('open_link', { url })
export const engineInfo = () =>
  invoke<{ version: string | null; revision: string | null; path: string }>('engine_info')

export interface App {
  name: string
  bundle_id: string
  source: string
  uninstall_name: string
  path: string
  size: string
}

export interface Entry {
  name: string
  path: string
  size: number
  is_dir: boolean
  scan_status?: string
}

export interface Analysis {
  path: string
  overview: boolean
  scan_status: string
  entries: Entry[]
  total_size?: number
  size?: number
}

export interface Session {
  command: string
  run_id: string
  started_at: string
  ended_at: string
  items: number
  size: string
  operation_count: number
  failed_tasks: number
  actions: Record<string, number>
}

export interface History {
  sessions: Session[]
  deletions: { time?: string; path?: string; action?: string; size?: string; command?: string }[]
}

export interface Update {
  version: string
  notes: string
  releaseUrl: string
  autoInstall: boolean
  asset: { fileName: string; size: number; sha512: string }
}

export const updateCheck = () => invoke<Update | null>('update_check')
export const updateDownload = () => invoke<string>('update_download')
export const updateInstall = () => invoke<void>('update_install')
export const updateReady = () => invoke<void>('update_ready')
export const updateMaintenance = () => invoke<void>('update_maintenance')
export const updateRecoveryNotice = () => invoke<string | null>('update_recovery_notice')

export function formatBytes(bytes: number | undefined | null): string {
  if (bytes == null || !Number.isFinite(bytes) || bytes < 0) return '--'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let i = 0
  let n = bytes
  while (n >= 1000 && i < units.length - 1) {
    n /= 1000
    i++
  }
  return `${n >= 100 || i === 0 ? n.toFixed(0) : n.toFixed(1)} ${units[i]}`
}

export const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e))
