# Report: messages and live behaviour (UC3, UC6–UC11)

> Historical implementation report. The later [code review and UAT matrix](REVIEW_UAT.md) records additional fixes, the PWA build, and the checks still pending. The test counts below are prior reported results, not final acceptance of the revised code.

*Your part of the chat app, as of 2026-11-29. Branch `dev`, **not pushed**.*

## 1. Result in one paragraph

Every item in the "teammate's half" checklist of [backend/BACKEND_HANDOFF.md](../backend/BACKEND_HANDOFF.md) is implemented, documented and tested. That half is yours. The app now delivers messages, channel changes, presence and drafts **live over an authenticated WebSocket** instead of polling. Missed messages are caught up **without gaps**. Online, do-not-disturb and offline work as specified. Notifications respect visibility, DND and the all/mentions preference. Typing indicators show every draft edit.

**Checks:**
- backend: **35 tests**, lint, type check and production build pass
- frontend: **19 tests**, oxlint and production build pass
- a separate **end-to-end run against a real server with real sockets** passed 16 of 16 checks

## 2. Your first steps

1. **Wake up or check Supabase.** On 2026-11-29 the database refused the login with `tenant/user postgres.yszllhevqophnujmqwul not found`. TLS worked, so the certificate is fine. Most likely the project is **paused**: in the Supabase dashboard, open the project and press **Restore/Resume**. If it was deleted, ask your teammate. Also compare `DB_HOST` and `DB_USER` in `backend/.env` with *Connect → Session pooler*.
2. **Apply the new migration** (and the messages one, if it isn't there yet) from `backend`:
   ```
   node ace migration:status
   node ace migration:run
   ```
   You should see `1794000000003_create_message_tables` and `1794000000004_add_user_presence_and_notifications` as completed.
3. **Start the app.** From the project root, run `npm run dev`, or run `npm run dev` in `backend` and `frontend` separately. Restart a frontend dev server that was already running: its proxy config changed (`/socket.io`).
4. **Try it in two browser windows** (one normal, one private), using the checklist in section 6.
5. **Push when you're happy:** `git push origin dev`. Nothing has been pushed.

## 3. Commits (in order, one per part)

| Commit | Part | Doc |
|---|---|---|
| `12fc381` | UC1–UC6 walkthroughs (written last time) | [uc1-uc4.md](uc1-uc4.md), [uc5-uc6.md](uc5-uc6.md) |
| `d536e31` | **Part 1: Socket.IO transport**: auth, rooms, live messages and membership changes, removal, logout | [live-1-transport.md](live-1-transport.md) |
| `7992433` | **Part 2: UC7**: gap-free catch-up with a confirmed cursor | [uc7.md](uc7.md) |
| `d867678` | **Part 3: UC9**: status online/DND/offline, plus the preference column for UC8 | [uc9.md](uc9.md) |
| `05dbdab` | **Part 4: UC10**: live presence in member lists | [uc10.md](uc10.md) |
| `16c4460` | **Part 5: UC8**: desktop notifications | [uc8.md](uc8.md) |
| `87a846b` | **Part 6: UC11**: typing indicator and live drafts | [uc11.md](uc11.md) |
| *(this commit)* | **Part 7**: final verification, docs updated, this report | this file |

## 4. Architecture at a glance

```
Browser (Vue/Quasar)                          AdonisJS backend (one process, port 3333)
─────────────────────                         ─────────────────────────────────────────
stores ◄── useLiveUpdates ◄── realtime.js ◄═══ Socket.IO ◄── realtime.ts ◄── channelEvents (after commit)
   │                              ▲   ws         │  rooms:            ◄── messageEvents (after commit)
   │                              │              │   user:<id>         ── presence.ts (open sockets)
   └──► workspace.js ── HTTP ─────┼──────────────┼── controllers ── services ── PostgreSQL (Supabase)
        (REST: send, history,     │              │                  ChannelService.withMember
         status, members …)       └── token ─────┘   channel:<id>   (channel row lock)
```

**Key decisions:**

| Decision | Why |
|---|---|
| **Socket.IO** on the same server and port | No second server; automatic reconnect; rooms map directly onto channels |
| **Writes over HTTP, delivery over the socket** | Validation, errors and tests stay in one place; the socket only delivers |
| **Rooms come only from committed DB state** | The client can't subscribe itself. Removal (revoke, kick, ban, leave, delete) takes effect immediately |
| **Events only after commit** | A rolled-back message or membership change is never announced |
| **Offline = in no channel rooms** | Nothing reaches an offline user, by construction; going online needs no reconnect |
| **Confirmed cursor per channel (UC7)** | Live messages show immediately, but only history moves the cursor, so catch-up closes every gap |
| **Presence = chosen status while a socket is open** | Someone who closed every tab isn't shown as online |
| **Drafts in memory only** | Transient data; no database writes on every keystroke |

### Why catch-up can't miss a message (the handoff's point 10)

1. **Server:** a message is inserted only while holding the **channel row lock** (`SELECT … FOR UPDATE` in `ChannelService.withMember`), which is held until commit. Within one channel, ids are therefore assigned **and** committed in the same order. When a reader sees id N, everything below N in that channel is already visible.
2. **Client:** per channel, the client keeps a *confirmed cursor* that only history responses move. Live messages are shown but don't move it. Catch-up asks for `after = cursor`, so a message lost during a reconnect is fetched, and duplicates collapse by id.
3. **Ordering on (re)connect and on going online:** the server joins the rooms **first** and then signals `ready`, or responds to the status change. Anything earlier is in the database; anything later arrives live.

Details: [uc7.md](uc7.md), [uc9.md](uc9.md).

## 5. What changed where

**Backend**

| File | What |
|---|---|
| `app/services/realtime.ts` (new) | Socket auth, rooms, delivery of messages, membership, presence and drafts; status handling |
| `app/services/presence.ts` (new) | Open-socket count per user, giving the visible status |
| `providers/realtime_provider.ts` (new) | Attaches Socket.IO to the HTTP server |
| `app/services/message_service.ts` | `messageEvents` after commit, `MessageDto` |
| `app/controllers/profile_controller.ts` | `PATCH /account/status`, `PATCH /account/notifications` |
| `app/controllers/access_tokens_controller.ts` | Logout also disconnects that token's sockets |
| `app/services/channel_service.ts` | Member list includes `status` (one line in the teammate's file) |
| `database/migrations/1794000000004_…` (new) | `users.status`, `users.notification_mode` |
| `app/models/user.ts`, `transformers/user_transformer.ts`, `validators/user.ts` | The two new fields |
| `tests/functional/{realtime,status,presence,drafts}.spec.ts` (new), `tests/helpers/realtime.ts` | Multi-user socket tests |
| `API.md`, `BACKEND_HANDOFF.md` | Endpoints, events, checklist ticked |

**Frontend**

| File | What |
|---|---|
| `src/services/api/realtime.js` (new) | The socket client |
| `src/services/api/workspace.js` | Connect and disconnect, live event mapping, `setStatus`, `setNotificationMode`, `incoming`, `drafts`, `setDraft` |
| `src/services/index.js` | All capability flags on |
| `src/features/chat/composables/useLiveUpdates.js` | Socket events into stores; polling removed |
| `src/features/chat/utils/history.js` (new), `messages.store.js` | UC7 cursor rules |
| `src/features/channels/channels.store.js` | `refreshMembers`, `applyPresence` |
| `src/features/chat/typing.store.js` | `applyRemote` |
| `src/features/notifications/rules.js` | Mentions-only uses the server's mention list |
| `quasar.config.js` | `/socket.io` proxy, `SIDEBY_SOCKET_URL` |
| `tests/{realtime,history,notifications}.test.js` (new), `tests/helpers/fake-socket.js` | Adapter and rules tests |
| `README.md` | Updated feature list |

New dependencies: `socket.io` (backend), `socket.io-client` (frontend; also a backend dev dependency for tests).

## 6. Manual check in the browser (about 15 min)

Use two windows: **A** = normal, **B** = private. Both users are in one channel.

| UC | Do | Expect |
|---|---|---|
| Live | A sends a message | Appears in B **at once**, no 3-second delay |
| UC7 | Send about 30 messages, reload B, scroll up | Older messages load as you scroll; the order is correct |
| UC7 | Turn B's Wi-Fi or network off, send from A, turn it back on | B shows the missed messages once, without duplicates |
| UC9 | B: profile menu → **Offline**; A sends | B shows the offline banner and **nothing arrives**; B can't send |
| UC9 | B: **Online** | The missed messages appear |
| UC10 | Open the member panel in A (or `/list`) | B's dot changes live: online, DND, offline; closing B's window shows offline |
| UC8 | Allow notifications in A, switch A to another tab, B sends | Desktop notification; clicking it opens the channel |
| UC8 | A: Notifications → **Only when someone mentions me** | Only `@a-nick` messages notify |
| UC8 | A: **Do not disturb** | No notifications; messages still arrive |
| UC11 | B types slowly | A shows "@b is typing…"; clicking the name shows the draft live |
| UC11 | B sends, deletes the text, or closes the window | The indicator in A disappears |
| Removal | A (admin) `/revoke b` or `/kick b` | B loses the channel immediately, with a notice |

## 7. Tests and verification performed

| What | Result |
|---|---|
| `backend: node ace test` | **35 passed**. New: transport 7, UC9 4, UC10 3, UC11 5, UC7 1 |
| `backend: npm run lint`, `npm run typecheck`, `node ace build` | pass |
| `frontend: npm test` | **19 passed** |
| `frontend: oxlint`, `npm run build` | pass |
| `frontend: oxfmt --check` | my files pass; other files still differ only by Windows line endings (already the case before) |
| **End-to-end** with a real `node ace serve` (local SQLite, port 3399) and real sockets | **16/16**: presence, live message, mention, UC7 catch-up after reconnect, older page, offline pause, offline shown to others, resume, DND, preference, drafts (live, list, cleared on send), removal |

**Not verified by me:**
- **PostgreSQL concurrency.** The automated tests run on SQLite, which runs every transaction one after another. The lock argument in section 4 is how PostgreSQL behaves, but no test proved it there.
- **Running against Supabase.** It was unreachable (section 2).
- **Real browser UI and desktop notifications.** I had no browser available.

## 8. Known limits (fine for the assignment, worth knowing)

- **One backend process.** Socket rooms, presence counts and drafts live in memory. Several processes would need the Socket.IO Redis adapter.
- **Updated by review:** the web server now expires channels at startup and hourly, publishing deletions live. The standalone `channels:expire` command still has no shared transport to other processes.
- **No notifications for catch-up.** Messages fetched after being offline or away appear in the app without a burst of notifications (deliberate; see [uc8.md](uc8.md)).
- **Updated by review:** recipient highlighting now follows the server's stored mention IDs, including ignoring self-mentions.
- **The typing indicator hides a draft** after 30 seconds without an edit. This comes from the prototype component.
- **Messages use the query builder, not Lucid models.** This matches the existing channel code.

## 9. Still open for final delivery (outside this checklist)

- **PWA installation:** the review adds manifest/icons and a native shell worker to `npm run build --prefix frontend`. Browser installation still needs validation; see [REVIEW_UAT.md](REVIEW_UAT.md).
- Push `dev` and agree with your teammate on merging to `main`.
- Each teammate should be able to explain the other's half. The docs in `docs/` are written for that.
