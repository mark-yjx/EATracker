import { useMemo, type ReactNode } from 'react'
import { useOptionalAuth } from '../auth/AuthContext.tsx'
import { capabilityKey } from '../auth/access.ts'
import { Phase2Provider } from './Phase2Provider.tsx'
import { createPhase2Services } from './services.ts'

export default function LivePhase2Provider({ children }: { children: ReactNode }) {
  const identity = useOptionalAuth()?.identity ?? null
  const scope = `${identity?.user.id}:${identity?.operations_team_id}:${capabilityKey(identity)}`
  // Activity checks refresh identity objects; only access changes reset in-progress forms.
  const services = useMemo(() => identity ? createPhase2Services(identity) : null, [scope])
  return <Phase2Provider key={scope} value={services}>{children}</Phase2Provider>
}
