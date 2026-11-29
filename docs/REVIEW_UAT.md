# Code review and acceptance record — 2026-11-29

**Decision: ready to commit and push to `dev`; final acceptance is pending browser and PostgreSQL UAT.** Implementation is present for UC1–UC11. All 38 backend and 28 frontend tests, both linters, backend typecheck, and both production builds pass. This document does not claim unperformed browser or PostgreSQL tests passed.

Reviewed checkout: `dev`, starting at `bb1351f`. It matched the locally recorded `origin/dev`. Fetching newer commits failed because the sandbox cannot write `.git/FETCH_HEAD`; current remote HEAD was not independently verified. Requirements were compared against `PROJECT_PLAN.local.md`, `backend/API.md`, the backend handoff, and the use-case documents. The original assignment referenced by the plan is absent from its recorded local path, so exact comparison against that original remains pending.

## Review findings and fixes

| Priority | Finding | Correction |
| --- | --- | --- |
| High | Creating/joining/inviting put offline sockets back into channel rooms, allowing messages and drafts to arrive | Add only receiving sockets; status reconciliation reads current committed account/membership state |
| High | Other tabs kept old status/preferences, allowing notifications after DND or offline was chosen elsewhere | Broadcast settings changes to all account tabs; send the initial snapshot only to the connecting tab, guard stale reads/responses, and update client state before reconciliation |
| High | A live message arriving during the first history request was discarded because history was not loaded yet | Merge live messages into an existing loading state; keep the history-confirmed cursor |
| High | UC11 combined rapid edits into one update, omitting intermediate draft changes | Publish each change synchronously, in order |
| Medium | Draft snapshot responses could restore text already cleared by live events | Invalidate stale snapshots and refresh again when needed |
| Medium | A draft survived closing its authoring tab if another account tab remained open | Track the owning socket; clear its drafts on disconnect; expire inactive drafts on the server |
| Medium | Removed-channel history remained visible until an HTTP refresh finished | Immediately forget history and invalidate pending channel-list/history responses |
| Medium | Channel expiration had no built-in schedule; a separate cleanup process did not notify sockets | Run cleanup at startup and hourly inside the web process, retaining channel locks and after-commit events |
| Medium | Production REST CORS ignored the documented allowlist; browser CSP blocked configured external API/socket URLs | Apply `CORS_ORIGIN` to REST and derive browser connection origins from build settings |
| Medium | PWA manifest/icons/worker were missing; desktop Notification construction fails on mobile browsers | Add the manifest, icons, versioned public-shell precache, registration, persistent notifications and channel navigation |
| Low | Message highlighting reparsed text and could disagree with stored notification recipients | Use server mention IDs where supplied |
| Low | Duplicate live message events could produce duplicate notifications | Deduplicate the bounded live inbox |

The serving architecture remains one backend process. No new package dependency was added by this review. Account data is not stored in the PWA cache.

## Checks actually run during this review

| Check | Result |
| --- | --- |
| `node --test frontend/tests/api-workspace.test.js frontend/tests/history.test.js frontend/tests/pwa.test.js` | **15 passed** |
| `npm run lint --prefix backend` | **Passed** |
| Formatting/parser checks of changed JS, Vue, HTML and backend TypeScript | Passed using the available Prettier with repository formatting settings |
| `git diff --check` | Passed |
| Full backend suite | **38 passed**, including real Socket.IO multi-user regressions and seven migrations from an empty isolated SQLite database |
| Backend typecheck and production build | **Passed** |
| Full frontend suite | **28 passed**, including Vue/Pinia store and socket-adapter regressions |
| Frontend `lint:check` and production/PWA build | **Passed**; service worker generated for 49 public shell assets |
| Browser desktop/mobile, OS notifications, installation | **Not executed** |
| Supabase connectivity, all migrations there, PostgreSQL locking/concurrency | **Not executed** |

Initial validation was blocked by missing dependencies and restricted npm downloads. Dependencies have since been restored, and all automated checks above were run. The first full backend run exposed an initial account-snapshot broadcast race; the implementation was corrected and the complete suite then passed. Two empty lockfiles from accidental nested installs were moved to ignored `tmp/accidental-install-locks` and are excluded from the change. No dependency versions were intentionally changed.

## Acceptance checklist

Use at least five accounts: administrator A; ordinary members B, C and D; target E. Use separate browser profiles/private windows. Repeat UI checks on desktop and a narrow mobile viewport. **Every row below is pending runtime UAT**; code presence and older reported tests do not constitute sign-off.

