/** Compact display labels; canonical identifiers and saved subjects stay unchanged. */
export function caseTitle(record: { subject: string; business_reference?: string | null }): string {
  return record.business_reference?.startsWith('DEMO-A-')
    ? record.subject.replace(/^(?:[^|]+ )?Operations \| /, '')
    : record.subject
}

export const shortCaseLabel = (id: number): string => `#${id}`
