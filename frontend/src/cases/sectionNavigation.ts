/** Wait for a newly opened area without taking focus back from an editor. */
export function revealCaseSection(id: string) {
  const trigger = document.activeElement
  requestAnimationFrame(() => requestAnimationFrame(() => {
    // A late deep-link or section transition must not redirect a keystroke.
    if (document.activeElement !== trigger && document.activeElement !== document.body) return
    const element = document.getElementById(id)
    if (!element) return
    element.closest('details')?.setAttribute('open', '')
    element.scrollIntoView({ block: 'start' })
    element.focus({ preventScroll: true })
  }))
}
