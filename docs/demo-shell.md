# Demo landing and single-tab shell

The public demo has one landing page and one desktop tab with an operator view and a phone-sized
resident view. There is no sign-in, session management UI, walkthrough progression, or pairing step.

## Routes

| Path | What it serves |
| --- | --- |
| `/` | Landing page with the **Try Haven** entry point, a resident link, and synthetic-data notes. |
| `/demo` | Redirects to `/demo/operator`. |
| `/demo/operator` | Demo shell with the operator dashboard in a full-width frame. |
| `/demo/resident` | Demo shell with the resident app in a 390px phone frame. |
| `/dashboard/*` | The operator dashboard as its own document. Its router basename is `/dashboard`, so dashboard links stay under that prefix. |
| `/resident/*` | The resident web build. In development, when the build is not mounted, this path shows a short setup message. |

Old dashboard links such as `/families/family_0000` redirect to the same path under `/dashboard`.

## Session contract

Both frames are served from one origin and share one opaque, HttpOnly demo cookie.

- `POST /api/demo/session` creates a temporary server-side SQLite copy of the immutable demo seed,
  or resumes the copy already bound to the cookie. The response is a bodyless 2xx.
- `POST /api/demo/session/reset` replaces the caller's copy with a fresh copy of the seed. It also
  returns a bodyless 2xx. A missing cookie is a 401, so the client creates the session first and
  retries the reset once.
- The frontend bootstrap is idempotent and serialized with the Web Lock
  `haven-demo-session`. Concurrent data calls share one bootstrap.
- Every protected operator read or write goes to `/api/demo/operator/...`; the resident app uses
  `/api/demo/resident/...`. The server binds the matching least-privilege synthetic identity and the
  visitor's database for that request. There is no fallback to the application database.
- Mutating demo requests, including both session POSTs, carry `X-Haven-Demo: 1`. If a protected call
  returns 401 because the cookie expired, the transport bootstraps once and retries the call once.
- The immutable public dataset remains available at `/api/demo/disasters/...` for landing-page
  figures that must not depend on or create a visitor session.

## Integration contract

- The shell embeds `/dashboard/` and the resident URL in iframes. Both apps must be same-origin so
  they share the demo cookie; browser storage is only used for local UI preferences such as the
  selected disaster.
- `VITE_DASHBOARD_URL` and `VITE_RESIDENT_URL` override the embedded URLs during development. The
  production defaults are `/dashboard/` and `/resident/`.
- The frontend demo build must set `VITE_DEMO_MODE=1` (live authenticated mode is the default when
  unset). The build selects the operator demo transport and the demo auth provider.
- The resident demo web build must set `EXPO_PUBLIC_DEMO_MODE=1`, mount under `/resident/`, and keep
  its assets and client routes nested there. Build it with `HAVEN_RESIDENT_BASE_URL=/resident` so
  Expo's `experiments.baseUrl` prefixes the export, and set `EXPO_PUBLIC_API_SAME_ORIGIN=1` so its
  API calls use the page origin.
- The server must set `DEMO_DATABASE_PATH` to the disposable file created by `just demo-data` /
  `just demo-seed`. The demo seed route fails closed when that variable is unset, the file is
  missing, or the `demo_seed` marker is absent.
- Reset is a shell control. It calls `POST /api/demo/session/reset`, dispatches
  `haven:demo-reset` on the parent window, posts the same message to both frames, then reloads both
  frames. It does not clear the application database or another browser profile.
- Switching views changes the route and hides one frame with `hidden`; both frames stay mounted, so
  dashboard navigation and resident scroll state survive the switch.
- A page refresh reloads each frame from the same server-side session.

## Local development

The complete local stack, including the resident export and an isolated disposable database, is one
command:

```sh
node scripts/demo-smoke/run.mjs --serve
```

Use the printed URL until Ctrl-C. The launcher installs missing npm dependencies from each lockfile,
runs `UV_PYTHON=3.14 uv sync --locked` in the backend worktree, seeds an isolated database, limits
Expo workers, and stops the backend and origin server on exit. See `docs/demo-smoke.md`.

For separate dev servers:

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

To show a separately running resident build in the phone frame:

```sh
cd app
EXPO_PUBLIC_DEMO_MODE=1 npx expo start --web --port 8081
cd ../frontend
VITE_DEMO_MODE=1 VITE_RESIDENT_URL=http://127.0.0.1:8081/ npm run dev
```

Without the override the phone frame requests `/resident/`, which is where deployment mounts the
resident build. A separately hosted dev port is a different cookie origin.

## Checks

```sh
cd frontend
npm run typecheck
npm test
npm run build
```
