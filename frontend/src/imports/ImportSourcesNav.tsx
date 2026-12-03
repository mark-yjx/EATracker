import Icon, { type IconName } from '../ui/Icon.tsx'
import { useId } from 'react'
import './import-workspace.css'

export type ImportTask = 'files' | 'email' | 'payments' | 'compare'

export const importTaskNames: Record<ImportTask, string> = {
  files: 'Create payment requests', email: 'Review incoming emails',
  payments: 'Record actual payments', compare: 'Compare source files',
}

export function currentImportTask(search: string): ImportTask {
  const query = new URLSearchParams(search)
  const source = query.get('source')
  if (source === 'compare' || source === 'payments') return source
  return source === 'email' && !query.get('batch') ? 'email' : 'files'
}

export default function ImportSourcesNav({ current, emailHref = '/?view=imports&source=email' }: {
  current: ImportTask; emailHref?: string
}) {
  const id = useId()
  const sources: { key: typeof current; label: string; description: string; href: string; icon: IconName }[] = [
    { key: 'files', label: importTaskNames.files, description: 'Upload a completed Case template to create expected payment requests.', href: '/?view=imports', icon: 'file' },
    { key: 'email', label: importTaskNames.email, description: 'Check requests and payment details received by email.', href: emailHref, icon: 'comment' },
    { key: 'payments', label: importTaskNames.payments, description: 'Add verified, individual Payroll records to existing Cases.', href: '/?view=imports&source=payments', icon: 'compare' },
    { key: 'compare', label: importTaskNames.compare, description: 'Compare CView or tracker files with Payroll exports to find differences.', href: '/?view=imports&source=compare', icon: 'compare' },
  ]
  return <nav className="import-source-nav" aria-label="Import sources">
    {sources.map(source => <a key={source.key} href={source.href} aria-label={source.label} aria-describedby={`${id}-${source.key}`} aria-current={current === source.key ? 'page' : undefined}>
      <Icon name={source.icon} size={18} /><span className="import-task-copy"><strong>{source.label}</strong><span id={`${id}-${source.key}`}>{source.description}</span></span>
    </a>)}
  </nav>
}
