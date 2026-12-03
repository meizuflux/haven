const env = (import.meta as ImportMeta & { env?: Record<string, string | undefined> }).env

/**
 * Live authenticated mode is the default. Only explicit web builds with VITE_DEMO_MODE=1 mount the
 * public landing, shell, and browser-overlay demo client.
 */
export const isDemoMode = env?.VITE_DEMO_MODE === '1'
