import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import type { Terminal } from '@xterm/xterm'
import type { FitAddon } from '@xterm/addon-fit'
import type { Task as TaskSpec } from './api'
import { errorText } from './api'

export type Owner = 'clean' | 'optimize' | 'uninstall' | 'settings'
export interface TaskState {
  id: number | null
  owner: Owner | null
  task: TaskSpec | null
  running: boolean
  starting: boolean
  code: number | null
  stopping: boolean
  cancelled: boolean
  forceAllowed: boolean
  error: string | null
}
interface Ctx {
  state: TaskState
  diskRevision: number
  start: (owner: Owner, task: TaskSpec) => Promise<void>
  stop: (force?: boolean) => Promise<void>
  close: () => void
  attach: (element: HTMLElement | null) => void
}
const TaskContext = createContext<Ctx | null>(null)
export const useTask = () => useContext(TaskContext)!
const idle: TaskState = { id: null, owner: null, task: null, running: false, starting: false, code: null, stopping: false, cancelled: false, forceAllowed: false, error: null }
let previousId = 0
function nextId() {
  previousId = Math.max(previousId + 1, Date.now() * 1000)
  return previousId
}
function theme(dark: boolean) {
  return dark
    ? { background: '#1e1e20', foreground: '#e6e6e6', cursor: '#e6e6e6', selectionBackground: '#3a4a66' }
    : { background: '#fbfbfc', foreground: '#1d1d1f', cursor: '#1d1d1f', selectionBackground: '#b9d3ff' }
}
interface TerminalInstance { terminal: Terminal; fit: FitAddon; host: HTMLDivElement; dispose: () => void }

