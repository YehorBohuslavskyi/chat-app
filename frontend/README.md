# Sideby frontend integration

The default workspace now uses the AdonisJS API and Supabase-backed accounts/channels. Vue components remain plain JavaScript. No Supabase password or key belongs in the frontend.

## Run

Keep the backend running on port 3333. In `frontend`, run `npm run dev` and open the URL printed by Quasar. The dev server proxies `/api` to `http://localhost:3333`; restart the frontend dev server if it was already running before the proxy configuration changed.

Use **Create an account** to register a real account. Old demo accounts and their browser-local channels are separate from API accounts. On refresh, the app restores the token from tab session storage and verifies it with `/account/profile`. Expired/revoked tokens clear account-specific stores and return to sign-in. Connection failures retain the token so Retry can restore the session.

For a production build, serve `/api` from the same origin through your reverse proxy, or set `SIDEBY_API_BASE_URL` to your backend's `/api/v1` URL before `npm run build`. If using a separate origin, configure the backend CORS policy for the frontend origin. These are build-time settings in `quasar.config.js`.

The old prototype is available explicitly by setting `SIDEBY_WORKSPACE_MODE=demo` before starting/building Quasar. API mode is the default. Never use demo mode to demonstrate persistent backend behavior.

## Implemented user flows

- Registration, login, verified session restoration, logout and authentication/validation errors.
- Current channel list, public channel discovery/search (up to 50 results per query), creation and joining by name.
- Public/private invitations, unseen invitation markers, member lists and administrator identification.
- Ordinary leaving, administrator deletion with confirmation, `/join`, `/invite`, `/revoke`, `/kick`, `/list`, `/cancel`, `/quit`, and local `/help`.
- API permission errors and stale-selection protection.
- Account changes clear channel/message/draft/notification state. Tokens are stored in session storage; passwords are not stored.
- Messages (UC3/UC6): sending, mentions, history with infinite scroll and gap-free catch-up (UC7).
- Live delivery over an authenticated Socket.IO connection (no polling): messages, channel and membership changes, removal. The dev server proxies `/socket.io` to the backend; for another origin set `SIDEBY_SOCKET_URL` at build time.
- Status online/DND/offline (UC9), presence in member lists (UC10), desktop notifications with all/mentions preference (UC8), typing indicator and live draft preview (UC11).

Demo simulation controls stay hidden in API mode. Design and code walkthroughs per use case are in `../docs/` (start with `../docs/REPORT.md`).

## Where things are

- `src/services/api/workspace.js` is the API adapter. It maps backend `nickname` to `nickName`, numeric ids to strings, and implements the full service interface (`messageHistory`, `sendMessage`, `incoming`, `setStatus`, `setNotificationMode`, `drafts`, `setDraft`, `onExternalChange`).
- `src/services/api/realtime.js` owns the socket and forwards server events as `(kind, payload)`.
- `src/features/chat/composables/useLiveUpdates.js` turns socket events into store updates and reconciles on (re)connect, focus and going online.
- `src/features/chat/utils/history.js` holds the UC7 cursor rules.
- Backend contracts are documented in `../backend/API.md`.

## Verification

`npm test` runs 19 tests: adapter payload mapping, session restoration/expiry, network failure retry, invitation state, late responses after logout, moderation, messages, the socket wiring, UC7 cursor rules, UC8 notification rules and UC11 drafts. `npm run lint:check` and `npm run build` check the frontend.

On 2026-11-07, the adapter was also exercised against the running API through the Quasar dev proxy: registration, restoration, public discovery/private-channel exclusion, joins, invitations/seen state, member lists, revocation, bans/restoration, and leaving succeeded. Test channels were deleted and tokens revoked. Two test accounts remain: `ui-mw6oildy-admin@example.com` and `ui-mw6oildy-member@example.com`.

On 2026-11-29, the live features (UC7–UC11) were exercised end to end against a running backend with real sockets (16 checks, local SQLite). Visual desktop/mobile interaction in a browser has not been verified by the assistant.
