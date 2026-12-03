import { createContext, useContext } from 'react'
import type { Phase2Services } from './contracts.ts'

/** Mount within the authenticated scope; remount on user/team changes. No default HTTP routes. */
export const Phase2ServicesContext = createContext<Phase2Services | null>(null)
export const Phase2Provider = Phase2ServicesContext.Provider
export const usePhase2Services = () => useContext(Phase2ServicesContext)