/** Native events and controls are scoped by session ID; no live input can target a later session. */
export function TaskProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<TaskState>(idle)
  const [diskRevision, setDiskRevision] = useState(0)
  const current = useRef<TaskState>(idle)
  const terminal = useRef<TerminalInstance | null>(null)
  const initializing = useRef<Promise<TerminalInstance | null> | null>(null)
  const generation = useRef(0)
  const container = useRef<HTMLElement | null>(null)
  const listenersReady = useRef<Promise<void> | null>(null)
  const grace = useRef<ReturnType<typeof setTimeout> | null>(null)
  const dispatchedId = useRef<number | null>(null)
  const mounted = useRef(false)
  const change = useCallback((next: TaskState | ((s: TaskState) => TaskState)) => {
    const resolved = typeof next === 'function' ? next(current.current) : next
    current.current = resolved
    if (mounted.current) setState(resolved)
  }, [])
  const cancelGrace = useCallback(() => {
    if (grace.current !== null) clearTimeout(grace.current)
    grace.current = null
  }, [])
  const refit = useCallback(() => {
    const instance = terminal.current
    if (!instance?.host.isConnected || instance.host.clientWidth === 0 || instance.host.clientHeight === 0) return
    instance.fit.fit()
    const { id, running, starting } = current.current
    if (id !== null && running && !starting) {
      void invoke('term_resize', { id, cols: instance.terminal.cols, rows: instance.terminal.rows }).catch(() => {})
    }
  }, [])

  // The CLI terminal is not needed for browsing/read-only pages. Load its code and
  // allocate the canvas only on the first task, and retain one instance afterward.
  const ensureTerminal = useCallback(async () => {
    if (terminal.current) return terminal.current
    if (initializing.current) return initializing.current
    const token = generation.current
    const create = (async () => {
      const [{ Terminal: TerminalCtor }, { FitAddon: FitCtor }] = await Promise.all([
        import('@xterm/xterm'), import('@xterm/addon-fit'), import('@xterm/xterm/css/xterm.css'),
      ])
      if (!mounted.current || generation.current !== token) return null
      const host = document.createElement('div')
      host.className = 'term-host'
      const media = matchMedia('(prefers-color-scheme: dark)')
      const t = new TerminalCtor({
        fontFamily: 'SF Mono, Menlo, monospace', fontSize: 12, lineHeight: 1.25,
        convertEol: false, cursorBlink: true, scrollback: 5000, theme: theme(media.matches),
      })
      const fit = new FitCtor()
      t.loadAddon(fit)
      t.open(host)
      const observer = new ResizeObserver(refit)
      observer.observe(host)
      const onTheme = () => { t.options.theme = theme(media.matches) }
      media.addEventListener('change', onTheme)
      const input = t.onData(data => {
        const { id, running, starting } = current.current
        if (running && !starting && id !== null) void invoke('term_input', { id, data }).catch(e => {
          if (mounted.current && current.current.id === id && current.current.running) change(s => ({ ...s, error: errorText(e) }))
        })
      })
      const instance: TerminalInstance = { host, terminal: t, fit, dispose: () => {
        observer.disconnect()
        media.removeEventListener('change', onTheme)
        input.dispose()
        host.remove()
        t.dispose()
      } }
      terminal.current = instance
      if (container.current?.isConnected) {
        container.current.appendChild(host)
        requestAnimationFrame(() => { refit(); if (current.current.running && host.isConnected) t.focus() })
      }
      return instance
    })()
    initializing.current = create
    try { return await create }
    finally { if (initializing.current === create) initializing.current = null }
  }, [change, refit])

  useEffect(() => {
    mounted.current = true
    generation.current++
    let alive = true
    // Keep stream subscriptions ready before spawning any task, even before the
    // terminal library itself loads. Native event IDs reject stale output.
    const data = listen<{ id: number; data: string }>('term-data', event => {
      if (alive && event.payload.id === current.current.id) terminal.current?.terminal.write(event.payload.data)
    })
    const exit = listen<{ id: number; code: number | null }>('term-exit', event => {
      if (!alive || !current.current.running || event.payload.id !== current.current.id) return
      // A stopped or failed real run can still have made partial changes.
      const task = current.current.task
      if (task && 'dryRun' in task && !task.dryRun) setDiskRevision(event.payload.id)
      cancelGrace()
      change(s => ({ ...s, running: false, starting: false, cancelled: s.stopping, stopping: false, forceAllowed: false, code: event.payload.code }))
    })
    listenersReady.current = Promise.all([data, exit]).then(() => {})
    void listenersReady.current.catch(() => {})
    return () => {
      alive = false
      mounted.current = false
      generation.current++
      listenersReady.current = null
      initializing.current = null
      cancelGrace()
      void data.then(off => off()).catch(() => {})
      void exit.then(off => off()).catch(() => {})
      terminal.current?.dispose()
      terminal.current = null
    }
  }, [cancelGrace, change])

  const attach = useCallback((element: HTMLElement | null) => {
    container.current = element
    const instance = terminal.current
    if (!element || !instance) return
    element.appendChild(instance.host)
    requestAnimationFrame(() => {
      if (container.current === element && element.isConnected) {
        refit()
        if (current.current.running) instance.terminal.focus()
      }
    })
  }, [refit])

  const start = useCallback(async (owner: Owner, task: TaskSpec) => {
    // Synchronous ref lock avoids double-clicks before React commits the disabled button.
    if (current.current.running) return
    const id = nextId()
    cancelGrace()
    dispatchedId.current = null
    terminal.current?.terminal.reset()
    change({ ...idle, id, owner, task, running: true, starting: true })
    try {
      if (!listenersReady.current) throw Error('Terminal is not ready')
      await listenersReady.current
      const instance = await ensureTerminal()
      if (!instance || current.current.id !== id || !current.current.running) return
      await new Promise<void>(r => requestAnimationFrame(() => r()))
      if (current.current.id !== id || !current.current.running) return
      if (!terminal.current) throw Error('Terminal is not ready')
      refit()
      dispatchedId.current = id
      await invoke('term_start', { id, task, cols: terminal.current.terminal.cols, rows: terminal.current.terminal.rows })
      if (current.current.id === id && current.current.running) {
        change(s => ({ ...s, starting: false }))
        refit()
      }
    } catch (e) {
      if (current.current.id === id && current.current.running) {
        cancelGrace()
        change(s => ({ ...s, running: false, starting: false, cancelled: s.stopping, stopping: false, forceAllowed: false, error: s.stopping ? null : errorText(e) }))
      }
    }
  }, [cancelGrace, change, refit, ensureTerminal])

  const stop = useCallback(async (force = false) => {
    const { id, running, starting, stopping, forceAllowed } = current.current
    if (id === null || !running || (force ? !forceAllowed : stopping)) return
    if (starting && dispatchedId.current !== id) {
      cancelGrace()
      change(s => ({ ...s, running: false, starting: false, cancelled: true, stopping: false, forceAllowed: false }))
      return
    }
    change(s => ({ ...s, stopping: true, forceAllowed: false }))
    try {
      await invoke('term_stop', { id, force })
      if (!force && current.current.id === id && current.current.running) {
        cancelGrace()
        grace.current = setTimeout(() => {
          if (current.current.id === id && current.current.running && current.current.stopping) change(s => ({ ...s, forceAllowed: true }))
        }, 5000)
      }
    } catch (e) {
      if (current.current.id === id && current.current.running) {
        change(s => ({ ...s, error: errorText(e), stopping: force, forceAllowed: force }))
      }
    }
  }, [cancelGrace, change])
  const close = useCallback(() => {
    if (!current.current.running) { cancelGrace(); change(idle) }
  }, [cancelGrace, change])

  return <TaskContext.Provider value={{ state, diskRevision, start, stop, close, attach }}>{children}</TaskContext.Provider>
}
