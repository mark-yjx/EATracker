import EvidencePreview from '../ui/EvidencePreview.tsx'

export default function CommentAttachment({ caseId, evidenceId, name, image = false }: { caseId: number; evidenceId: string; name: string; image?: boolean }) {
  return <span className="comment-attachment"><span className="md-file">{name}</span><EvidencePreview key={`${caseId}:${evidenceId}`} caseId={caseId} id={evidenceId} name={name} initiallyOpen={image} /></span>
}
