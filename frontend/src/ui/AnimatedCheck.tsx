import './animated-check.css'

/** Decorative confirmation. Callers supply the visible status and decide when it is confirmed. */
export default function AnimatedCheck({ size = 32, animate = false }: { size?: number; animate?: boolean }) {
  return <span className={`animated-check${animate ? ' is-animated' : ''}`} style={{ width: size, height: size }} aria-hidden="true">
    <svg viewBox="0 0 64 64" fill="none" focusable="false">
      <circle className="animated-check-fill" cx="32" cy="32" r="27" />
      <circle className="animated-check-ring" cx="32" cy="32" r="27" pathLength="100" />
      <path className="animated-check-mark" d="m19 32 9 9 17-19" pathLength="100" />
    </svg>
  </span>
}
