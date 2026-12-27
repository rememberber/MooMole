import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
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
      <div className={`content${flush ? ' flush' : ''}`} onScroll={e => setScrolled(e.currentTarget.scrollTop > 0)}>
        {children}
      </div>
    </section>
  )
}
export function Empty({ icon, title, children }: { icon: ReactNode; title?: string; children?: ReactNode }) {
  return <div className="empty"><div className="empty-icon" aria-hidden>{icon}</div>{title && <h2>{title}</h2>}{children}</div>
}
export function Spinner({ label }: { label?: string }) {
  return <div className="spinner" role="status"><Loader2 className="spin" size={18} aria-hidden />{label && <span>{label}</span>}</div>
}

/** Safe default for destructive and ordinary confirmation, keyboard focus is contained and restored. */
export function Modal({
  title, children, confirm, danger, confirmDisabled, onConfirm, onCancel,
}: {
  title: string; children: ReactNode; confirm: string; danger?: boolean; confirmDisabled?: boolean;
  onConfirm: () => void; onCancel: () => void
}) {
  const { t } = useI18n()
  const titleId = useId()
  const dialog = useRef<HTMLDivElement>(null)
  const cancel = useRef<HTMLButtonElement>(null)
  const actions = useRef({ onCancel })
  actions.current = { onCancel }
  useEffect(() => {
    const before = document.activeElement instanceof HTMLElement ? document.activeElement : null
    cancel.current?.focus()
    const keyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); actions.current.onCancel(); return }
      if (e.key !== 'Tab' || !dialog.current) return
      const focusable = Array.from(dialog.current.querySelectorAll<HTMLElement>('button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])')).filter(el => el.getClientRects().length > 0)
      const first = focusable[0], last = focusable.at(-1)
      if (!first || !last) { e.preventDefault(); return }
      if (e.shiftKey && (document.activeElement === first || !dialog.current.contains(document.activeElement))) {
        e.preventDefault(); last.focus()
      } else if (!e.shiftKey && (document.activeElement === last || !dialog.current.contains(document.activeElement))) {
        e.preventDefault(); first.focus()
      }
    }
    document.addEventListener('keydown', keyDown)
    return () => {
      document.removeEventListener('keydown', keyDown)
      if (before?.isConnected) before.focus()
    }
  }, [])
  return (
    <div className="modal-backdrop" onMouseDown={onCancel}>
      <div ref={dialog} className="modal" role="dialog" aria-modal="true" aria-labelledby={titleId} onMouseDown={e => e.stopPropagation()}>
        <h2 id={titleId}>{title}</h2>
        <div className="modal-body">{children}</div>
        <div className="modal-actions">
          <button ref={cancel} onClick={onCancel}>{t('common.cancel')}</button>
          <button className={danger ? 'danger' : 'primary'} disabled={confirmDisabled} onClick={onConfirm}>{confirm}</button>
        </div>
      </div>
    </div>
  )
}

/** The underlying PTY stays intact on navigation; the console only presents the current ID. */
export function Console({ owner, onClose }: { owner: Owner; onClose?: () => void }) {
  const { t } = useI18n()
  const { state, attach, stop, close } = useTask()
  const [confirmForce, setConfirmForce] = useState(false)
  useEffect(() => setConfirmForce(false), [state.id, state.running])
  if (state.owner !== owner) return null
  const status = state.running ? (
    <span className="status running" role="status"><Loader2 className="spin" size={14} aria-hidden />{state.starting ? t('task.starting') : state.stopping ? t('task.stopping') : t('common.running')}</span>
  ) : state.cancelled ? (
    <span className="status bad" role="status"><CircleAlert size={14} aria-hidden />{t('task.cancelled')}</span>
  ) : state.error ? (
    <span className="status bad" role="alert"><CircleAlert size={14} aria-hidden />{t('task.error')}</span>
  ) : state.code === 0 ? (
    <span className="status good" role="status"><CircleCheck size={14} aria-hidden />{t('common.done')}</span>
  ) : (
    <span className="status bad" role="status"><CircleAlert size={14} aria-hidden />{t('common.failed', { code: state.code ?? '?' })}</span>
  )
  return (
    <div className="console">
      <div className="console-bar">
        {status}
        <span className="console-hint" title={state.error ?? ''}>{state.error || (state.running ? t('console.hint') : t('task.outputHint'))}</span>
        {state.running ? (
          state.forceAllowed
            ? <button className="small danger" onClick={() => setConfirmForce(true)}><Square size={12} />{t('task.force')}</button>
            : <button className="small" disabled={state.stopping} onClick={() => void stop()}><Square size={12} />{state.stopping ? t('task.stopping') : t('common.stop')}</button>
        ) : (
          <button className="small" onClick={() => { close(); onClose?.() }}><X size={12} />{t('console.close')}</button>
        )}
      </div>
      <div className="console-screen" ref={attach} aria-label={t('task.console')} />
      {confirmForce && state.running && state.forceAllowed && <Modal title={t('task.forceTitle')} confirm={t('task.force')} danger onCancel={() => setConfirmForce(false)} onConfirm={() => { setConfirmForce(false); void stop(true) }}><p>{t('task.forceBody')}</p></Modal>}
    </div>
  )
}
