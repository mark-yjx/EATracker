import { type ReactNode, useEffect, useState } from 'react'
import { useOptionalAuth } from './auth/AuthContext.tsx'
import { hasCapability } from './api/auth.ts'
import { capabilityKey } from './auth/access.ts'
import AccessDenied from './auth/AccessDenied.tsx'
import PrototypeApp, { LiveFrame } from './PrototypeApp.tsx'
import CaseDetailsPage from './cases/CaseDetailsPage.tsx'
import { CASE_ROUTE_EVENT, parseCaseRoute } from './cases/routes.ts'

export default function CaseRouteApp({ workspaceIntro }: { workspaceIntro?: ReactNode } = {}) {
  const [path, setPath] = useState(() => window.location.pathname + window.location.search)
  useEffect(() => {
    const update = () => setPath(window.location.pathname + window.location.search)
    window.addEventListener('popstate', update)
    window.addEventListener(CASE_ROUTE_EVENT, update)
    return () => {
      window.removeEventListener('popstate', update)
      window.removeEventListener(CASE_ROUTE_EVENT, update)
    }
  }, [])
  const auth = useOptionalAuth()
  const route = parseCaseRoute(path.split('?')[0])
  // Use the existing sign-in screen; keep the URL so sign-in returns to this case.
  if (import.meta.env.VITE_DESIGN_REVIEW === '1' || auth?.status !== 'authenticated' || !auth.identity) return <PrototypeApp key={path} workspaceIntro={workspaceIntro} />
  if (route && !hasCapability(auth.identity, 'operations')) return <LiveFrame section={null}><AccessDenied area="Operations Case" /></LiveFrame>
  return route ? <LiveFrame><CaseDetailsPage key={`${auth.identity.user.id}:${auth.identity.operations_team_id}:${capabilityKey(auth.identity)}:${path}`} id={route.id} userId={auth.identity.user.id} /></LiveFrame> : <PrototypeApp key={path} workspaceIntro={workspaceIntro} />
}