| Case | Procedure | Required result |
| --- | --- | --- |
| UC1 accounts | Register all required fields; submit blank/duplicate nickname/email, invalid confirmation and wrong password; sign in, reload, sign out; retry an expired token | Correct validation, persistent account, verified restored session, revoked token, no previous user's channel/message state |
| UC2 channel UI | Create public/private channels; invite B; open invitation; B leaves; A deletes another channel | Creator is admin; invitation first/highlighted until opened; membership and deletion update every affected client |
| UC2 expiry | In an isolated test DB set activity to exactly 30 days, then more than 30 days; trigger the expiry service; recreate the name | Exact boundary retained; older channel and dependent rows removed; connected clients lose access; reused name has a new ID and no old membership/bans |
| UC3 composer | Send ordinary text and multiline text; scroll long history on desktop/mobile; attempt sending as a nonmember | Composer remains reachable; persisted messages arrive once; nonmember denied; text is rendered safely |
| UC4 join | `/join new-name`, join existing public channel, `/join secret private`; try joining private without invitation and after a ban | Correct creation/admin/type; private membership and bans cannot be bypassed; names remain unique |
| UC4 invitations | Public member invites E; private nonadmin attempts invite/revoke; private admin invites/revokes E | Public member invitation works; private changes require admin; removed user loses history, messages and drafts immediately |
| UC4 moderation | B kicks E twice; C and D kick E; attempt rejoin and ordinary invite; A invites E; A kicks E again | Duplicate vote counts once; third distinct voter bans; only admin restores; admin ban is immediate |
| UC4 commands/errors | Try malformed/unknown commands, self/admin kick, nonadmin `/quit`; admin `/quit` | Clear errors without chat messages; protected targets retained; successful quit deletes for everyone |
| UC5 leave | B `/cancel`; A `/cancel`; repeat through UI | Member leaves only that membership; admin is warned and deletes the channel for everyone |
| UC6 mentions | Send exact `@nickname`, uppercase, substring/email lookalikes, unknown user and self-mention | Only server-resolved other-member recipients are highlighted/notified; substring/email lookalikes do not match |
| UC7 history | Send more than 100 messages; reload; scroll to first; disconnect B while A sends more than a catch-up page; reconnect | All pages accessible, scroll position preserved, correct ordering, no gaps/duplicates; retry works after request failure |
| UC7 initial-load race | Delay B's first history response; send from A before it completes | Live message remains after the delayed history response merges |
| UC8 notifications | Grant permission; hide B; send from A; test visible tab, mentions-only, DND, offline, denied permission and duplicates | Sender/excerpt and correct channel; notification rules enforced; click focuses/opens the channel; no catch-up notification storm |
| UC9 status | Put B offline in one tab while another B tab stays open; invite B to a new channel and send messages/drafts; go online/DND | Both tabs show current setting; no offline live delivery, including invited channel; missed messages catch up; DND keeps messages and suppresses notifications |
| UC10 members | `/list` as member/nonmember; change status, close last tab, add/remove member | Authorized current member list with live effective statuses; outsider denied |
| UC11 drafts | Type rapid edits, replacements and deletions; click nickname; switch channel/send/close typing tab with another tab open; reconnect; revoke author | Every edit visible in order, no stale text after clear, proper cleanup, unauthorized/offline users get no drafts |
| PWA | Serve production `dist/spa` on HTTPS/localhost; install; close/reopen; reload without network; test persistent notification click | Correct name/icons and standalone window; public shell loads offline; private API not cached; messages/session need server; channel click respects permissions |
| Production | Build with a different API/socket origin, configure its `CORS_ORIGIN`, then use registration and live chat | REST, sockets and CSP all permit only the configured connection origins |
| Database | Migrate an empty isolated PostgreSQL DB; race sends, joins, bans and expiry | Constraints/cascades valid; IDs/commits and catch-up consistent; active channels survive racing expiry |

## Resume verification

From the repository root:

```powershell
npm install --prefix backend
npm install --prefix frontend
npm test --prefix backend
npm run lint --prefix backend
npm run typecheck --prefix backend
npm run build --prefix backend
npm test --prefix frontend
npm run lint:check --prefix frontend
npm run build --prefix frontend
```

Serve `frontend/dist/spa` with `/api` and `/socket.io` proxied to the backend. `npm run build --prefix frontend` generates the native service worker; `quasar build -m pwa` is not this build path. Installation requires HTTPS or localhost. Do not use a shared database for destructive/concurrency tests.

## Submission gaps

The recorded assignment also requires the original assignment in the final documentation, a physical data-model diagram and changes explained, architecture diagrams, at least five actual application screenshots, and a source ZIP/RAR excluding dependencies with `repo.txt`. The repository has a logical PNG/model description and use-case walkthroughs; final submission compliance for the other artifacts is not established. Team contribution/review and AIS submission/presentation must be confirmed by the authors. These items and pending runtime UAT prevent an honest “everything completed” claim.
