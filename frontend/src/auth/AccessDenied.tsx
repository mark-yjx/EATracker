import { useAuth } from './AuthContext.tsx'
import { accountAccess, areaHref } from './access.ts'
import Icon from '../ui/Icon.tsx'

export default function AccessDenied({ area }: { area?: string }) {
  const auth = useAuth()
  const access = accountAccess(auth.identity)
  return <main className="page" aria-label="Access information"><section className="surface padded access-information" role="alert">
    <Icon name="lock" size={26} />
    <h1>{area ? `${area} access required` : 'No application access assigned'}</h1>
    <p>{area ? `Your account does not currently have permission to open ${area}.` : 'You are signed in, but your account has no access to the application areas.'} Access is assigned by the system maintainer; ask your Supervisor to request it.</p>
    {access.areas.length > 0 && <div className="heading-actions">{access.areas.map(page => <a className="button" key={page} href={areaHref(page)}>Go to {page}</a>)}</div>}
    <button className="button" onClick={() => void auth.refreshAccess()}>Check my access</button>
  </section></main>
}
