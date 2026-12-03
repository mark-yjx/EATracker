import { formatTimestamp } from '../dateTime.ts'
import ResponsiveDialog from '../ui/ResponsiveDialog.tsx'
import Icon from '../ui/Icon.tsx'
import { NoteContent } from '../ui/RichNote.tsx'
import type { Revision } from './api.ts'
import PolicyValues, { policyNames } from './PolicyValues.tsx'
import { policyDescriptions, policyIcons, policyStatus } from './policyPresentation.ts'

export default function PolicyDetails({ revision, onClose }: { revision: Revision; onClose: () => void }) {
  return <ResponsiveDialog open title={policyNames[revision.kind]} onClose={onClose} wide footer={<button type="button" className="button primary" onClick={onClose}>Done</button>}>
    <article className="policy-detail-view">
      <header className="policy-detail-heading"><span className="policy-rule-icon"><Icon name={policyIcons[revision.kind]} size={21} /></span><div><p>{policyDescriptions[revision.kind]}</p><span className={`policy-status is-${revision.status}`}>{policyStatus[revision.status]}</span><span className="policy-version">Version {revision.version}</span></div></header>
      <dl className="policy-detail-dates"><div><dt>Effective</dt><dd>{revision.effective_at ? formatTimestamp(revision.effective_at) : 'Not supplied'}</dd></div><div><dt>Recorded</dt><dd>{revision.created_at ? formatTimestamp(revision.created_at) : 'Not supplied'}</dd></div></dl>
      <section className="policy-detail-values"><h3>Rule values</h3><PolicyValues value={revision.values} /></section>
      <section className="policy-detail-reason"><h3>Reason for change</h3>{revision.reason ? <NoteContent value={revision.reason} format="markdown" /> : <p>Not recorded in the original revision.</p>}</section>
      <details className="policy-record-details"><summary><Icon name="person" size={15} />Recorded actor<Icon name="chevron" size={14} /></summary><p>{revision.changed_by_user_id ?? 'Not supplied'}</p></details>
    </article>
  </ResponsiveDialog>
}
