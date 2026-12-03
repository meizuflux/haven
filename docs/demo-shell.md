# Demo landing and single-tab shell

The public demo has one landing page and one desktop tab with an operator view and a phone-sized
resident view.

## Routes

| Path | What it serves |
| --- | --- |
| `/` | Landing page: project brief, operator and resident demo links, and the operator-to-household workflow. |
| `/demo` | Redirects to `/demo/operator`. |
| `/demo/operator` | Demo shell with the operator dashboard in a full-width frame. |
| `/demo/resident` | Demo shell with the resident app in a 390px phone frame. |
| `/dashboard/*` | The operator dashboard as its own document. Its router basename is `/dashboard`, so dashboard links stay under that prefix. |
| `/resident/*` | The resident web build. In development, when the build is not mounted, this path shows a short setup message. |

Old dashboard links such as `/families/family_0000` redirect to the same path under `/dashboard`.

## Integration contract

- The shell embeds `/dashboard/` and the resident URL in iframes. Both apps must be same-origin in
  production so they share `localStorage`.
- `VITE_DASHBOARD_URL` and `VITE_RESIDENT_URL` override the embedded URLs during development. The
  production defaults are `/dashboard/` and `/resident/`.
- The frontend demo build must set `VITE_DEMO_MODE=1` (live authenticated mode is the default
  when unset).
- The resident demo web build must set `EXPO_PUBLIC_DEMO_MODE=1`, mount under `/resident/`, and keep
  its assets and client routes nested there. Build it with `HAVEN_RESIDENT_BASE_URL=/resident` so
  Expo's `experiments.baseUrl` prefixes the export, and set `EXPO_PUBLIC_API_SAME_ORIGIN=1` so its
  API calls use the page origin.
- Both frames read the anonymous demo through `/api/demo/...`. The server must set
  `DEMO_DATABASE_PATH` to the disposable file created by `just demo-data` / `just demo-seed`; demo
  routes open it read-only and fail closed when it is unset, not a regular SQLite file, or lacks
  the `demo_seed` marker, and never read the application database.
- Reset is a shell control. It dispatches `haven:demo-reset` on the parent window, posts the same
  message to both frames, removes `haven*` keys from local and session storage as a fallback, then
  reloads both frames. The data layer owns restoring the starting scenario.
- Switching views changes the route and hides one frame with `hidden`; both frames stay mounted, so
  dashboard navigation and resident scroll state survive the switch.
- A page refresh reloads each frame from the shared demo state.

## Local development

```sh
cd ../backend
just demo-seed
just demo-dev
```

```sh
cd ../frontend
npm install
VITE_DEMO_MODE=1 npm run dev
```

To show a separately running resident build in the phone frame (note that a different localhost port uses a separate `localStorage` origin from `:5173`):

```sh
cd app
EXPO_PUBLIC_DEMO_MODE=1 npx expo start --web --port 8081
cd ../frontend
VITE_DEMO_MODE=1 VITE_RESIDENT_URL=http://127.0.0.1:8081/ npm run dev
```

Without the override the phone frame requests `/resident/`, which is where deployment mounts the
resident build.

## Checks

```sh
cd frontend
npm run typecheck
npm run build
```
