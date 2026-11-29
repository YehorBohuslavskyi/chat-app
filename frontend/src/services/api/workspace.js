const sessionKey = 'sideby-api-token-v1'
const normalize = value =>
  String(value || '')
    .trim()
    .toLowerCase()
    .replace(/^[@#]/, '')

export function createApiService({
  baseUrl = '/api/v1',
  session,
  fetcher = globalThis.fetch,
  realtime = null
} = {}) {
  let token = null
  try {
    token = session?.getItem(sessionKey) || null
  } catch {
    /* Storage may be blocked. */
  }
  let user = null
  let generation = 0
  let accountRevision = 0
  const authListeners = new Set()
  const cache = new Map()

  function setToken(value) {
    token = value
    try {
      if (value) session?.setItem(sessionKey, value)
      else session?.removeItem(sessionKey)
    } catch {
      /* The current tab can still use its in-memory session. */
    }
  }
  function clearSession() {
    generation++
    setToken(null)
    user = null
    cache.clear()
    realtime?.disconnect()
    authListeners.forEach(listener => listener())
  }
  async function request(
    path,
    { method = 'GET', body, authenticated = true } = {}
  ) {
    const currentToken = token
    const currentGeneration = generation
    let response
    try {
      response = await fetcher(`${baseUrl.replace(/\/$/, '')}${path}`, {
        method,
        headers: {
          Accept: 'application/json',
          ...(body ? { 'Content-Type': 'application/json' } : {}),
          ...(authenticated && currentToken
            ? { Authorization: `Bearer ${currentToken}` }
            : {})
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
        signal: AbortSignal.timeout(15000)
      })
    } catch {
      throw new Error(
        'Could not reach Sideby. Check your connection and try again.'
      )
    }
    if (authenticated && currentGeneration !== generation)
      throw new Error('Your session changed. Please try again.')
    const payload = await response.json().catch(() => null)
    if (authenticated && currentGeneration !== generation)
      throw new Error('Your session changed. Please try again.')
    if (!response.ok) {
      if (response.status === 401 && authenticated && token === currentToken)
        clearSession()
      const fallback =
        response.status === 401
          ? authenticated
            ? 'Your session has expired. Please sign in again.'
            : 'Your email and password do not match.'
          : response.status >= 500
            ? 'Something went wrong. Please try again.'
            : 'The request could not be completed.'
      const error = new Error(
        response.status >= 500
          ? fallback
          : payload?.errors
              ?.map(item => item.message)
              .filter(Boolean)
              .join(' ') || fallback
      )
      error.status = response.status
      throw error
    }
    if (!payload)
      throw new Error(
        'Sideby returned an unexpected response. Please try again.'
      )
    return payload.data ?? payload
  }
  const mapUser = value => ({
    ...value,
    id: String(value.id),
    nickName: value.nickname,
    color: '#7061c7',
    status: value.status ?? null,
    notifications: value.notificationMode ?? 'all'
  })
  function mapChannel(value) {
    const id = String(value.id)
    const channel = {
      ...value,
      id,
      adminId: String(value.adminId),
      memberIds: cache.get(id)?.memberIds || [],
      invitedIds: value.invitationSeen === false && user ? [user.id] : [],
      kickVotes: {}
    }
    cache.set(id, channel)
    return channel
  }
  const mapMessage = value => ({
    ...value,
    channelId: String(value.channelId),
    channelName: cache.get(String(value.channelId))?.name,
    senderId: String(value.senderId),
    sender: mapUser(value.sender),
    mentions: (value.mentions || []).map(String)
  })
  const mapDraft = value => ({
    channelId: String(value.channelId),
    user: mapUser(value.user),
    text: value.text,
    updatedAt: value.updatedAt
  })
  // UC8: live messages from other people, numbered locally, for the
  // notification store's incoming(cursor) checks. Bounded; cleared on logout.
  let inbox = []
  let inboxSeq = 0
  realtime?.on((kind, payload) => {
    if (kind === 'account' && user) {
      accountRevision++
      user = {
        ...user,
        status: payload.status,
        notificationMode: payload.notificationMode,
        notifications: payload.notificationMode
      }
      return
    }
    if (
      kind !== 'message' ||
      !user ||
      user.status === 'offline' ||
      String(payload.senderId) === user.id
    )
      return
    if (inbox.some(entry => entry.message.id === payload.id)) return
    inbox.push({ seq: ++inboxSeq, message: mapMessage(payload) })
    if (inbox.length > 200) inbox = inbox.slice(-100)
  })
  authListeners.add(() => {
    inbox = []
  })
  async function authenticate(path, input) {
    const result = await request(path, {
      method: 'POST',
      body: input,
      authenticated: false
    })
    generation++
    cache.clear()
    setToken(result.token)
    user = mapUser(result.user)
    realtime?.connect(result.token)
    return user
  }
  const post = (path, body) => request(path, { method: 'POST', body })
  const patch = (path, body) => request(path, { method: 'PATCH', body })
  async function updateAccount(path, body) {
    const revision = accountRevision
    const result = mapUser(await patch(path, body))
    // A socket update can arrive before an older HTTP response. Preserve the
    // newer persisted settings instead of reverting another tab's choice.
    user =
      user && revision !== accountRevision
        ? {
            ...result,
            status: user.status,
            notificationMode: user.notifications,
            notifications: user.notifications
          }
        : result
    return user
  }
  const unavailable = async () => {
    throw new Error('This feature is not available yet.')
  }

  return {
    sessionUser: () => user,
    onSessionExpired(listener) {
      authListeners.add(listener)
      return () => authListeners.delete(listener)
    },
    async restoreSession() {
      if (!token) return null
      try {
        user = mapUser(await request('/account/profile'))
        realtime?.connect(token)
        return user
      } catch (error) {
        if (error.status === 401) return null
        throw error
      }
    },
    login: input =>
      authenticate('/auth/login', {
        email: input.email,
        password: input.password
      }),
    register: input =>
      authenticate('/auth/signup', {
        firstName: input.firstName,
        lastName: input.lastName,
        nickname: normalize(input.nickName),
        email: input.email,
        password: input.password,
        passwordConfirmation: input.confirmation
      }),
    async logout() {
      try {
        if (token) await post('/account/logout')
      } catch (error) {
        if (error.status !== 401) throw error
      }
      clearSession()
    },
    async listChannels() {
      const rows = await request('/channels')
      const ids = new Set(rows.map(row => String(row.id)))
      for (const id of cache.keys()) if (!ids.has(id)) cache.delete(id)
      return rows.map(mapChannel)
    },
    async browseChannels(query = '') {
      return (
        await request(`/channels/discover?q=${encodeURIComponent(query)}`)
      ).map(mapChannel)
    },
    async createChannel(input) {
      return mapChannel(
        await post('/channels', { ...input, name: normalize(input.name) })
      )
    },
    async joinChannel(name, type = 'public') {
      return mapChannel(
        await post('/channels/join', { name: normalize(name), type })
      )
    },
    async acknowledgeInvitation(id) {
      await post(`/channels/${id}/seen`)
      const channel = cache.get(String(id))
      if (channel) {
        channel.invitedIds = []
        channel.invitationSeen = true
      }
      return channel
    },
    async members(id) {
      const members = (await request(`/channels/${id}/members`)).map(mapUser)
      const channel = cache.get(String(id))
      if (channel) channel.memberIds = members.map(member => member.id)
      return members
    },
    async leaveChannel(id, deleteOnly = false) {
      const result = await request(
        `/channels/${id}${deleteOnly ? '' : '/leave'}`,
        { method: deleteOnly ? 'DELETE' : 'POST' }
      )
      cache.delete(String(id))
      return result
    },
    invite: (id, nickname) =>
      post(`/channels/${id}/invite`, { nickname: normalize(nickname) }),
    async kick(id, nickname) {
      const result = await post(`/channels/${id}/kick`, {
        nickname: normalize(nickname)
      })
      return {
        ...result,
        outcome: result.banned ? 'banned' : 'voted',
        nickName: normalize(nickname),
        needed: 3
      }
    },
    async revoke(id, nickname) {
      await post(`/channels/${id}/revoke`, { nickname: normalize(nickname) })
      return { nickName: normalize(nickname) }
    },
    // Live events from the socket: (kind, payload). Messages are mapped like history items.
    onExternalChange(listener) {
      if (!realtime) return () => {}
      return realtime.on((kind, payload) =>
        listener(
          kind,
          kind === 'message'
            ? mapMessage(payload)
            : kind === 'presence'
              ? { userId: String(payload.userId), status: payload.status }
              : kind === 'draft'
                ? mapDraft(payload)
                : payload
        )
      )
    },
    async messageHistory(id, { before = null, after = null, limit = 20 } = {}) {
      const query = new URLSearchParams({ limit: String(limit) })
      if (before !== null) query.set('before', String(before))
      if (after !== null) query.set('after', String(after))
      const result = await request(`/channels/${id}/messages?${query}`)
      return { items: result.items.map(mapMessage), hasMore: result.hasMore }
    },
    async sendMessage(id, body) {
      return mapMessage(await post(`/channels/${id}/messages`, { body }))
    },
    // UC9. Resolves after the server has paused or resumed live delivery.
    setStatus: status => updateAccount('/account/status', { status }),
    // UC8.
    setNotificationMode: mode =>
      updateAccount('/account/notifications', { mode }),
    // UC8: messages from others since `cursor`. null = "start now" baseline.
    async incoming(cursor = null) {
      if (cursor === null) return { items: [], cursor: inboxSeq }
      return {
        items: inbox
          .filter(entry => entry.seq > cursor)
          .map(entry => entry.message),
        cursor: inboxSeq
      }
    },
    // UC11: current drafts of other members in a channel (for opening it).
    async drafts(id) {
      const list = await realtime?.request('drafts:get', {
        channelId: Number(id)
      })
      return (list || []).map(mapDraft)
    },
    // UC11: every edit of the own draft; '' = stopped typing.
    async setDraft(id, text) {
      realtime?.send('draft:set', { channelId: Number(id), text })
      return null
    },
    simulateIncoming: unavailable,
    simulateTyping: unavailable,
    simulateInactivity: unavailable
  }
}
