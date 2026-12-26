/**
 * Environment Flag: Is Platform
 * Indicates if the app is running in Platform mode (hosted) or OSS mode (self-hosted)
 */
// `import.meta.env` exists only under Vite; Node test runners load this module without it.
export const IS_PLATFORM = import.meta.env?.VITE_IS_PLATFORM === 'true';
