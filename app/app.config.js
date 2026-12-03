// Dynamic Expo config. The resident web export must live under /resident/ on the shared demo origin,
// while `expo start --web` keeps serving from the root for the local phone-frame override.
//
// `experiments.baseUrl` prefixes the exported document's asset URLs and the Expo Router base path.
// Set HAVEN_RESIDENT_BASE_URL=/resident for deployment builds; leave it unset for development.
const baseUrl = (process.env.HAVEN_RESIDENT_BASE_URL || '').replace(/\/+$/, '')

module.exports = ({ config }) => ({
  ...config,
  experiments: baseUrl ? { ...config.experiments, baseUrl } : config.experiments,
})
