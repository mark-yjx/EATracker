import { useEffect } from 'react'

// The application name is the <title> from index.html, read the first time a page
// title is set (before anything here has changed it).
let appTitle: string | null = null
const application = () => (appTitle ??= typeof document === 'undefined' ? '' : document.title)

/** "Imports · EA Tracker": the page first, so browser tabs stay distinguishable. */
export const pageTitle = (page?: string | null) => (page ? `${page} · ${application()}` : application())

/** Keep the browser tab title in step with the page being shown. */
export function usePageTitle(page?: string | null) {
  useEffect(() => {
    document.title = pageTitle(page)
  }, [page])
}
