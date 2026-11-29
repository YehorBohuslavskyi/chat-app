/*
 * Per-channel message state and the rules for combining history pages with
 * live messages (UC7).
 *
 * `cursor` is the confirmed watermark: the client is known to hold EVERY
 * message of the channel with id <= cursor. Only server history responses move
 * it, never live socket messages, because a live message may arrive before an
 * older one that was lost in a disconnect. Catch-up always asks for
 * `after = cursor`, so it closes any such gap.
 *
 * Why a history response is complete up to its last id: the server inserts a
 * message only while holding the channel row lock and releases it at commit, so
 * within one channel ids are assigned and committed in the same order. When a
 * reader sees id N, every smaller id of that channel is already committed.
 */

export function emptyHistory() {
  return {
    items: [],
    loading: false,
    loaded: false,
    error: '',
    hasMore: false,
    loadingOlder: false,
    olderError: '',
    cursor: null
  }
}

// Union by id, sorted ascending. Duplicates (live + history) collapse.
export function merge(state, items) {
  state.items = Array.from(
    new Map([...items, ...state.items].map(item => [item.id, item])).values()
  ).sort((a, b) => a.id - b.id)
}

// The newest page (no cursor): complete from its first item to "now".
export function applyNewest(state, result) {
  merge(state, result.items)
  state.hasMore = result.hasMore
  state.loaded = true
  const newest = result.items.at(-1)?.id ?? 0
  state.cursor = Math.max(state.cursor ?? 0, newest)
}

// An older page (before = oldest held): does not move the cursor.
export function applyOlder(state, result) {
  merge(state, result.items)
  state.hasMore = result.hasMore
}

// A catch-up page (after = cursor): complete from cursor to its last item.
export function applyCatchUp(state, result) {
  merge(state, result.items)
  const last = result.items.at(-1)?.id
  if (last !== undefined) state.cursor = Math.max(state.cursor ?? 0, last)
}

// A live message: shown at once, but the cursor waits for confirmation.
export function applyLive(state, message) {
  merge(state, [message])
}
