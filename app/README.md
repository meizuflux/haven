# Haven mobile app

React Native / Expo SDK 54 app for households in an emergency. It answers three questions: where to go, why it fits the household, and what to do next. Live authenticated accounts and native offline persistence are the default; explicit web demo builds (`EXPO_PUBLIC_DEMO_MODE=1`) use a server-side demo session scoped to the seeded household `family_0062`.

## Run it

For live authenticated mode (web or mobile), start the backend with `cd ../backend && just demo-data && just dev`.
See [`backend/README.md`](../backend/README.md); the API listens on
`http://127.0.0.1:8000`.

```sh
cd app
npm install
npm start          # Expo dev server on http://localhost:8081
```

- Press `w` for the browser, and sign in with `family@family.com` (`family`), which owns the seeded `demo_family_resident` household, or create a new account to exercise onboarding and profile creation.
- Scan the QR code with Expo Go for a phone. On a phone, set `EXPO_PUBLIC_API_BASE_URL` in `.env` to your computer's LAN IP (see `.env.example`), then restart with `npx expo start --clear`.

The anonymous public web demo must be served on one origin with the API. From the repository root run
`node scripts/demo-smoke/run.mjs --serve`, which seeds an isolated database, builds the Expo web export
with `EXPO_PUBLIC_DEMO_MODE=1`, `HAVEN_RESIDENT_BASE_URL=/resident` and
`EXPO_PUBLIC_API_SAME_ORIGIN=1`, and serves it under `/resident/` next to the shell and API. Standalone
`EXPO_PUBLIC_DEMO_MODE=1 npx expo start --web` runs on a different port/origin and cannot share the
demo cookie or satisfy the same-origin mutation check; use it only behind a same-origin proxy or for
UI inspection without session-backed data.

In web demo mode there is no sign-in: the app creates or resumes a server-side session as `family_0062`, sends same-origin credentials, and serializes first use with the `haven-demo-session` Web Lock. Household edits, help requests and operator report statuses live in that disposable session, not a browser overlay. **Reset demo** resets only this browser’s session and clears its cached resident checklist and unsent messages before reloading; a reset from the shared demo shell clears that cache too.

## What's in the app

Five tabs:

- **Plan:** the latest official instruction, the recommended shelter, the household's needs matched against it, availability, a map and straight-line distance, and the other shelters with why they weren't chosen.
- **Prepare:** a checklist based on the household. Ticks are kept on the device and cleared when the hurricane returns to peace.
- **Updates:** official broadcasts, and notices when the plan changes.
- **Messages:** messages to the coordination desk.
- **Household:** members and needs, editable in place, plus sign-out.

## How it uses the backend

| App | API |
|---|---|
| Sign in, register, sign out | `/api/auth/*`, `/api/me` |
| Household | `GET`, `POST`, `PATCH` `/api/families` |
| Recommendation | `GET /api/families/{id}/plan`. After an edit, `POST /api/families/{id}/plan/generate`. |
| Shelters | `GET /api/shelters?disaster_id=…` |
| Hurricane phase | `GET /api/disasters/{id}/hurricane` |
| Official updates | `GET /api/disasters/{id}/updates` |
| Messages | `POST /api/families/{id}/reports` (`need_help`, idempotent `client_request_id`) and `GET /api/families/{id}/reports` for received/acknowledged/resolved status |

Data refreshes every 30 seconds, on window focus and when switching tabs. If the backend can't be reached, the app keeps showing the last data it loaded and marks it as saved, with the time.

### Who picks the shelter

The backend's allocation plan picks the shelter. The app's rules in `src/resident/rules.ts` only explain how the plan fits the household's needs, and why the other shelters weren't chosen.

### What the app never says

- **No confirmed placement:** only an explicit `placement_status: "confirmed"` plan is shown as recommended. Provisional, requires-intervention and legacy plans are shown as assigned but not confirmed, and a counted space never becomes a confirmed reservation in those states.
- **No delivery claims:** messages are only "Sent" or "Not sent", never delivered or read.

### Limits of the current backend

- **No routes:** it has no road closures, routes or travel times, so the app shows a labelled straight-line distance.
- **No replies:** coordinator replies aren't available, so messages are one-way.
- **Needs have explicit unknowns:** mobility, step-free access, equipment power, refrigeration, animal count and pickup are nullable structured fields; `null` means unknown. Older profiles keep their note-based answers and are not interpreted as new exact requirements. Any accessibility note still makes the backend require a wheelchair-accessible shelter.
- **No backup power data:** shelters may report powered, refrigerated, accessible and pet spaces; when those counts are omitted, the need shows as unconfirmed rather than inferred.
- **No address entry:** new households are placed at the centre of the listed shelters.

## Integration selectors

Expo web renders `testID` as `data-testid`. Stable resident selectors:

| Selector | Element |
|---|---|
| `resident-tab-plan`, `resident-tab-prepare`, `resident-tab-updates`, `resident-tab-messages`, `resident-tab-household` | Bottom tabs |
| `resident-household-edit` / `resident-household-save` / `resident-household-create` | Household editor actions |
| `resident-request-transport` / `resident-request-other` | Assistance request actions in the plan |
| `resident-message-input` / `resident-message-send` | Coordination message composer |
| `resident-message-<client_request_id>` | One help-request bubble |
| `resident-message-status-<client_request_id>` | Received / acknowledged / resolved status |
| `resident-placement-status` | Placement wording: confirmed, provisional, requires intervention, or legacy not reported |
| `resident-space-status` | Space statement; unresolved placements never claim a confirmed reservation |

## Code

- `src/app/`: Expo Router entry. Fonts, theme and auth providers, then sign-in or the app.
- `src/resident/`: the app's data and logic, with no UI.
  - `api.ts`: backend schemas and mapping.
  - `rules.ts`: needs checks and the "What changed" text.
  - `checklist.ts`, `time.ts`.
  - `provider.tsx`: loading, refreshing and saving.
- `src/components/resident/`: the UI.
- `src/screens/ResidentApp.tsx`: the tab shell.

## Check

```sh
npm run typecheck
npm test           # API mapping, needs rules, checklist, color contrast (WCAG AA)
npm run build:web
```

The app is not emergency dispatch. In immediate danger, contact official emergency services.
