/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** "1" shows the Storyboard, review bar and prototype controls and runs without sign-in. */
  readonly VITE_DESIGN_REVIEW?: string
  /** "1" displays the sample-data notice in the footer. */
  readonly VITE_CLIENT_DEMO?: string
}
