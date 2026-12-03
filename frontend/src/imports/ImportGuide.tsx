import { useState } from 'react'
import { FIELD_LABELS, IMPORT_FIELDS, MAX_RECORDS, TEMPLATE_FILES } from '../api/imports.ts'
import Icon from '../ui/Icon.tsx'
import ResponsiveDialog from '../ui/ResponsiveDialog.tsx'
import SectionTabs from '../ui/SectionTabs.tsx'

export default function ImportGuide({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [section, setSection] = useState<'templates' | 'guide'>('templates')
  return <ResponsiveDialog open={open} title="Templates & guide" onClose={onClose} wide>
    <div className="import-guide">
      <SectionTabs id="import-guide" label="Import help" value={section} onChange={setSection}
        className="import-guide-tabs" sharedPanelId="import-guide-panel"
        items={[{ value: 'templates', label: 'Download templates' }, { value: 'guide', label: 'Fields & instructions' }]} />
      <div id="import-guide-panel" role="tabpanel" aria-labelledby={`import-guide-tab-${section}`} tabIndex={0} key={section}>
        {section === 'templates' ? <>
          <p className="import-guide-intro">Start with an empty template, or see how six example payments are filled in.</p>
          <ul className="import-template-grid">{TEMPLATE_FILES.map(item => <li key={item.href}>
            <a href={item.href} download><span className="import-format-icon" aria-hidden="true">{item.href.endsWith('.csv') ? 'CSV' : 'XLSX'}</span>
              <span><strong>{item.label}</strong><small>{item.note}</small></span><Icon name="arrow" size={18} />
            </a>
          </li>)}</ul>
          <div className="import-guide-tip"><Icon name="info" size={18} /><span>One payment per row. Keep the header row and give each payment its own Payment Reference.</span></div>
        </> : <>
          <dl className="import-guide-limits"><div><dt>Formats</dt><dd>CSV (UTF-8) / XLSX</dd></div><div><dt>Maximum size</dt><dd>1 MiB</dd></div><div><dt>Maximum rows</dt><dd>{MAX_RECORDS}, excluding the header</dd></div></dl>
          <div className="import-fields-table"><table><caption>Fields in the template</caption><thead><tr><th scope="col">Column</th><th scope="col">Requirement</th></tr></thead><tbody>
            {IMPORT_FIELDS.map(field => {
              const required = ['payment_reference', 'subject', 'description'].includes(field)
              return <tr key={field}><th scope="row">{FIELD_LABELS[field]}</th><td><span className={required ? 'import-field-required' : ''}>{required ? 'Required' : 'Optional'}</span></td></tr>
            })}
          </tbody></table></div>
          <ul className="import-guide-rules">
            <li>Use <strong>DD/MM/YYYY</strong> for dates. For example, <strong>03/04/2026</strong> means 3 April 2026.</li>
            <li>For Excel, put data on the <strong>Cases</strong> sheet, using values only. Formulas, .xls files and macro workbooks are not supported.</li>
            <li>Keep using the same Payment Reference for the same payment. Leave unknown values blank; enter 0 only when the value is zero.</li>
            <li>Preview the file, select the rows to create and resolve any references with different values before confirming.</li>
            <li>Imports create new cases. Existing cases are unchanged. If confirmation stops responding, reopen the import to check its result before uploading again.</li>
          </ul>
        </>}
      </div>
    </div>
  </ResponsiveDialog>
}
