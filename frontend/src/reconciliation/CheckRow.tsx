import type { ReactNode } from 'react'

/** Shared compact presentation for checks that need no action. */
export default function CheckRow({ children }: { children: ReactNode }) {
  return <div className="payment-check-row"><span aria-hidden="true">✓</span><span>{children}</span></div>
}
