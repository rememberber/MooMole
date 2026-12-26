import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import '@xterm/xterm/css/xterm.css'
import type { Task as TaskSpec } from './api'
import { errorText } from './api'

export type Owner = 'clean' | 'optimize' | 'uninstall'

export interface TaskState {
  owner: Owner | null
  running: boolean
  code: number | null
  stopping: boolean
  error: string | null
}

interface Ctx {
  state: TaskState
  start: (owner: Owner, task: TaskSpec) => Promise<void>
  stop: () => void
  close: () => void
  attach: (el: HTMLElement | null) => void
}

const TaskContext = createContext<Ctx | null>(null)
export const useTask = () => useContext(TaskContext)!

const idle: TaskState = { owner: null, running: false, code: null, stopping: false, error: null }

function theme(dark: boolean) {
  return dark
    ? { background: '#1e1e20', foreground: '#e6e6e6', cursor: '#e6e6e6', selectionBackground: '#3a4a66' }
    : { background: '#fbfbfc', foreground: '#1d1d1f', cursor: '#1d1d1f', selectionBackground: '#b9d3ff' }
}

/** One terminal for the whole app: only one Mole task can run at a time. */
export function TaskProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<TaskState>(idle)
  const host = useRef<HTMLDivElement>(document.createElement('div'))
  const fit = useRef(new FitAddon())
  const term = useMemo(() => {
    const dark = matchMedia('(prefers-color-scheme: dark)').matches
    const t = new Terminal({
      fontFamily: 'SF Mono, Menlo, monospace',
      fontSize: 12,
      lineHeight: 1.25,
      convertEol: false,
      cursorBlink: true,
      scrollback: 5000,
      theme: theme(dark),
    })
    t.loadAddon(fit.current)
    host.current.className = 'term-host'
    t.open(host.current)
    return t
  }, [])

  useEffect(() => {
    const input = term.onData((data) => invoke('term_input', { data }))
    const offs = [
      listen<{ data: string }>('term-data', (e) => term.write(e.payload.data)),
      listen<{ code: number | null }>('term-exit', (e) =>
        setState((s) => ({ ...s, running: false, stopping: false, code: e.payload.code })),
      ),
    ]
    const media = matchMedia('(prefers-color-scheme: dark)')
    const onTheme = () => (term.options.theme = theme(media.matches))
    media.addEventListener('change', onTheme)
    return () => {
      input.dispose()
      offs.forEach((p) => p.then((off) => off()))
      media.removeEventListener('change', onTheme)
    }
  }, [term])

  const refit = useCallback(() => {
    if (!host.current.isConnected || host.current.clientWidth === 0) return
    fit.current.fit()
    invoke('term_resize', { cols: term.cols, rows: term.rows })
  }, [term])

  useEffect(() => {
    const ro = new ResizeObserver(refit)
    ro.observe(host.current)
    return () => ro.disconnect()
  }, [refit])

  const attach = useCallback(
    (el: HTMLElement | null) => {
      if (!el) return
      el.appendChild(host.current)
      requestAnimationFrame(() => {
        refit()
        term.focus()
      })
    },
    [refit, term],
  )

  const start = useCallback(
    async (owner: Owner, task: TaskSpec) => {
      term.reset()
      setState({ ...idle, owner, running: true })
      try {
        await new Promise((r) => requestAnimationFrame(r))
        refit()
        await invoke('term_start', { task, cols: term.cols, rows: term.rows })
      } catch (e) {
        setState({ ...idle, owner, error: errorText(e) })
      }
    },
    [refit, term],
  )

  const stateRef = useRef(state)
  stateRef.current = state
  const stop = useCallback(() => {
    invoke('term_stop', { force: stateRef.current.stopping })
    setState((s) => ({ ...s, stopping: true }))
  }, [])

  const close = useCallback(() => setState((s) => (s.running ? s : idle)), [])

  return <TaskContext.Provider value={{ state, start, stop, close, attach }}>{children}</TaskContext.Provider>
}
