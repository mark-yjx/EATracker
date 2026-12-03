import { useEffect, useState } from 'react'
import type { Identity } from '../api/auth.ts'
import ResponsiveDialog from '../ui/ResponsiveDialog.tsx'

type Timing = NonNullable<Identity['session_timing']>
type Props = {
  identity: Identity
  timing: Timing
  extend: () => Promise<void>
  renew: (password: string) => Promise<string | null>
}

/** The server supplies both limits. A background check never extends a session. */
export default function SessionExpiryWarning({ identity, timing, extend, renew }: Props) {
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [password, setPassword] = useState('')
  const reauthenticate = timing.absolute_remaining_seconds <= timing.idle_remaining_seconds
  useEffect(() => {
    const seconds = Math.min(timing.idle_remaining_seconds, timing.absolute_remaining_seconds)
    const lead = timing.warning_seconds ?? 60
    if (seconds > lead) {
      setOpen(false)
      setPassword('')
      setError('')
    }
    const timeout = window.setTimeout(() => setOpen(true), Math.max(0, seconds - lead) * 1000)
    return () => window.clearTimeout(timeout)
  }, [timing])
  async function continueSession() {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      if (reauthenticate) {
        const failure = await renew(password)
        if (failure) setError(failure === 'invalid' ? 'Check your password and try again.' : 'Sign-in is unavailable. Try again.')
      } else {
        await extend()
      }
    } catch {
      setError('Your session could not be extended. Check the connection and try again.')
    } finally {
      setBusy(false)
    }
  }
  return <ResponsiveDialog open={open} title="Your session will end soon" onClose={() => setOpen(false)}>
    <p>{reauthenticate ? 'Sign in again to keep working on this page.' : 'Choose Stay signed in to extend your time on this page.'}</p>
    <form data-session-warning onSubmit={event => { event.preventDefault(); void continueSession() }}>
      {reauthenticate && <>
        <label className="field">Username<input readOnly autoComplete="username" value={identity.user.username} /></label>
        <label className="field">Password<input required type="password" autoComplete="current-password" value={password} onChange={event => setPassword(event.target.value)} /></label>
      </>}
      {error && <p role="alert">{error}</p>}
      <button className="button primary" type="submit" disabled={busy}>{reauthenticate ? 'Sign in and continue' : 'Stay signed in'}</button>
    </form>
  </ResponsiveDialog>
}
