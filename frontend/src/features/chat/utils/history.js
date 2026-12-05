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

export function merge(state, items) {
  state.items = Array.from(
    new Map([...items, ...state.items].map(item => [item.id, item])).values()
  ).sort((a, b) => a.id - b.id)
}

export function applyNewest(state, result) {
  merge(state, result.items)
  state.hasMore = result.hasMore
  state.loaded = true
  const newest = result.items.at(-1)?.id ?? 0
  state.cursor = Math.max(state.cursor ?? 0, newest)
}

export function applyOlder(state, result) {
  merge(state, result.items)
  state.hasMore = result.hasMore
}

export function applyCatchUp(state, result) {
  merge(state, result.items)
  const last = result.items.at(-1)?.id
  if (last !== undefined) state.cursor = Math.max(state.cursor ?? 0, last)
}

export function applyLive(state, message) {
  merge(state, [message])
}
