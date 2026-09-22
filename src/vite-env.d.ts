/// <reference types="vite/client" />

interface Window {
  /** Optional mount path injected by the gateway for router and transport URLs. */
  __ROUTER_BASENAME__?: string;
}

/**
 * Installed package version, injected by Vite's `define` at build time.
 * Read it through `APP_VERSION` in `@/shared/constants`, which also covers
 * runners such as `tsx` that do not apply Vite's define replacement.
 */
declare const __APP_VERSION__: string;
