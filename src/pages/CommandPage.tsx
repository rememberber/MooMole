import { useState, type ReactNode } from 'react'
import { Check, Eye, ListChecks, Play, ShieldAlert, ShieldCheck } from 'lucide-react'
import { useI18n, type Key } from '../i18n'
import { useTask } from '../task'
import { Console, Modal, Page } from '../ui'

/** Clean/optimize are always started through their native Mole preview before GUI execution. */
export function CommandPage({ kind, icon }: { kind: 'clean' | 'optimize'; icon: ReactNode; extra?: Key }) {
  const { t } = useI18n()
  const { state, start } = useTask()
  const [confirming, setConfirming] = useState(false)
  const [reviewed, setReviewed] = useState(false)
  const busy = state.running || state.starting
  const mine = state.owner === kind
  const task = mine ? state.task : null
  const preview = task?.kind === kind && task.dryRun
  const whitelist = task?.kind === 'whitelist'
  const ready = preview && !busy && state.code === 0 && !state.error && !state.cancelled
  const k = (s: string) => `${kind}.${s}` as Key
  const previewNow = () => { if (!busy) void start(kind, { kind, dryRun: true }) }
  const whitelistNow = () => { if (!busy) void start(kind, { kind: 'whitelist', target: kind }) }
  const confirmRun = () => {
    if (!ready) return
    setReviewed(false)
    setConfirming(true)
  }

  return (
    <Page title={t(`nav.${kind}` as Key)} flush={mine}
      actions={mine && <>
        <button disabled={busy} data-testid="maintenance-whitelist" onClick={whitelistNow}><ShieldCheck size={14} /> {t('maintenance.whitelist')}</button>
        <button className="primary" disabled={busy} data-testid="maintenance-preview" onClick={previewNow}><Eye size={14} /> {t('maintenance.previewAgain')}</button>
      </>}
    >
      {mine ? (
        <div className="maintenance-console">
          <div className={`maintenance-notice ${ready ? 'success' : preview && !busy ? 'warning' : ''}`} role="status">
            {ready ? <Check size={15} /> : whitelist ? <ShieldCheck size={15} /> : <Eye size={15} />}
            <div>
              <strong>{ready ? t('maintenance.previewComplete') : whitelist ? t('maintenance.whitelist') : preview ? t('maintenance.previewFirst') : t('maintenance.realRun')}</strong>
              <span>{ready ? t('maintenance.previewReady') : whitelist ? t(busy ? 'maintenance.whitelistHint' : 'maintenance.whitelistDone') : preview ? t(busy ? 'maintenance.previewPrompt' : 'maintenance.previewFailed') : t('maintenance.previewNote')}</span>
            </div>
                {ready && <button className="danger" data-testid="maintenance-run" onClick={confirmRun}><Play size={14} /> {t(k('run'))}</button>}
          </div>
          <Console owner={kind} />
        </div>
      ) : (
        <div className="maintenance-home">
          <section className="maintenance-hero">
            <div className="maintenance-hero-icon">{icon}</div>
            <div className="maintenance-hero-copy">
              <h2>{t(k('title'))}</h2>
              <p>{t(k('desc'))}</p>
              <div className="maintenance-hero-actions">
                <button className="primary maintenance-main-action" disabled={busy} title={busy ? t('common.busy') : undefined} data-testid="maintenance-preview" onClick={previewNow}>
                  <Eye size={17} /> {t('maintenance.previewFirst')}
                </button>
                <button disabled={busy} data-testid="maintenance-whitelist" onClick={whitelistNow}><ShieldCheck size={16} /> {t('maintenance.whitelist')}</button>
              </div>
              <p className="maintenance-caption">{busy ? t('common.busy') : t('maintenance.previewRequired')}</p>
            </div>
          </section>
          <div className="maintenance-steps" aria-label={t('maintenance.previewRequired')}>
            <div><span className="maintenance-step-icon"><Eye size={17} /></span><strong>1. {t('maintenance.previewFirst')}</strong><p>{t('maintenance.previewDesc')}</p></div>
            <div><span className="maintenance-step-icon"><ListChecks size={17} /></span><strong>2. {t('maintenance.stepReview')}</strong><p>{t('maintenance.stepReviewDesc')}</p></div>
            <div><span className="maintenance-step-icon"><Check size={17} /></span><strong>3. {t('maintenance.stepConfirm')}</strong><p>{t('maintenance.stepConfirmDesc')}</p></div>
          </div>
          <div className="maintenance-notice warning">
            <ShieldAlert size={19} />
            <div><strong>{t('maintenance.safety')}</strong><span>{t(kind === 'clean' ? 'maintenance.cleanRisk' : 'maintenance.optimizeRisk')}</span></div>
          </div>
          <div className="maintenance-whitelist">
            <ShieldCheck size={20} />
            <div><strong>{t('maintenance.whitelist')}</strong><p>{t('maintenance.whitelistDesc')}</p></div>
            <button disabled={busy} onClick={whitelistNow}>{t('maintenance.whitelist')}</button>
          </div>
        </div>
      )}
      {confirming && (
        <Modal title={t(k('confirm.title'))} confirm={t(k('run'))} confirmDisabled={!reviewed || !ready} danger
          onCancel={() => setConfirming(false)}
          onConfirm={() => {
            if (!ready || !reviewed) return
            setConfirming(false)
            void start(kind, { kind, dryRun: false })
          }}>
          <p>{t(k('confirm.body'))}</p>
          <p>{t('maintenance.previewNote')}</p>
          <label className="maintenance-review">
            <input type="checkbox" checked={reviewed} onChange={(event) => setReviewed(event.target.checked)} />
            <span>{t(kind === 'clean' ? 'maintenance.cleanReviewed' : 'maintenance.optimizeReviewed')}</span>
          </label>
        </Modal>
      )}
    </Page>
  )
}
