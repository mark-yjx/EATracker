import type { ReactNode } from 'react'
import ResponsiveDialog from '../ui/ResponsiveDialog.tsx'

export default function AllocationDrawer({ onClose, children, returnFocus }: { onClose: () => void; children: ReactNode; returnFocus?: HTMLElement | null }) {
  // This can open inside the source workspace's native dialog. A second native
  // dialog enters the top layer; an aria-modal section outside it stays inert.
  return <ResponsiveDialog open title="Check allocation" onClose={onClose} returnFocus={returnFocus} wide>
    {children}
  </ResponsiveDialog>
}
