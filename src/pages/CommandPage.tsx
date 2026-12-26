import { useState, type ReactNode } from 'react'
import { Eye, Play } from 'lucide-react'
import { useI18n, type Key } from '../i18n'
import { useTask } from '../task'
import { Console, Empty, Modal, Page } from '../ui'

/** Shared page for whole-command Mole tasks: `mole clean` and `mole optimize`. */
export function CommandPage({ kind, icon, extra }: { kind: 'clean' | 'optimize'; icon: ReactNode; extra?: Key }) {
  const { t } = useI18n()
  const { state, start } = useTask()
  const [confirming, setConfirming] = useState(false)
  const busy = state.running
  const mine = state.owner === kind
  const k = (s: string) => `${kind}.${s}` as Key

  return (
    <Page
      title={t(`nav.${kind}` as Key)}
      flush={mine}
      actions={
        <>
          <button disabled={busy} title={busy && !mine ? t('common.busy') : undefined} onClick={() => start(kind, { kind, dryRun: true })}>
            <Eye size={14} /> {t(k('preview'))}
          </button>
          <button className="primary" disabled={busy} title={busy && !mine ? t('common.busy') : undefined} onClick={() => setConfirming(true)}>
            <Play size={14} /> {t(k('run'))}
          </button>
        </>
      }
    >
      {mine ? (
        <Console owner={kind} />
      ) : (
        <Empty icon={icon} title={t(k('title'))}>
          <p>{t(k('desc'))}</p>
          {extra && <p className="muted small">{t(extra)}</p>}
        </Empty>
      )}
      {confirming && (
        <Modal
          title={t(k('confirm.title'))}
          confirm={t(k('run'))}
          danger={kind === 'clean'}
          onCancel={() => setConfirming(false)}
          onConfirm={() => {
            setConfirming(false)
            start(kind, { kind, dryRun: false })
          }}
        >
          <p>{t(k('confirm.body'))}</p>
        </Modal>
      )}
    </Page>
  )
}
