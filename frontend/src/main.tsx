import React from 'react'
import ReactDOM from 'react-dom/client'
import CaseRouteApp from './CaseRouteApp'
import PrototypeApp from './PrototypeApp'
import { AuthProvider } from './auth/AuthContext.tsx'
import LivePhase2Provider from './phase2/LivePhase2Provider.tsx'

// Design-review builds (VITE_DESIGN_REVIEW=1) run on demonstration data without a backend or sign-in.
const designReview = import.meta.env.VITE_DESIGN_REVIEW === '1'
const ReconciliationReview = designReview
  ? React.lazy(() => import('./reconciliation/ReconciliationReview.tsx'))
  : null
const reviewComparison = designReview && window.location.pathname === '/review/reconciliation'
const phase2Preview = import.meta.env.DEV && window.location.pathname === '/review/phase2'
const Phase2Preview = import.meta.env.DEV ? React.lazy(() => import('./phase2/Phase2Preview.tsx')) : null

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    {phase2Preview && Phase2Preview
      ? <React.Suspense fallback={<p>Loading integration preview…</p>}><Phase2Preview /></React.Suspense>
      : reviewComparison && ReconciliationReview
      ? <React.Suspense fallback={<p>Loading design review…</p>}><ReconciliationReview /></React.Suspense>
      : designReview ? <PrototypeApp /> : <AuthProvider><LivePhase2Provider><CaseRouteApp /></LivePhase2Provider></AuthProvider>}
  </React.StrictMode>,
)
