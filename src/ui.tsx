import { useEffect, useRef, useState, type ReactNode } from 'react'
import { CircleCheck, CircleAlert, Loader2, Square, X } from 'lucide-react'
import { useI18n } from './i18n'
import { useTask, type Owner } from './task'

export function Page({ title, actions, children, flush }: { title: string; actions?: ReactNode; children: ReactNode; flush?: boolean }) {
  const [scrolled, setScrolled] = useState(false)
  return (
    <section className="page">
      <header className={`toolbar${scrolled ? ' scrolled' : ''}`} data-tauri-drag-region>
        <h1 data-tauri-drag-region>{title}</h1>
        <div className="toolbar-actions">{actions}</div>
      </header>
      <div className={`content${flush ? ' flush' : ''}`} onScroll={(e) => setScrolled(e.currentTarget.scrollTop > 0)}>
        {children}
      </div>
    </section>
  )
}

export function Empty({ icon, title, children }: { icon: ReactNode; title?: string; children?: ReactNode }) {
  return (
    <div className="empty">
      <div className="empty-icon">{icon}</div>
      {title && <h2>{title}</h2>}
      {children}
    </div>
  )
}

export function Spinner({ label }: { label?: string }) {
  return (
    <div className="spinner">
      <Loader2 className="spin" size={18} />
      {label && <span>{label}</span>}
    </div>
  )
}

export function Modal({
  title,
  children,
  confirm,
  danger,
  onConfirm,
  onCancel,
}: {
  title: string
  children: ReactNode
  confirm: string
  danger?: boolean
  onConfirm: () => void
  onCancel: () => void
}) {
  const { t } = useI18n()
  const ok = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    ok.current?.focus()
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onCancel()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onCancel])
  return (
    <div className="modal-backdrop" onMouseDown={onCancel}>
      <div className="modal" role="dialog" aria-modal onMouseDown={(e) => e.stopPropagation()}>
        <h2>{title}</h2>
        <div className="modal-body">{children}</div>
        <div className="modal-actions">
          <button onClick={onCancel}>{t('common.cancel')}</button>
          <button ref={ok} className={danger ? 'danger' : 'primary'} onClick={onConfirm}>
            {confirm}
          </button>
        </div>
      </div>
    </div>
  )
}

/** Live Mole output for the task owned by this page. */
export function Console({ owner, onClose }: { owner: Owner; onClose?: () => void }) {
  const { t } = useI18n()
  const { state, attach, stop, close } = useTask()
  if (state.owner !== owner) return null
  const status = state.running ? (
    <span className="status running">
      <Loader2 className="spin" size={14} /> {state.stopping ? t('common.stopped') + '…' : t('common.running')}
    </span>
  ) : state.error ? (
    <span className="status bad">
      <CircleAlert size={14} /> {state.error}
    </span>
  ) : state.code === 0 ? (
    <span className="status good">
      <CircleCheck size={14} /> {t('common.done')}
    </span>
  ) : (
    <span className="status bad">
      <CircleAlert size={14} /> {t('common.failed', { code: state.code ?? '?' })}
    </span>
  )
  return (
    <div className="console">
      <div className="console-bar">
        {status}
        <span className="console-hint">{state.running && t('console.hint')}</span>
        {state.running ? (
          <button className="small" onClick={stop}>
            <Square size={12} /> {t('common.stop')}
          </button>
        ) : (
          <button
            className="small"
            onClick={() => {
              close()
              onClose?.()
            }}
          >
            <X size={12} /> {t('console.close')}
          </button>
        )}
      </div>
      <div className="console-screen" ref={attach} />
    </div>
  )
}
