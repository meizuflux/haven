// The resident build is deployed under /resident/ on the shared demo origin. Expo Router normally
// expects a configured base path; this catch-all keeps the single-screen app working when the host
// serves the export at that prefix without rewriting the URL.
export { default } from './index';
